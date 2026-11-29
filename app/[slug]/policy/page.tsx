import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { t } from "@/lib/i18n";
import { getShopView } from "@/lib/storefront/shop-view";
import { SKINS } from "@/lib/storefront/skins";
import { ownerText } from "@/lib/i18n/owner-text";

export const metadata: Metadata = { title: t.shop.policyPage.title };

/** The shop's policy (Settings → Return and exchange). Off or empty → 404. */
export default function PolicyPage({ params }: PageProps<"/[slug]/policy">) {
  return (
    <Suspense fallback={<p className="py-16 text-center text-sf-muted">{t.common.loading}</p>}>
      <Policy params={params} />
    </Suspense>
  );
}

async function Policy({ params }: { params: PageProps<"/[slug]/policy">["params"] }) {
  const view = await getShopView((await params).slug);
  if (!view) notFound();
  const { shop, theme, reader } = view;
  const text = shop.policyOn ? ownerText({ base: shop.policyText, translations: shop.translations, field: "policy_text" }, reader.lang, reader.def) : "";
  if (!text) notFound();
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-4 py-8">
      <h1 className={`${SKINS[theme].heading} text-4xl`}>{t.shop.policyPage.title}</h1>
      <p className="whitespace-pre-line leading-relaxed">{text}</p>
    </div>
  );
}
