import type { Metadata } from "next";
import Link from "next/link";
import { accountToken } from "@/lib/account/session";
import { getReorderLines } from "@/lib/storefront/reorder";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { fill, t } from "@/lib/i18n";
import { formatPrice } from "@/lib/format";
import { formatLebanesePhone } from "@/lib/phone";
import { waLink } from "@/lib/whatsapp";
import { ownerText } from "@/lib/i18n/owner-text";
import { paymentText } from "@/lib/checkout/payment";
import { formatDay } from "@/lib/checkout/days";
import { addressLines } from "@/lib/orders/address";
import { trackState, stillMoving, waitsForWhish, whishOverdue, type StepKey } from "@/lib/orders/track";
import { getShopBySlug } from "@/lib/storefront/data";
import { getShopLanguage } from "@/lib/storefront/shop-language-server";
import { shopBaseFor } from "@/lib/storefront/shop-base";
import { shopHref } from "@/lib/storefront/shop-url";
import { getTrack, type TrackData } from "@/lib/storefront/track-data";
import { OrderTotals } from "@/components/storefront/cart-view";
import { customerSplit, whishDue } from "@/lib/orders/whish-split";
import { WhishPay } from "@/components/storefront/whish-pay";
import { ReorderButton, TrackRefresh } from "@/components/storefront/track-bits";
import { playGameAction, uploadTrackProofAction } from "./actions";
import { readGame } from "@/lib/loyalty/game-data";
import { GamePlay } from "@/components/storefront/game-play";

type Props = PageProps<"/[slug]/track/[token]">;

const T = t.track;
const clock = new Intl.DateTimeFormat(t.locale, { hour: "numeric", minute: "2-digit", timeZone: "Asia/Beirut" });
const btn = "inline-flex min-h-12 items-center justify-center gap-2 rounded-full px-5 text-sm font-semibold";

export const metadata: Metadata = {
  title: T.title,
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

/**
 * The customer's tracking page (Step 11 C2): opened from the private link in
 * the shop's WhatsApp messages. No sign-in: the long secret in the address is
 * the key. Shop theme (the [slug] layout), never cached for others.
 */
export default function TrackPage({ params }: Props) {
  // pb-28: the floating WhatsApp button never covers the totals.
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 px-4 pt-6 pb-28">
      <Suspense fallback={<p className="py-10 text-center text-sf-muted">{t.common.loading}</p>}>
        <Track params={params} />
      </Suspense>
    </div>
  );
}

async function Track({ params }: { params: Props["params"] }) {
  const { slug, token } = await params;
  const shop = await getShopBySlug(slug);
  if (!shop) notFound();
  const base = await shopBaseFor(slug);
  // This phone opened the customer's private My orders link before (only a random id; checked by my_orders).
  const signedIn = (await accountToken()) !== null;
  const r = await getTrack(shop.id, token);
  if (!r.ok) {
    const slow = r.reason === "slow";
    return (
      <div className="flex flex-col items-center gap-3 py-16 text-center">
        <h1 className="font-sf-heading text-xl font-semibold">{slow ? T.slowTitle : T.notFoundTitle}</h1>
        <p className="max-w-sm text-sf-muted">{slow ? T.slowText : T.notFoundText}</p>
        <Link href={shopHref(base)} className="mt-2 text-sm font-medium text-sf-accent-text underline underline-offset-4">{T.backToShop}</Link>
      </div>
    );
  }
  const o = r.order;
  const lang = await getShopLanguage(shop);
  const game = await readGame(shop.id, token);
  const state = trackState({ method: o.method, courier: o.courier, stage: o.stage, status: o.status, returned: o.returned });
  const head = state.end ? T.end[state.end] : T.now[state.current ?? "received"];
  // The small label above the headline, unless it would say the same thing ("Delivered" / "Delivered").
  const kicker = state.current && T.steps[state.current] !== head.big ? T.steps[state.current] : "";
  const wa = shop.whatsappNumber ? waLink(shop.whatsappNumber, fill(T.waText, { number: o.number })) : null;
  const pickupAddress = ownerText(shop.addressText, lang, shop.defaultLanguage);

  return (
    <div className="flex flex-col gap-4">
      {stillMoving(state) && <TrackRefresh />}

      {/* Dark top card: order · shop, WhatsApp, where it is now, progress. */}
      <section className="flex flex-col gap-3 rounded-3xl bg-sf-text p-5 text-sf-bg" aria-labelledby="track-now">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm font-semibold opacity-80">{fill(T.top, { number: o.number, shop: shop.name })}</p>
          {wa && (
            <a href={wa} target="_blank" rel="noopener noreferrer" className={`${btn} min-h-11 bg-sf-bg px-4 text-sf-text`}>
              {T.whatsapp}
            </a>
          )}
        </div>
        {kicker && <p className="text-xs font-bold uppercase tracking-wider opacity-80">{kicker}</p>}
        <h1 id="track-now" className="font-sf-heading text-3xl font-semibold leading-tight">{head.big}</h1>
        <p className="opacity-90">{head.sub}</p>
        {!state.end && (
          <div
            role="progressbar"
            aria-label={T.progress}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={state.progress}
            className="h-2 overflow-hidden rounded-full bg-sf-bg/25"
          >
            <div className="h-full rounded-full bg-sf-accent" style={{ width: `${Math.max(4, state.progress)}%` }} />
          </div>
        )}
        {o.stageAt && <p className="text-xs opacity-70">{fill(T.updated, { time: clock.format(Date.parse(o.stageAt)) })}</p>}
      </section>

      {/* Waiting for Whish: who to send to + the screenshot. */}
      {waitsForWhish(o) && o.whish?.name && o.whish.number && (
        <WhishPay
          amount={trackWhish(o).amount}
          cashFee={trackWhish(o).cashFee}
          dueAt={o.whish.dueAt}
          overdue={whishOverdue(o.whish.dueAt)}
          name={o.whish.name}
          number={o.whish.number}
          orderNumber={o.number}
          note={shop.whish?.note ?? null}
          upload={uploadTrackProofAction.bind(null, slug, token)}
        />
      )}

      {/* Own driver on the way: first name, cash to have ready, Call. */}
      {state.current === "out_for_delivery" && o.driver && (
        <section className="flex flex-wrap items-center gap-3 rounded-2xl border border-sf-border bg-sf-surface p-4">
          <div className="me-auto">
            <p className="text-xs font-semibold uppercase text-sf-muted">{T.driver}</p>
            <p className="text-lg font-semibold">{o.driver.name}</p>
            <p className="text-sm">
              {o.cash > 0 ? fill(T.cashReady, { amount: formatPrice(o.cash) }) : o.payment === "whish" ? T.nothingToPay : T.nothingToPayPaid}
            </p>
          </div>
          {o.driver.phone && (
            <a href={`tel:${o.driver.phone}`} className={`${btn} bg-sf-accent text-sf-on-accent`} aria-label={`${T.call} ${o.driver.name} ${formatLebanesePhone(o.driver.phone)}`}>
              {T.call}
            </a>
          )}
        </section>
      )}

      {/* Pickup ready: where + directions. */}
      {state.current === "ready" && o.method === "pickup" && (pickupAddress || shop.mapsUrl) && (
        <section className="flex flex-wrap items-center gap-3 rounded-2xl border border-sf-border bg-sf-surface p-4">
          <div className="me-auto">
            <p className="text-xs font-semibold uppercase text-sf-muted">{T.pickupAt}</p>
            {pickupAddress && <p className="font-semibold">{pickupAddress}</p>}
          </div>
          {shop.mapsUrl && (
            <a href={shop.mapsUrl} target="_blank" rel="noopener noreferrer" className={`${btn} bg-sf-accent text-sf-on-accent`}>{T.directions}</a>
          )}
        </section>
      )}

      {/* The steps with ticks. */}
      {!state.end && (
        <ol className="flex flex-col gap-0 rounded-2xl border border-sf-border bg-sf-surface p-4">
          {state.steps.map((s, i) => (
            <li key={s.key} className="flex items-start gap-3">
              <span className="flex flex-col items-center">
                <span
                  aria-hidden
                  className={`flex h-7 w-7 items-center justify-center rounded-full text-sm font-bold ${
                    s.done ? "bg-sf-accent text-sf-on-accent" : "border-2 border-sf-border text-sf-muted"
                  }`}
                >
                  {s.done ? "✓" : ""}
                </span>
                {i < state.steps.length - 1 && <span aria-hidden className={`h-6 w-0.5 ${state.steps[i + 1].done ? "bg-sf-accent" : "bg-sf-border"}`} />}
              </span>
              <span className={`pt-0.5 ${s.current ? "font-semibold" : s.done ? "" : "text-sf-muted"}`}>
                {stepLabel(s.key)}
                <span className="sr-only">{s.done ? " ✓" : ""}</span>
              </span>
            </li>
          ))}
        </ol>
      )}

      {/* The game after an order (Loyalty Part 4): only when this order has a play. */}
      {state.finished && game && (
        <GamePlay
          initial={game}
          play={playGameAction.bind(null, slug, token)}
          rewardsHref={signedIn ? shopHref(base, "/account") : null}
        />
      )}

      {/* Done: rate + order again. */}
      {state.finished && (
        <div className="flex flex-wrap gap-2">
          {o.reviewToken && shop.reviewsOn && (
            <Link href={shopHref(base, `/review/${o.reviewToken}`)} className={`${btn} bg-sf-accent text-sf-on-accent`}>{T.rate}</Link>
          )}
          <ReorderButton
            slug={slug}
            cartHref={shopHref(base, "/cart")}
            className={`${btn} border border-sf-border bg-sf-surface`}
            lines={(await getReorderLines(shop.id, [token]))[token] ?? []}
          />
        </div>
      )}
      {o.invoiceToken && (
        <Link href={shopHref(base, `/invoice/${o.invoiceToken}`)} className="self-start text-sm font-medium text-sf-accent-text underline underline-offset-4">{t.invoicePage.link}</Link>
      )}

      <YourOrder o={o} lbpRate={shop.lbpRate} />

      {/* My account only for a device already signed in (a forwarded tracking link never opens the history). */}
      {signedIn && <Link href={shopHref(base, "/account")} className={`${btn} border border-sf-border bg-sf-surface`}>{t.my.allOrders}</Link>}

      <Link href={shopHref(base)} className="text-center text-sm font-medium text-sf-accent-text underline underline-offset-4">{T.backToShop}</Link>
    </div>
  );
}

const stepLabel = (k: StepKey) => T.steps[k];


/** THE Whish amount (whishDue): items only when the Whish part is less than the customer total. */
function trackWhish(o: TrackData) {
  const itemsOnly = o.whishAmount !== null && o.whishAmount < o.total;
  return whishDue({
    payment: "whish", itemsOnly, shopTotal: o.toPay, // what is still owed (after a paid deposit / money paid before an edit)
    courierFee: itemsOnly ? o.total - (o.whishAmount as number) : null, deliveryFee: o.deliveryFee,
  }) ?? { amount: o.toPay, cashFee: 0, full: false };
}

/** Whish = items only: "On Whish $14 (Paid ✓)" + "Cash to the driver (delivery fee) $4". */
function trackSplit(o: TrackData) {
  if (o.payment !== "whish" || o.whishAmount === null) return null;
  const s = customerSplit(o.total, o.total - o.whishAmount);
  return s ? { ...s, paid: o.whish?.status === "received" } : null;
}

/** "Your order": lines, delivery, TVA, total · payment, address. */
function YourOrder({ o, lbpRate }: { o: TrackData; lbpRate: number | null }) {
  const address = o.address ? addressLines(o.address, t.backoffice.restaurant.kitchen.floor) : [];
  return (
    <section className="flex flex-col gap-3" aria-labelledby="your-order">
      <h2 id="your-order" className="text-lg font-semibold">{T.yourOrder}</h2>
      <ul className="flex flex-col gap-2 rounded-2xl border border-sf-border bg-sf-surface p-4 text-sm">
        {o.lines.map((l, i) => (
          <li key={i} className="flex justify-between gap-3">
            <span className="min-w-0">
              {l.quantity} × {l.name}
              {l.option && <span className="text-sf-muted"> — {l.option}</span>}
            </span>
            <span className="shrink-0 tabular-nums">{formatPrice(l.total)}</span>
          </li>
        ))}
      </ul>
      <OrderTotals
        subtotal={o.subtotal - o.discount}
        deliveryFee={o.deliveryFee}
        free={o.method === "delivery" && o.deliveryFee === 0}
        hideDelivery={o.method !== "delivery"}
        extras={o.extraFees}
        tva={o.tva}
        lbpRate={lbpRate}
        split={trackSplit(o)}
      />
      {o.fulfilDate && o.fulfilTime && <p className="text-sm font-semibold">{fill(T.scheduled, { day: formatDay(o.fulfilDate), time: o.fulfilTime })}</p>}
      <p className="text-sm text-sf-muted">{fill(T.paidWith, { method: paymentText(o.method, o.payment) })}</p>
      {address.length > 0 && (
        <p className="text-sm text-sf-muted">
          {T.deliverTo}: {address.join(", ")}
        </p>
      )}
    </section>
  );
}
