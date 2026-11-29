/**
 * A random id like "3b241101-e2bb-4255-8caf-4136c566a962" (UUID v4).
 *
 * Why not just crypto.randomUUID()? Browsers only offer it on SECURE pages
 * (https:// or localhost). When a phone opens the dev server through the
 * home network (http://192.168.x.x:3000) it doesn't exist, and uploads
 * crashed ("crypto.randomUUID is not a function").
 * crypto.getRandomValues() works everywhere, so we build the same kind of
 * id from it. Used for new file names (photos, videos, logos) and new
 * item ids made in the browser.
 */
export function randomId(): string {
  const c: Crypto | undefined = typeof globalThis !== "undefined" ? globalThis.crypto : undefined;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();

  const bytes = new Uint8Array(16);
  if (c && typeof c.getRandomValues === "function") {
    c.getRandomValues(bytes);
  } else {
    // Very old browsers only — never used for anything secret.
    for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // variant
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
