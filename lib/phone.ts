/**
 * Lebanese MOBILE numbers → "+961XXXXXXX(X)".
 * Same rules as private.normalize_lb_phone() in the database (the database
 * has the final say; this gives instant feedback in the form).
 *
 * Accepted, with or without 961 / +961 / 00961, spaces, dashes or a leading 0:
 *   - 8 digits starting with 70, 71, 76, 78, 79, 81   e.g. 70 123 456
 *   - 7 digits starting with 3 (the "03" numbers)      e.g. 03 123 456
 * Landlines (01, 04, 05…) and anything else → null.
 */
export function normalizeLebanesePhone(input: string): string | null {
  let d = (input ?? "").replace(/[^0-9]/g, "");
  if (!d) return null;

  if (d.startsWith("00961")) d = d.slice(5);
  else if (d.startsWith("961") && d.length >= 10) d = d.slice(3);

  if (d.startsWith("0")) d = d.slice(1);

  return /^(3[0-9]{6}|(70|71|76|78|79|81)[0-9]{6})$/.test(d) ? "+961" + d : null;
}

/** "+96170123456" → "96170123456" (the format wa.me links need). */
export function toWhatsappDigits(phone: string): string {
  return phone.replace(/[^0-9]/g, "");
}

/**
 * The shop's CALL number (Settings → Shop info): a Lebanese mobile OR a
 * landline (01, 04, 05, 06, 07, 08, 09 + 6 digits) → "+961…".
 * Customers' phones stay mobile-only (normalizeLebanesePhone).
 */
export function normalizeLebaneseCallNumber(input: string): string | null {
  const mobile = normalizeLebanesePhone(input);
  if (mobile) return mobile;
  let d = (input ?? "").replace(/[^0-9]/g, "");
  if (d.startsWith("00961")) d = d.slice(5);
  else if (d.startsWith("961") && d.length >= 10) d = d.slice(3);
  if (d.startsWith("0")) d = d.slice(1);
  return /^[14-9][0-9]{6}$/.test(d) ? "+961" + d : null;
}

/** "+96170123456" → "70 123 456", "+9611123456" → "01 123 456" (how people write it). */
export function formatLebanesePhone(e164: string | null | undefined): string {
  if (!e164) return "";
  const d = e164.replace(/^\+961/, "");
  return d.length === 7 ? `0${d.slice(0, 1)} ${d.slice(1, 4)} ${d.slice(4)}` : `${d.slice(0, 2)} ${d.slice(2, 5)} ${d.slice(5)}`;
}

/**
 * How the SHOP shows a number to customers: "+961 70 123 456",
 * "+961 3 123 456" (03 mobiles), "+961 1 123 456" (landlines).
 */
export function formatIntlPhone(e164: string | null | undefined): string {
  if (!e164) return "";
  const d = e164.replace(/\D/g, "").replace(/^961/, "");
  if (d.length === 7) return `+961 ${d.slice(0, 1)} ${d.slice(1, 4)} ${d.slice(4)}`;
  if (d.length === 8) return `+961 ${d.slice(0, 2)} ${d.slice(2, 5)} ${d.slice(5)}`;
  return e164;
}
