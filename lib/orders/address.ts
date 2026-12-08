/**
 * ONE address formatter for orders (Live panel, WhatsApp texts, e-mail,
 * receipt, kitchen ticket, handover sheets). Never repeats a part: a city
 * that is also the district / governorate / area ("Beirut, Beirut") or the
 * neighbourhood shows once (case and spaces ignored).
 */
export type AddressFields = {
  area_name?: unknown;
  city?: unknown;
  district?: unknown;
  governorate?: unknown;
  neighbourhood?: unknown;
  street?: unknown;
  building?: unknown;
  floor?: unknown;
  apartment?: unknown;
  details?: unknown;
  landmark?: unknown;
};

const clean = (x: unknown): string => (typeof x === "string" ? x.replace(/\s+/g, " ").trim() : "");
const key = (s: string) => s.toLocaleLowerCase();

/** Drops empty parts and parts already used (in this list or in `seen`). */
export function uniqueParts(parts: unknown[], seen: Set<string> = new Set()): string[] {
  const out: string[] = [];
  for (const p of parts) {
    const s = clean(p);
    if (!s || seen.has(key(s))) continue;
    seen.add(key(s));
    out.push(s);
  }
  return out;
}

/**
 * The address as lines: place (area, city, district, governorate) ·
 * street (neighbourhood, street) · building (building, floor N, apartment)
 * · details · landmark. `floorWord` = "Floor" (shown before the floor).
 */
export function addressLines(o: AddressFields, floorWord: string): string[] {
  const seen = new Set<string>();
  const floor = clean(o.floor);
  return [
    uniqueParts([o.area_name, o.city, o.district, o.governorate], seen).join(", "),
    uniqueParts([o.neighbourhood, o.street], seen).join(", "),
    uniqueParts([o.building, floor ? `${floorWord} ${floor}` : "", o.apartment], seen).join(", "),
    uniqueParts([o.details], seen).join(""),
    uniqueParts([o.landmark], seen).join(""),
  ].filter((l) => l !== "");
}

/** The same in one line ("Achrafieh, Beirut, Street 1, …"). */
export function addressLine(o: AddressFields, floorWord: string): string {
  return addressLines(o, floorWord).join(", ");
}
