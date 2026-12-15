/**
 * The cached PDF's name = a fingerprint of EVERYTHING drawn on it (Step 13.2): the built invoice (items, totals,
 * payment, status, refunds, cancel stamp, policy, codes, logo…) + theme + colours. Anything that changes on the
 * invoice → another name → a new PDF; never an old "To pay" after the payment. Same content = the same file.
 */
import { createHash } from "node:crypto";
import type { RenderKind } from "./render-token";

/** Bump when the drawing itself changes (layout / fonts), so every cached PDF is made again. */
export const PDF_LAYOUT_VERSION = 1;

export function pdfFingerprint(kind: RenderKind, drawn: unknown): string {
  return createHash("sha256").update(JSON.stringify({ v: PDF_LAYOUT_VERSION, kind, drawn })).digest("hex").slice(0, 32);
}

/** Path in the private "invoices" bucket: <shop>/<order>/<kind>-<fingerprint>.pdf */
export function pdfPath(shopId: string, orderId: string, kind: RenderKind, fingerprint: string): string {
  return `${shopId}/${orderId}/${kind}-${fingerprint}.pdf`;
}

/** The download's file name: "KF-0005.pdf", "KF-0005-gift.pdf". */
export function pdfFileName(number: string, kind: RenderKind): string {
  const safe = number.replace(/[^A-Za-z0-9-]/g, "") || "invoice";
  return kind === "gift" ? `${safe}-gift.pdf` : `${safe}.pdf`;
}
