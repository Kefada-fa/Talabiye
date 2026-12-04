import type { Metadata } from "next";
import { FocusedPhoto } from "@/components/photo/focused-photo";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { fill, t } from "@/lib/i18n";
import { getShopBySlug } from "@/lib/storefront/data";
import { getShopView } from "@/lib/storefront/shop-view";
import { SKINS } from "@/lib/storefront/skins";
import { shopText, txt } from "@/lib/storefront/view";
import { ShopImage } from "@/components/storefront/shop-image";

export async function generateMetadata({ params }: PageProps<"/[slug]/about">): Promise<Metadata> {
  const shop = await getShopBySlug((await params).slug);
  return { title: shop ? fill(t.shop.aboutPage.title, { shop: shop.name }) : t.shop.notFoundTitle };
}

/** About page: the About text + the About photo (or the logo). Empty → 404. */
export default function AboutPage({ params }: PageProps<"/[slug]/about">) {
  return (
    <Suspense fallback={<p className="py-16 text-center text-sf-muted">{t.common.loading}</p>}>
      <About params={params} />
    </Suspense>
  );
}

async function About({ params }: { params: PageProps<"/[slug]/about">["params"] }) {
  const view = await getShopView((await params).slug);
  if (!view) notFound();
  const { shop, theme, reader } = view;
  const text = txt(shop.aboutText, reader);
  const photo = shop.aboutPhotoUrl;
  if (!text && !photo) notFound();
  const skin = SKINS[theme];
  const name = shopText(shop, "name", reader);
  return (
    <div className="mx-auto grid w-full max-w-[1200px] items-start gap-8 px-4 py-8 md:grid-cols-2 md:gap-12">
      {photo ? (
        <ShopImage src={photo} focus={shop.aboutPhotoFocus} alt={name} sizes="(min-width: 768px) 50vw, 100vw" preload className="aspect-[4/5] w-full rounded-3xl" />
      ) : shop.logoUrl ? (
        <FocusedPhoto src={shop.logoUrl} focus={shop.logoFocus} alt="" className="mx-auto h-40 w-40 rounded-full border border-sf-border md:mx-0" />
      ) : null}
      <div className="flex min-w-0 flex-col gap-5">
        <h1 className={`${skin.heading} text-4xl`}>{fill(t.shop.aboutPage.title, { shop: name })}</h1>
        {text && <p className="whitespace-pre-line text-lg leading-relaxed">{text}</p>}
      </div>
    </div>
  );
}
