/**
 * USD / LBP price DISPLAY (Step 10.4). Prices are always charged in USD;
 * LBP is only "≈ … LBP" at the shop's own rate (shops.lbp_rate). The
 * customer's choice is the "sf_cur" cookie on the shop's pages. USD first:
 * LBP is used only when the customer picked it AND the shop has a rate.
 *
 * The frame carries data-cur="usd|lbp"; prices render both versions and
 * CSS (.sf-cur-usd / .sf-cur-lbp in globals.css) shows the right one, so
 * switching is instant without reloading. Safe for server AND client code.
 */
export const CUR_COOKIE = "sf_cur";
export type Currency = "usd" | "lbp";

export function pickCurrency(lbpRate: number | null, wanted: string | null | undefined): Currency {
  return wanted === "lbp" && !!lbpRate && lbpRate > 0 ? "lbp" : "usd";
}
