import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { t } from "@/lib/i18n";
import { getShopBySlug } from "@/lib/storefront/data";
import { shopHref } from "@/lib/storefront/shop-url";
import { getTableMode } from "@/lib/restaurant/table-session";
import { TableBill } from "@/components/storefront/table/table-bill";
import { TableRewards } from "@/components/storefront/table/table-rewards";
import { loyaltyOn } from "@/lib/loyalty/my";
import { getAccount } from "@/lib/account/data";

import { getProducts } from "@/lib/storefront/data";
import { createAdminClient } from "@/lib/supabase/admin";

export const metadata: Metadata = { title: t.table.billTitle, robots: { index: false } };

/** "Your table's bill" — only for a phone in table mode (signed cookie). */
export default function TableBillPage({ params }: PageProps<"/[slug]/table">) {
  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-4 px-4 py-6">
      <h1 className="font-sf-heading text-3xl font-semibold">{t.table.billTitle}</h1>
      <Suspense fallback={<p className="py-10 text-center text-sf-muted">{t.common.loading}</p>}>
        <Bill params={params} />
      </Suspense>
    </div>
  );
}

async function Bill({ params }: { params: PageProps<"/[slug]/table">["params"] }) {
  const { slug } = await params;
  const shop = await getShopBySlug(slug);
  if (!shop) notFound();
  const mode = await getTableMode(shop);
  if (mode?.state !== "on") {
    return (
      <div className="sf-notice flex flex-col items-start gap-3">
        <p className="font-semibold">{t.table.ended}</p>
        <Link href={shopHref(shop.base)} className="min-h-11 content-center rounded-full bg-sf-accent px-5 font-semibold text-sf-on-accent">{t.common.backToShop}</Link>
      </div>
    );
  }
  return (
    <>
      <TableBill slug={shop.slug} base={shop.base} table={mode.table} lbpRate={shop.lbpRate} />
      <BillRewards shopId={shop.id} slug={shop.slug} base={shop.base} bill={mode.token.bill ?? null} />
    </>
  );
}

/** "Use a reward on this bill": only a phone opened from its My orders link (cookie); typing a phone shows nothing. */
async function BillRewards({ shopId, slug, base, bill }: { shopId: string; slug: string; base: string; bill: string | null }) {
  if (!bill) return null;
  const account = await getAccount(shopId, { products: await getProducts(shopId) });
  if (!account) {
    return (await loyaltyOn(shopId)) ? (
      <p className="sf-notice flex flex-wrap items-center justify-between gap-2 rounded-xl p-3 text-sm">
        <span>{t.loyalty.table.linkFirst}</span>
        <Link href={shopHref(base, "/account")} className="inline-flex min-h-11 items-center font-semibold text-sf-accent-text underline underline-offset-4">{t.loyalty.table.signIn}</Link>
      </p>
    ) : null;
  }
  const my = account.loyalty;
  if (!my) return null;
  if (!my.settings.useTypes.includes("dine_in")) return null;
  const admin = createAdminClient();
  const { data: b } = admin ? await admin.from("table_bills").select("reward_id, reward_label, reward_amount, status").eq("id", bill).eq("shop_id", shopId).maybeSingle() : { data: null };
  if (!b || b.status !== "open") return null;
  const options = [...my.ready, ...my.pointsRewards];
  if (options.length === 0 && !b.reward_id) return null;
  return (
    <TableRewards
      slug={slug}
      points={my.points}
      options={options}
      chosen={b.reward_id ? { label: b.reward_label as string, amount: Number(b.reward_amount) } : null}
    />
  );
}
