/*
 * Step 14.4 "Tell me when it's back": which sold-out choices a customer can ask about (pure, unit-tested).
 * Only stock that is COUNTED and at 0 (null = not counted = never sold out). Meal deals never.
 * Options: every sold-out option; when ALL are sold out, "any option" comes first.
 */
import { optionText } from "./pricing";
import type { StoreProduct } from "./types";

export type WaitChoice = { variantId: string | null; label: string | null };

export function soldOutChoices(product: StoreProduct): WaitChoice[] {
  if (product.kind === "deal") return [];
  if (product.variants.length === 0) return product.stock === 0 ? [{ variantId: null, label: null }] : [];
  const out = product.variants.filter((v) => v.stock === 0).map((v) => ({ variantId: v.id, label: optionText(product, v) }));
  if (out.length > 1 && out.length === product.variants.length) return [{ variantId: null, label: null }, ...out];
  return out;
}

/** The phone the customer typed → digits only, at most 20 (the server checks it is a Lebanese mobile). */
export const cleanPhoneInput = (s: string): string => s.replace(/[^\d+]/g, "").slice(0, 20);
