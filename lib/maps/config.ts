/**
 * Map tiles — ONE place. Today: OpenStreetMap's free tiles (fine for
 * testing, NOT for production traffic). Before going live (Step 19) set
 * NEXT_PUBLIC_MAP_TILE_URL / NEXT_PUBLIC_MAP_ATTRIBUTION to a tile
 * provider with a key (e.g. MapTiler, Stadia). The key in that URL is
 * public by design (browser tiles) — restrict it to our domains there.
 */
export const MAP_TILES = {
  url: process.env.NEXT_PUBLIC_MAP_TILE_URL || "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
  // Required by OpenStreetMap: always shown on the map.
  attribution:
    process.env.NEXT_PUBLIC_MAP_ATTRIBUTION ||
    '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors',
  maxZoom: 19,
};

/** Where the map opens (Beirut) and Lebanon's box (the database checks the same). */
export const MAP_START = { lat: 33.8938, lng: 35.5018, zoom: 13 };
export const LEBANON_BOX = { latMin: 33.0, latMax: 34.75, lngMin: 35.0, lngMax: 36.7 };

export type Pin = { lat: number; lng: number };

/** Inside Lebanon, rounded to 5 decimals (~1 m). Null otherwise. */
export function cleanPin(p: { lat: unknown; lng: unknown } | null | undefined): Pin | null {
  if (!p || typeof p.lat !== "number" || typeof p.lng !== "number" || !Number.isFinite(p.lat) || !Number.isFinite(p.lng)) return null;
  const lat = Math.round(p.lat * 1e5) / 1e5;
  const lng = Math.round(p.lng * 1e5) / 1e5;
  const b = LEBANON_BOX;
  return lat >= b.latMin && lat <= b.latMax && lng >= b.lngMin && lng <= b.lngMax ? { lat, lng } : null;
}

/** "Open in Google Maps" for a pin. */
export const googleMapsLink = (p: Pin) => `https://www.google.com/maps?q=${p.lat},${p.lng}`;
