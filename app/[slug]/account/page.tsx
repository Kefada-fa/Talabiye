import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { fill, plural, t } from "@/lib/i18n";
import { formatPrice } from "@/lib/format";
import { trackState } from "@/lib/orders/track";
import { customerSplit } from "@/lib/orders/whish-split";
import { lbpAmount } from "@/lib/storefront/view";
import { getShopBySlug } from "@/lib/storefront/data";
import { shopBaseFor } from "@/lib/storefront/shop-base";
import { shopHref } from "@/lib/storefront/shop-url";
import type { MyOrder } from "@/lib/storefront/my-orders";
import { getAccount } from "@/lib/account/data";
import { getReorderLines } from "@/lib/storefront/reorder";
import { ReorderButton } from "@/components/storefront/track-bits";
import { AddressCard, SignOutButton } from "@/components/storefront/my-bits";
import { MyRewards } from "@/components/storefront/my-rewards";
import { accountToken } from "@/lib/account/session";
import { readMyPlays } from "@/lib/loyalty/game-data";
import { gameDate } from "@/lib/loyalty/game";
import { AccountSignIn } from "@/components/storefront/account-sign-in";
import { PageLoading } from "@/components/storefront/page-loading";

type Props = PageProps<"/[slug]/account">;

const M = t.my;
const day = new Intl.DateTimeFormat(t.locale, { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Beirut" });
const btn = "inline-flex min-h-11 items-center justify-center rounded-full px-4 text-sm font-semibold";

export const metadata: Metadata = {
  title: t.account.title,
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

/**
 * My account: the customer's rewards, order in progress, past orders and saved addresses, after
 * signing in with their email + a 6-digit code (this device, 90 days). Typing an email alone
 * never shows anything; every read is server-only, for the signed-in account only.
 */
export default function AccountPage({ params }: Props) {
  // pb-28: the floating WhatsApp button never covers the last card.
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 px-4 pt-6 pb-28">
      <Suspense fallback={<PageLoading />}>
        <Account params={params} />
      </Suspense>
    </div>
  );
}

/** Where the order is, in one or two words. */
function statusText(o: MyOrder): string {
  const s = trackState({ method: o.method, courier: null, stage: o.stage, status: o.status, returned: o.stage === "returned" });
  if (s.end) return M.status[s.end];
  return t.track.steps[s.current ?? "received"];
}

/** One total, or (Whish = items only) "On Whish $14 · Cash to the driver $4" — never one mixed total. */
function MyTotal({ o, lbpRate }: { o: MyOrder; lbpRate: number | null }) {
  const split = o.whishAmount !== null ? customerSplit(o.total, o.total - o.whishAmount) : null;
  if (!split) return <p className="font-semibold tabular-nums">{formatPrice(o.total)}</p>;
  return (
    <p className="text-end text-sm tabular-nums">
      <span className="block font-semibold">
        {t.cart.split.whish} {formatPrice(split.whish)}{o.whishReceived ? ` · ${t.cart.split.paid}` : ""}
      </span>
      <span className="block text-sf-muted">{t.cart.split.cash} {formatPrice(split.cash)}</span>
      {lbpRate && split.cash > 0 && <span className="block text-xs text-sf-muted">{fill(t.tva.lbp, { amount: lbpAmount(split.cash, lbpRate) ?? "" })}</span>}
    </p>
  );
}

const isLive = (o: MyOrder) => {
  const s = trackState({ method: o.method, courier: null, stage: o.stage, status: o.status, returned: o.stage === "returned" });
  return !s.end && !s.finished && !!o.trackToken;
};

async function Account({ params }: Pick<Props, "params">) {
  const { slug } = await params;
  const shop = await getShopBySlug(slug);
  if (!shop) notFound();
  const base = await shopBaseFor(slug);
  const data = await getAccount(shop.id, { orders: true });

  if (!data) {
    return (
      <div className="flex flex-col items-center gap-4 py-8 text-center">
        <h1 className="font-sf-heading text-2xl font-semibold">{t.account.outTitle}</h1>
        <p className="max-w-sm text-sf-muted">{t.account.outText}</p>
        <AccountSignIn slug={slug} />
        <Link href={shopHref(base)} className="text-sm font-medium text-sf-accent-text underline underline-offset-4">{t.track.backToShop}</Link>
      </div>
    );
  }

  const loyalty = data.loyalty;
  const reorder = await getReorderLines(shop.id, data.orders.map((o) => o.trackToken ?? ""));
  const live = data.orders.find(isLive) ?? null;
  // Plays waiting (the game after an order): each opens that order's tracking page, where the game is.
  const token = await accountToken();
  const plays = token ? await readMyPlays(shop.id, token) : [];
  const past = data.orders.filter((o) => o !== live);

  return (
    <div className="flex flex-col gap-5">
      <header>
        <h1 className="font-sf-heading text-3xl font-semibold">{data.firstName ? fill(M.hi, { name: data.firstName }) : t.account.title}</h1>
        <p className="text-sm text-sf-muted" dir="ltr">{fill(t.account.signedInAs, { email: data.email })}</p>
      </header>

      {live && (
        <section aria-labelledby="my-now" className="flex flex-wrap items-center gap-3 rounded-3xl bg-sf-text p-5 text-sf-bg">
          <div className="me-auto">
            <h2 id="my-now" className="text-xs font-bold uppercase tracking-wider opacity-80">{M.now}</h2>
            <p className="font-sf-heading text-2xl font-semibold">{statusText(live)}</p>
            <p className="text-sm opacity-80">{live.number} · {live.whishAmount !== null && live.whishAmount < live.total ? `${t.cart.split.whish} ${formatPrice(live.whishAmount)} · ${t.cart.split.cash} ${formatPrice(live.total - live.whishAmount)}` : formatPrice(live.total)}</p>
          </div>
          <Link href={shopHref(base, `/track/${live.trackToken}`)} className={`${btn} bg-sf-bg text-sf-text`}>{M.track}</Link>
        </section>
      )}

      {plays.length > 0 && (
        <section aria-labelledby="my-plays" className="flex flex-col gap-2 rounded-3xl border border-sf-border bg-sf-surface p-5">
          <h2 id="my-plays" className="font-sf-heading text-xl font-semibold">{t.game.myTitle}</h2>
          <ul className="flex flex-col gap-2">
            {plays.map((p) => (
              <li key={p.trackToken} className="flex flex-wrap items-center gap-3">
                <span className="me-auto text-sm text-sf-muted">{fill(t.game.myOrder, { n: p.order, date: gameDate(p.playUntil) })}</span>
                <Link href={shopHref(base, `/track/${p.trackToken}#game-title`)} className={`${btn} bg-sf-accent text-sf-on-accent`}>{t.game.open}</Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {loyalty && (loyalty.kind !== "off" || loyalty.ready.length > 0) && <MyRewards data={loyalty} />}

      {(past.length > 0 || !live) && (
      <section aria-labelledby="my-past" className="flex flex-col gap-2">
        <h2 id="my-past" className="text-lg font-semibold">{M.past}</h2>
        {past.length === 0 && !live && <p className="text-sf-muted">{M.none}</p>}
        <ul className="flex flex-col gap-2">
          {past.map((o) => {
            const shown = o.items.slice(0, 3).map((i) => `${i.quantity} × ${i.name}`).join(", ");
            const more = o.items.length - 3;
            const finished = trackState({ method: o.method, courier: null, stage: o.stage, status: o.status, returned: o.stage === "returned" }).finished;
            return (
              <li key={o.number} className="flex flex-col gap-2 rounded-2xl border border-sf-border bg-sf-surface p-4">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <p className="me-auto font-semibold">
                    {day.format(Date.parse(o.createdAt))} · {o.table ? fill(M.table, { table: o.table }) : M.method[o.method]}
                  </p>
                  <MyTotal o={o} lbpRate={shop.lbpRate} />
                </div>
                <p className="text-sm text-sf-muted">
                  {shown}{more > 0 ? ` ${plural(more, M.more)}` : ""}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="me-auto rounded-full border border-sf-border px-2.5 py-0.5 text-xs font-semibold">{o.number} · {statusText(o)}</span>
                  {o.trackToken && !finished && (
                    <Link href={shopHref(base, `/track/${o.trackToken}`)} className={`${btn} border border-sf-border`}>{M.track}</Link>
                  )}
                  {o.invoiceToken && (
                    <Link href={shopHref(base, `/invoice/${o.invoiceToken}`)} className={`${btn} border border-sf-border`}>{t.invoicePage.link}</Link>
                  )}
                  {o.rated ? (
                    <span className="text-sm font-semibold">{M.rated}</span>
                  ) : (
                    o.reviewToken && finished && shop.reviewsOn && (
                      <Link href={shopHref(base, `/review/${o.reviewToken}`)} className={`${btn} border border-sf-border`}>{M.rate}</Link>
                    )
                  )}
                  {!o.table && (
                    <ReorderButton
                      slug={slug}
                      cartHref={shopHref(base, "/cart")}
                      className={`${btn} bg-sf-accent text-sf-on-accent`}
                      lines={(o.trackToken && reorder[o.trackToken]) || []}
                    />
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </section>
      )}

      <section aria-labelledby="my-addresses" className="flex flex-col gap-2">
        <h2 id="my-addresses" className="text-lg font-semibold">{M.addresses}</h2>
        {data.addresses.length === 0 ? (
          <p className="text-sm text-sf-muted">{M.noAddresses}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {data.addresses.map((a) => <AddressCard key={a.id} slug={slug} a={a} floorWord={t.backoffice.restaurant.kitchen.floor} />)}
          </ul>
        )}
      </section>

      <p className="text-center text-sm text-sf-muted">{t.account.note}</p>
      <div className="flex justify-center"><SignOutButton slug={slug} label={t.account.signOut} /></div>
      <Link href={shopHref(base)} className="text-center text-sm font-medium text-sf-accent-text underline underline-offset-4">{t.track.backToShop}</Link>
    </div>
  );
}
