import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { headers } from "next/headers";
import { readInvoiceGate } from "@/lib/invoices/gate";
import { invoiceWords } from "@/lib/invoices/words";
import { fill, t } from "@/lib/i18n";
import { getShopBySlug } from "@/lib/storefront/data";
import { shopBaseFor } from "@/lib/storefront/shop-base";
import { shopHref } from "@/lib/storefront/shop-url";
import { openInvoice } from "@/lib/invoices/public";
import { getInvoiceDataForRender } from "@/lib/invoices/render-data";
import { buildInvoice } from "@/lib/invoices/invoice";
import { getReceiptOrder } from "@/lib/restaurant/kitchen";
import { createAdminClient } from "@/lib/supabase/admin";
import { InvoiceA4 } from "@/components/invoices/invoice-a4";
import { ReceiptSheet } from "@/components/invoices/receipt-80";
import { FitSheet } from "@/components/invoices/fit-sheet";

type Props = PageProps<"/[slug]/invoice/[token]">;
const T = t.invoicePage;
const btn = "inline-flex min-h-12 items-center justify-center gap-2 rounded-full px-5 text-sm font-semibold";

export const metadata: Metadata = { title: T.title, robots: { index: false, follow: false }, referrer: "no-referrer" };

/**
 * The customer's private invoice (Step 13.3): the same invoice as the shop's PDF (A4, or the 80 mm receipt for
 * restaurants), always up to date, + Download PDF. No sign-in: the long secret in the address is the key.
 */
export default function InvoicePage({ params }: Props) {
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-4 px-4 pt-6 pb-28">
      <Suspense fallback={<p className="py-10 text-center text-sf-muted">{t.common.loading}</p>}>
        <Invoice params={params} />
      </Suspense>
    </div>
  );
}

async function Invoice({ params }: { params: Props["params"] }) {
  const { slug, token } = await params;
  const shop = await getShopBySlug(slug);
  if (!shop) notFound();
  const base = await shopBaseFor(slug);
  // proxy.ts already checked the link (real 404 / 429 status) and passed the result; else check here.
  const gate = readInvoiceGate(await headers());
  const r = gate
    ? gate.status === 200 ? ({ ok: true, orderId: gate.orderId } as const) : ({ ok: false, reason: gate.status === 429 ? "slow" : "not_found" } as const)
    : await openInvoice(shop.id, token);
  const d = r.ok ? await getInvoiceDataForRender(r.orderId) : null;
  if (!r.ok || !d) {
    const slow = !r.ok && r.reason === "slow";
    return (
      <div className="flex flex-col items-center gap-3 py-16 text-center">
        <h1 className="font-sf-heading text-xl font-semibold">{slow ? T.slowTitle : T.notFoundTitle}</h1>
        <p className="max-w-sm text-sf-muted">{slow ? T.slowText : T.notFoundText}</p>
        <Link href={shopHref(base)} className="mt-2 text-sm font-medium text-sf-accent-text underline underline-offset-4">{T.backToShop}</Link>
      </div>
    );
  }
  const receipt = d.restaurant ? await getReceiptOrder(d.orderId, createAdminClient() as never) : null;
  const view = buildInvoice(d.raw);
  // The page's own words follow the ORDER's language too (Arabic = right to left).
  const W = invoiceWords(view.lang);
  return (
    <>
      <div dir={view.dir} lang={view.lang} className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-sf-heading text-2xl font-semibold">{fill(W.pageHeading, { number: view.number })}</h1>
        <a href={shopHref(base, `/invoice/${token}/pdf`)} download className={`${btn} bg-sf-accent text-sf-on-accent`}>{W.pageDownload}</a>
      </div>
      <FitSheet>
        {receipt ? <ReceiptSheet o={receipt} /> : <InvoiceA4 view={view} theme={d.theme} palette={d.palette} />}
      </FitSheet>
    </>
  );
}
