import type { Metadata } from "next";
import { paymentText } from "@/lib/checkout/payment";
import { googleMapsLink } from "@/lib/maps/config";
import { cookies } from "next/headers";
import Link from "next/link";
import { Suspense } from "react";
import { RECEIPT_COOKIE, decodeReceipt } from "@/lib/checkout/receipt";
import { buildWhatsappLink } from "@/lib/checkout/whatsapp";
import { formatPrice } from "@/lib/format";
import { fill, t } from "@/lib/i18n";
import { formatDay } from "@/lib/checkout/days";
import { ClearCart } from "@/components/storefront/clear-cart";
import { OrderTotals } from "@/components/storefront/cart-view";
import { shopHref } from "@/lib/storefront/shop-url";
import { shopBaseFor } from "@/lib/storefront/shop-base";
import { getShopBySlug } from "@/lib/storefront/data";
import { WhishPay } from "@/components/storefront/whish-pay";
import { whishOverdue } from "@/lib/orders/track";
import { customerSplit, whishDue } from "@/lib/orders/whish-split";
import { uploadWhishProofAction } from "./actions";
import { PageLoading } from "@/components/storefront/page-loading";

type Props = PageProps<"/[slug]/order/[orderNumber]">;

/** THE Whish amount (whishDue): the receipt's total = items + the company's fee the driver gets in cash. */
function whishBox(r: { total: number; whishCash?: number; deliveryFee: number | null }) {
  const cash = r.whishCash ?? 0;
  return whishDue({ payment: "whish", itemsOnly: cash > 0, shopTotal: r.total - cash, courierFee: cash, deliveryFee: r.deliveryFee ?? 0 }) ?? { amount: r.total, cashFee: 0, full: false };
}

export const metadata: Metadata = {
  title: t.order.summary,
  robots: { index: false, follow: false },
};

/**
 * "Order KF-0012 received" page.
 * Shows ONLY the receipt stored in this visitor's own short-lived cookie
 * (set by the checkout). It never looks up orders in the database, so
 * changing the number in the URL reveals nothing.
 */
export default function OrderPage({ params }: Props) {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-6">
      <Suspense fallback={<PageLoading />}>
        <OrderReceipt params={params} />
      </Suspense>
    </div>
  );
}

async function OrderReceipt({ params }: { params: Props["params"] }) {
  const { slug, orderNumber } = await params;
  const receipt = decodeReceipt((await cookies()).get(RECEIPT_COOKIE)?.value);

  const matches =
    receipt !== null && receipt.slug === slug && String(receipt.orderNumber) === orderNumber;

  if (!matches) {
    return (
      <div className="flex flex-col items-center gap-3 py-16 text-center">
        <h1 className="text-xl font-semibold">{t.order.expiredTitle}</h1>
        <p className="max-w-sm text-sf-muted">{t.order.expiredText}</p>
        <Link href={shopHref(await shopBaseFor(slug))} className="mt-2 text-sm font-medium text-sf-accent-text underline underline-offset-4">
          {t.common.backToShop}
        </Link>
      </div>
    );
  }

  const whatsappLink = buildWhatsappLink(receipt);
  // Step 11: this order's own tracking page (never My orders — that needs the private WhatsApp link).
  const trackHref = receipt.trackToken && /^[0-9a-f]{48}$/.test(receipt.trackToken)
    ? shopHref(await shopBaseFor(slug), `/track/${receipt.trackToken}`)
    : null;
  // Whish: who to send the money to (the shop's current Whish details).
  const whish = receipt.paymentMethod === "whish" ? (await getShopBySlug(slug))?.whish ?? null : null;

  return (
    <div className="flex flex-col gap-6">
      <ClearCart slug={receipt.slug} />

      <div className="flex flex-col items-center gap-2 pt-4 text-center">
        <span className="flex h-14 w-14 items-center justify-center rounded-full bg-sf-accent text-2xl text-sf-on-accent" aria-hidden>
          ✓
        </span>
        <h1 className="font-sf-heading text-3xl font-semibold">{fill(t.order.title, { number: receipt.displayNumber })}</h1>
        <p className="text-sf-muted">{fill(t.order.thanks, { name: receipt.customerName })}</p>
      </div>

      {whish && (
        <WhishPay
          amount={whishBox(receipt).amount}
          cashFee={whishBox(receipt).cashFee}
          dueAt={receipt.whishDueAt ?? null}
          overdue={whishOverdue(receipt.whishDueAt)}
          name={whish.name}
          number={whish.number}
          orderNumber={receipt.displayNumber}
          note={whish.note}
          upload={uploadWhishProofAction.bind(null, slug, receipt.orderNumber)}
        />
      )}

      {trackHref && <TrackButton href={trackHref} label={whish ? t.order.trackWhish : t.order.track} />}

      {whatsappLink ? (
        <section className="flex flex-col gap-3 rounded-2xl border-2 border-sf-accent bg-sf-surface p-4">
          <h2 className="font-semibold">{t.order.stepTitle}</h2>
          <p className="text-sm text-sf-muted">{fill(whish ? t.order.stepTextWhish : t.order.stepText, { shop: receipt.shopName })}</p>
          <a
            href={whatsappLink}
            target="_blank"
            rel="noopener noreferrer"
            className="flex h-14 items-center justify-center gap-2 rounded-full bg-sf-accent text-base font-semibold text-sf-on-accent"
          >
            <svg viewBox="0 0 24 24" className="h-6 w-6" fill="currentColor" aria-hidden>
              <path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.2-.4.6-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.7 11.8 11.8 0 0 0 4.5 4c1.7.7 2.3.8 3.2.6.5-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.2-1.2-.1-.1-.3-.2-.5-.3Z" />
            </svg>
            {t.order.sendWhatsapp}
          </a>
        </section>
      ) : (
        <p className="rounded-2xl border border-sf-border bg-sf-surface p-4 text-sm text-sf-muted">
          {fill(t.order.noWhatsapp, { shop: receipt.shopName })}
        </p>
      )}

      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">{t.order.summary}</h2>
        <ul className="flex flex-col gap-2 rounded-2xl border border-sf-border bg-sf-surface p-4 text-sm">
          {receipt.items.map((item, i) => (
            <li key={i} className="flex justify-between gap-3">
              <span className="min-w-0">
                {item.quantity} × {item.name}
                {item.option && <span className="text-sf-muted"> — {item.option}</span>}
                {item.free && <span className="font-semibold text-sf-accent-text"> · {t.loyalty.free}</span>}
                {item.extras && item.extras.length > 0 && <span className="block text-xs text-sf-muted">{item.extras.join(" · ")}</span>}
              </span>
              <span className="shrink-0 tabular-nums">{formatPrice(item.lineTotal)}</span>
            </li>
          ))}
          {receipt.moreItems > 0 && <li className="text-sf-muted">+{receipt.moreItems}</li>}
        </ul>
        <OrderTotals
          subtotal={receipt.subtotal}
          deliveryFee={receipt.deliveryFee}
          free={receipt.freeDelivery}
          hideDelivery={receipt.method !== "delivery"}
          extras={receipt.extraFees ?? []}
          tva={receipt.tva ?? null}
          lbpRate={receipt.lbpRate ?? null}
          split={receipt.paymentMethod === "whish" ? customerSplit(receipt.total, receipt.whishCash) : null}
          reward={receipt.reward ?? null}
        />
        {receipt.tva?.number && <p className="text-xs text-sf-muted">{fill(t.tva.number, { number: receipt.tva.number })}</p>}
        {receipt.account && (
          <p className="text-sm">
            {t.account.seeIt}{" "}
            <Link href={shopHref(await shopBaseFor(slug), "/account")} className="font-semibold text-sf-accent-text underline underline-offset-4">{t.account.seeItLink}</Link>
          </p>
        )}
        {receipt.fulfilDate && receipt.fulfilTime && (
          <p className="text-sm font-semibold">{fill(t.order.scheduled, { day: formatDay(receipt.fulfilDate), time: receipt.fulfilTime })}</p>
        )}
        {receipt.fulfilDate && !receipt.fulfilTime && (
          <p className="text-sm text-sf-muted">
            {fill(receipt.method === "pickup" ? t.order.pickupDay : t.order.deliveryDay, { day: formatDay(receipt.fulfilDate) })}
          </p>
        )}
        {receipt.giftMessage && <p className="text-sm text-sf-muted">{fill(t.order.giftMessage, { text: receipt.giftMessage })}</p>}
        <p className="text-sm text-sf-muted">
          {receipt.method === "delivery"
            ? fill(t.order.deliveryTo, { place: receipt.place ?? "" })
            : receipt.method === "dine_in"
              ? fill(t.order.table, { table: receipt.table ?? "" })
              : t.order.pickup}
        </p>
        {receipt.pin && (
          <a href={googleMapsLink(receipt.pin)} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center text-sm font-semibold text-sf-accent-text underline underline-offset-4">
            {t.order.openMap}
          </a>
        )}
        <p className="text-sm text-sf-muted">
          {fill(t.order.payment, { method: paymentText(receipt.method, receipt.paymentMethod) })}
        </p>
      </section>

      <Link href={`/${receipt.slug}`} className="text-center text-sm font-medium text-sf-accent-text underline underline-offset-4">
        {t.common.backToShop}
      </Link>
    </div>
  );
}

/** Big "Track your order" button (Whish: "Pay and follow your order here", under the Whish box). */
function TrackButton({ href, label }: { href: string; label: string }) {
  return (
    <section className="flex flex-col gap-2">
      <Link
        href={href}
        prefetch={false}
        className="flex min-h-14 items-center justify-center gap-2 rounded-full border-2 border-sf-accent bg-sf-surface px-5 text-center text-base font-semibold text-sf-accent-text"
      >
        <svg viewBox="0 0 24 24" className="h-6 w-6 shrink-0" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
          <path d="M3 7h11v9H3zM14 10h4l3 3v3h-7z" strokeLinejoin="round" />
          <circle cx="7" cy="17.5" r="1.6" />
          <circle cx="17" cy="17.5" r="1.6" />
        </svg>
        {label}
      </Link>
      <p className="text-center text-xs text-sf-muted">{t.order.trackHint}</p>
    </section>
  );
}
