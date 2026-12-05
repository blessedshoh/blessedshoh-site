// Only the owner gets a token: the email Cloudflare Access signed in must be HQ_OWNER_EMAIL.
// Kept free of Worker-only imports so the tests can check it directly.

export function isOwner(email: unknown, owner: string | undefined): boolean {
  if (!owner || !owner.includes("@")) return false; // not configured: nobody gets in
  return typeof email === "string" && email.trim().toLowerCase() === owner.trim().toLowerCase();
}

/**
 * The env with these secrets trimmed: one pasted with a stray space or line break would make
 * every sign-in fail. The other bindings (KV, the OAuth helpers) stay reachable through the
 * prototype.
 */
export function trimmed<T extends object>(env: T, keys: readonly (keyof T & string)[]): T {
  const out = Object.create(env) as Record<string, unknown>;
  for (const key of keys) {
    const value = (env as Record<string, unknown>)[key];
    if (typeof value === "string") out[key] = value.trim();
  }
  return out as T;
}

export const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
