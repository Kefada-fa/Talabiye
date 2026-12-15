/*
 * The invoice / gift slip / invoice email words in the ORDER's language. English = lib/i18n/en.ts (t.invoiceDoc);
 * Arabic = a small built-in set (Step 13.6) until the full Arabic dictionary (Step 18b). Owner texts use ownerText().
 */
import { t } from "@/lib/i18n";
import type { Lang } from "@/lib/i18n/owner-text";

const EN = {
  ...t.invoiceDoc,
  no: t.backoffice.restaurant.kitchen.no,
  floor: t.backoffice.restaurant.kitchen.floor,
  paidWhish: t.payment.counter.whish,
};
export type InvoiceWords = typeof EN;

export function invoiceWords(lang: Lang): InvoiceWords {
  void lang; // Arabic comes in Step 13.6
  return EN;
}
