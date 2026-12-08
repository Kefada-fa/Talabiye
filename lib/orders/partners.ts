import { parseFee } from "@/lib/orders/balances";
import { t } from "@/lib/i18n";
import { normalizeLebanesePhone } from "@/lib/phone";
import { hasHtmlTag } from "@/lib/storefront/safety";

/*
 * Settings → Delivery → companies + drivers: the same rules as
 * save_delivery_partners (which checks again). Pure, unit-tested.
 */
export type PartnerKind = "company" | "driver";
export type PartnerInput = { id: string | null; name: string; phone: string; note: string; active: boolean; feeDelivery?: string; feeReturn?: string };
export type PartnerRow = {
  id: string | null; name: string; phone: string | null; note: string | null; active: boolean;
  fee_delivery: number | null; fee_return: number | null;
};

export const PARTNER_MAX: Record<PartnerKind, number> = { company: 20, driver: 30 };
const P = t.backoffice.live.partners;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COMPANY_PHONE = /^\+?[0-9 ]{6,20}$/;

export function validatePartners(kind: PartnerKind, rows: unknown): { value: PartnerRow[] } | { error: string } {
  if (!Array.isArray(rows)) return { error: P.needName };
  if (rows.length > PARTNER_MAX[kind]) return { error: P.tooMany };
  const out: PartnerRow[] = [];
  const names = new Set<string>();
  for (const r of rows as Partial<PartnerInput>[]) {
    const name = typeof r?.name === "string" ? r.name.trim() : "";
    const note = typeof r?.note === "string" ? r.note.trim() : "";
    let phone = typeof r?.phone === "string" ? r.phone.trim() : "";
    if (!name || name.length > 60 || hasHtmlTag(name)) return { error: P.needName };
    if (names.has(name.toLocaleLowerCase())) return { error: P.duplicate };
    names.add(name.toLocaleLowerCase());
    if (note.length > 200 || hasHtmlTag(note)) return { error: P.badNote };
    if (phone) {
      if (kind === "driver") {
        const p = normalizeLebanesePhone(phone);
        if (!p) return { error: P.badPhone };
        phone = p;
      } else if (!COMPANY_PHONE.test(phone)) {
        return { error: P.badCompanyPhone };
      }
    }
    let fees: [number | null, number | null] = [null, null];
    if (kind === "company") {
      const d = parseFee(typeof r?.feeDelivery === "string" ? r.feeDelivery : "");
      const ret = parseFee(typeof r?.feeReturn === "string" ? r.feeReturn : "");
      if (d === undefined || ret === undefined) return { error: P.badFee };
      fees = [d, ret];
    }
    const id = typeof r?.id === "string" && UUID.test(r.id) ? r.id : null;
    out.push({ id, name, phone: phone || null, note: note || null, active: r?.active !== false, fee_delivery: fees[0], fee_return: fees[1] });
  }
  return { value: out };
}
