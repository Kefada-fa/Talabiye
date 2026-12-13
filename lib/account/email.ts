/**
 * Customer emails (My account). Same rule as the database (private.email_ok / email_clean):
 * lower case, at most 254 characters, a simple name@domain.tld shape (no spaces, no "..").
 */
const EMAIL = /^[a-z0-9._%+'-]{1,64}@[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

/** "  Rami@Gmail.com " → "rami@gmail.com"; null when it isn't an email. */
export function cleanEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim().toLowerCase();
  return v.length <= 254 && EMAIL.test(v) && !v.includes("..") ? v : null;
}

/** A sign-in code: exactly 6 digits (spaces typed in the middle are ignored). */
export function cleanCode(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const v = raw.replace(/\s+/g, "");
  return /^[0-9]{6}$/.test(v) ? v : null;
}

/** "rami@gmail.com" → "r•••@gmail.com" (for places where the full address isn't needed). */
export function maskEmail(email: string): string {
  const [name, domain] = email.split("@");
  return domain ? `${name.slice(0, 1)}•••@${domain}` : email;
}
