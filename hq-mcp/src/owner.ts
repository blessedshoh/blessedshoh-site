// Only the owner gets a token: the email Cloudflare Access signed in must be HQ_OWNER_EMAIL.
// Kept free of Worker-only imports so the tests can check it directly.

export function isOwner(email: unknown, owner: string | undefined): boolean {
  if (!owner || !owner.includes("@")) return false; // not configured: nobody gets in
  return typeof email === "string" && email.trim().toLowerCase() === owner.trim().toLowerCase();
}

export const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
