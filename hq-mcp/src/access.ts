// Signing in to the connector. Claude (the MCP client) sends the owner to /authorize; after a
// consent page they sign in with Cloudflare Access (an Access for SaaS OIDC application, the
// same email code as the admin), and /callback gives Claude a token only if the email Access
// confirmed is HQ_OWNER_EMAIL. The OAuth library keeps the request, state and PKCE verifier
// server-side and binds them to the browser.

import { AuthorizationError, CimdFetchError, authorizationErrorRedirect, type ConsentDescription, type OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { createRemoteJWKSet, jwtVerify } from "jose";

import { escapeHtml, isOwner, trimmed } from "./owner.ts";

export interface AccessEnv {
  OAUTH_PROVIDER: OAuthHelpers;
  /** Access for SaaS (OIDC) application details, set as Worker secrets by the owner. */
  ACCESS_CLIENT_ID: string;
  ACCESS_CLIENT_SECRET: string;
  ACCESS_AUTHORIZATION_URL: string;
  ACCESS_TOKEN_URL: string;
  ACCESS_JWKS_URL: string;
  HQ_OWNER_EMAIL: string;
}

const SCOPE = "hq";
const html = (body: string, status = 200, headers = new Headers()) => {
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>HQ connector</title>
<style>body{font:16px/1.55 system-ui,sans-serif;max-width:34rem;margin:12vh auto;padding:0 1.2rem;color:#1d1d1f}button{font:inherit;padding:.5rem 1rem;margin-right:.5rem;cursor:pointer}.warn{color:#a33}</style>
${body}</html>`,
    { status, headers },
  );
};

function consentPage(d: ConsentDescription, handle: string): string {
  const name = escapeHtml(d.clientName);
  const origin = d.clientDomain ? `Published by <strong>${escapeHtml(d.clientDomain)}</strong>.` : "This app registered itself; its name is not verified.";
  return `<h1>Let ${name} use HQ?</h1>
<p>${origin} It will be able to read HQ and add or change items, contacts, letters, the checklist and firm limits (never delete). Access goes to <strong>${escapeHtml(d.redirectHost)}</strong>.</p>
${d.redirectIsLoopback ? '<p class="warn"><strong>This sends access to an app on this computer.</strong> Continue only if you just started connecting from it.</p>' : ""}
<p>Next you sign in with Cloudflare Access. Only the owner's account is let in.</p>
<form method="post"><input type="hidden" name="handle" value="${escapeHtml(handle)}">
<button name="decision" value="approve">Continue</button><button name="decision" value="deny">Cancel</button></form>`;
}

const base64url = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const random = () => base64url(crypto.getRandomValues(new Uint8Array(32)).buffer);

let jwks: { url: string; set: ReturnType<typeof createRemoteJWKSet> } | null = null;
const keysFor = (url: string) => {
  if (!jwks || jwks.url !== url) jwks = { url, set: createRemoteJWKSet(new URL(url)) };
  return jwks.set;
};

const SECRETS = ["ACCESS_CLIENT_ID", "ACCESS_CLIENT_SECRET", "ACCESS_AUTHORIZATION_URL", "ACCESS_TOKEN_URL", "ACCESS_JWKS_URL", "HQ_OWNER_EMAIL"] as const;

function configured(env: AccessEnv): boolean {
  return Boolean(env.ACCESS_CLIENT_ID && env.ACCESS_CLIENT_SECRET && env.ACCESS_AUTHORIZATION_URL && env.ACCESS_TOKEN_URL && env.ACCESS_JWKS_URL && env.HQ_OWNER_EMAIL);
}

export const accessHandler = {
  async fetch(request: Request, rawEnv: AccessEnv): Promise<Response> {
    const env = trimmed(rawEnv, SECRETS);
    const url = new URL(request.url);
    const oauth = env.OAUTH_PROVIDER;
    try {
      if (url.pathname === "/") {
        return html(`<h1>HQ connector</h1><p>A private connector for the owner's planner. In Claude, add a custom connector with the address <code>${escapeHtml(url.origin)}/mcp</code>.</p>`);
      }

      if (url.pathname === "/authorize" && request.method === "GET") {
        if (!configured(env)) return html("<h1>Not set up yet</h1><p>The connector's Access secrets are missing. See the setup steps in hq-mcp/README.md.</p>", 503);
        const authRequest = await oauth.parseAuthRequest(request);
        const details = await oauth.describeConsent(authRequest);
        const consent = await oauth.beginConsent(authRequest);
        return html(consentPage(details, consent.handle), 200, consent.headers);
      }

      if (url.pathname === "/authorize" && request.method === "POST") {
        const form = await request.formData();
        const handle = String(form.get("handle") ?? "");
        if (form.get("decision") !== "approve") {
          const denied = await oauth.denyConsent(request, handle);
          return new Response(null, { status: 302, headers: denied.headers });
        }
        const approved = await oauth.approveConsent(request, handle, { scope: [SCOPE] });
        const verifier = random();
        const nonce = random();
        const { state, headers } = await oauth.beginUpstream(approved.request, { data: { verifier, nonce }, headers: approved.headers });
        const to = new URL(env.ACCESS_AUTHORIZATION_URL);
        to.search = new URLSearchParams({
          client_id: env.ACCESS_CLIENT_ID,
          redirect_uri: `${url.origin}/callback`,
          response_type: "code",
          scope: "openid email",
          state,
          nonce,
          code_challenge: base64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
          code_challenge_method: "S256",
        }).toString();
        headers.set("Location", to.toString());
        return new Response(null, { status: 302, headers });
      }

      if (url.pathname === "/callback") {
        const { request: original, data, headers } = await oauth.finishUpstream<{ verifier: string; nonce: string }>(request);
        const code = url.searchParams.get("code");
        if (url.searchParams.get("error") || !code) {
          headers.set("Location", authorizationErrorRedirect(original, "access_denied"));
          return new Response(null, { status: 302, headers });
        }
        const email = await signedInEmail(env, code, `${url.origin}/callback`, data);
        if (!isOwner(email, env.HQ_OWNER_EMAIL)) {
          console.warn("HQ connector: refused a sign-in that was not the owner");
          headers.set("Location", authorizationErrorRedirect(original, "access_denied", "This connector is private."));
          return new Response(null, { status: 302, headers });
        }
        const { redirectTo } = await oauth.completeAuthorization({
          request: original,
          userId: "owner",
          metadata: {},
          scope: [SCOPE],
          props: { who: "claude-connector" },
        });
        headers.set("Location", redirectTo);
        return new Response(null, { status: 302, headers });
      }

      return new Response("Not found", { status: 404 });
    } catch (error) {
      if (error instanceof AuthorizationError && error.redirectTo) return Response.redirect(error.redirectTo, 302);
      if (error instanceof AuthorizationError || error instanceof CimdFetchError) {
        const message = error instanceof AuthorizationError ? error.description : "This app could not be verified.";
        return html(`<h1>Couldn't connect</h1><p>${escapeHtml(message)}</p><p>Start again from Claude.</p>`, 400);
      }
      throw error;
    }
  },
};

/** Access's error code and description from a failed token response; never the request. */
async function accessError(res: Response): Promise<string> {
  const text = (await res.text().catch(() => "")).slice(0, 400);
  try {
    const j = JSON.parse(text) as { error?: string; error_description?: string };
    return [j.error, j.error_description].filter(Boolean).join(": ").slice(0, 200) || "no error code";
  } catch {
    return "no error code";
  }
}

/**
 * Exchanges Access's code for tokens and returns the email in the verified ID token. The client
 * secret goes in the form first (client_secret_post), then as HTTP Basic (client_secret_basic),
 * since identity providers differ in which they accept; a refused method doesn't use up the code.
 */
async function signedInEmail(env: AccessEnv, code: string, redirectUri: string, data: { verifier: string; nonce: string }): Promise<string | null> {
  const form = { grant_type: "authorization_code", code, redirect_uri: redirectUri, code_verifier: data.verifier };
  const attempts: [string, Record<string, string>, Record<string, string>][] = [
    ["client_secret_post", { ...form, client_id: env.ACCESS_CLIENT_ID, client_secret: env.ACCESS_CLIENT_SECRET }, {}],
    ["client_secret_basic", form, { Authorization: `Basic ${btoa(`${encodeURIComponent(env.ACCESS_CLIENT_ID)}:${encodeURIComponent(env.ACCESS_CLIENT_SECRET)}`)}` }],
  ];
  let body: { id_token?: string } | null = null;
  for (const [method, fields, auth] of attempts) {
    const res = await fetch(env.ACCESS_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json", ...auth },
      body: new URLSearchParams(fields),
    });
    if (res.ok) {
      body = (await res.json()) as { id_token?: string };
      break;
    }
    console.warn(`HQ connector: Access token exchange with ${method} failed (${res.status}, ${await accessError(res)})`);
  }
  if (!body?.id_token) {
    if (body) console.warn("HQ connector: Access returned no id_token (is the openid scope on the Access app?)");
    return null;
  }
  // The issuer is the token endpoint's application URL (…/sso/oidc/<client id>).
  const issuer = env.ACCESS_TOKEN_URL.replace(/\/token\/?$/, "");
  try {
    const { payload } = await jwtVerify(body.id_token, keysFor(env.ACCESS_JWKS_URL), { issuer, audience: env.ACCESS_CLIENT_ID });
    if (payload.nonce !== data.nonce) {
      console.warn("HQ connector: the ID token's nonce did not match");
      return null;
    }
    if (typeof payload.email !== "string") console.warn("HQ connector: the ID token has no email (is the email scope on the Access app?)");
    return typeof payload.email === "string" ? payload.email : null;
  } catch (error) {
    console.warn(`HQ connector: the ID token did not verify (${(error as Error).name}: ${(error as Error).message.slice(0, 160)})`);
    return null;
  }
}
