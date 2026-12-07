/**
 * Payment screenshots (Whish): what the SERVER accepts. The browser already
 * turned the photo (jpg / png / webp / heic) into WebP — or JPEG where the
 * browser can't make WebP — under 300 KB; the server checks the real bytes,
 * not only the type the browser claims.
 */
export const PROOF_MAX_BYTES = 300 * 1024;
export const PROOF_MAX_FILES = 2;

/** "webp" / "jpg" when the bytes really are that picture type, else null. */
export function proofKind(bytes: Uint8Array): "webp" | "jpg" | null {
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP") return "webp";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
  return null;
}

function ascii(b: Uint8Array, from: number, to: number): string {
  return String.fromCharCode(...b.subarray(from, to));
}

/** The DB's refusal code ("proof_too_many: …") → which message to show. */
export type ProofRefusal = "closed" | "tooMany" | "rateLimited" | null;
export function proofRefusal(message: string | undefined | null): ProofRefusal {
  const m = message ?? "";
  if (m.includes("proof_closed")) return "closed";
  if (m.includes("proof_too_many")) return "tooMany";
  if (m.includes("proof_rate_")) return "rateLimited";
  return null;
}
