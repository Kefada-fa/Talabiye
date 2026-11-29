import { Suspense } from "react";
import { brand } from "@/config/brand";
import { fill, t } from "@/lib/i18n";
import { HEX, paletteCss, readableShade, textOn } from "@/lib/storefront/palette";
import { getShopBySlug } from "@/lib/storefront/data";
import { resolveShopPalette } from "@/lib/storefront/theme-settings";
import { currentThemePreview, type ThemePreview } from "@/lib/storefront/theme-preview";
import { getShopLanguage } from "@/lib/storefront/shop-language-server";
import { themeOf } from "@/lib/storefront/themes";
import type { StoreShop } from "@/lib/storefront/types";
import { ShopHeader, ShopHeaderSkeleton } from "@/components/storefront/shop-header";

/**
 * Frame for every page of one shop: the shop's own header, the page, and a
 * small "Powered by <platform>" footer.
 * The URL slug is read inside <Suspense> (required with Cache Components).
 */
export default function ShopLayout({ children, params }: LayoutProps<"/[slug]">) {
  return (
    <div dir={t.dir} className="flex min-h-full flex-1 flex-col bg-zinc-50 text-zinc-900">
      <Suspense fallback={<ShopHeaderSkeleton />}>
        <HeaderLoader params={params} />
      </Suspense>

      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-6">{children}</main>

      <footer className="py-6 text-center text-xs text-zinc-400">
        {fill(t.common.poweredBy, { brand: brand.name })}
      </footer>
    </div>
  );
}

async function HeaderLoader({ params }: { params: LayoutProps<"/[slug]">["params"] }) {
  const { slug } = await params;
  const shop = await getShopBySlug(slug);
  // Unknown shop: no header; the page itself shows the friendly 404.
  if (!shop) return null;
  const [preview, lang] = await Promise.all([currentThemePreview(shop.id), getShopLanguage(shop)]);
  return (
    <>
      <ShopColors shop={shop} preview={preview} />
      {preview && <PreviewBanner slug={shop.slug} preview={preview} />}
      <ShopHeader shop={shop} lang={lang} />
    </>
  );
}

/**
 * The shop's palette (Settings → Theme & colours), or the owner's private
 * "Try on my shop" preview:
 *   --sf-* = all the colour tokens (the new shop page, 10.3);
 *   --brand-* = what today's simple page uses, on its light background —
 *     always a readable shade (never unreadable text).
 * Colours are #RRGGBB only (checked), so nothing else can reach the CSS.
 */
function ShopColors({ shop, preview }: { shop: StoreShop; preview: ThemePreview | null }) {
  const theme = preview?.theme ?? shop.theme;
  const { palette } = resolveShopPalette(theme, preview?.settings ?? shop.themeSettings);
  const primary = readableShade(palette.accent, ["#FFFFFF", "#FAFAFA"]);
  const accent = readableShade(palette.accent2, ["#FFFFFF", "#FAFAFA"]);
  if (![primary, accent].every((c) => HEX.test(c))) return null;
  const css =
    `html { ${paletteCss(palette)} ` +
    `--brand-primary: ${primary} !important; --brand-on-primary: ${textOn(primary)} !important; --brand-accent: ${accent} !important; }`;
  return <style>{css}</style>;
}

function PreviewBanner({ slug, preview }: { slug: string; preview: ThemePreview }) {
  return (
    <div role="status" className="bg-zinc-900 px-4 py-2 text-center text-sm text-white">
      {fill(t.shop.previewBanner, { theme: themeOf(preview.theme).name })}{" "}
      {/* A plain link: it goes to a route that clears the preview cookie. */}
      <a href={`/${slug}/try/end`} className="inline-flex min-h-11 items-center font-semibold underline">
        {t.shop.previewEnd}
      </a>
    </div>
  );
}
