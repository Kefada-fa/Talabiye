/**
 * The visitor's IP address, for rate limits only (stored as a hash, never
 * shown). Behind the host's proxy the first x-forwarded-for entry is the
 * visitor; null when unknown (local dev) — callers then share one bucket.
 */
export function clientIp(h: Headers): string | null {
  const first = h.get("x-forwarded-for")?.split(",")[0]?.trim();
  const ip = first || h.get("x-real-ip")?.trim() || "";
  return /^[0-9a-fA-F:.]{2,45}$/.test(ip) ? ip : null;
}
