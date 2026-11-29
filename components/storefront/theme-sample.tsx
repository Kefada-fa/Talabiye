import { fill, t } from "@/lib/i18n";
import { paletteVars, type ResolvedPalette } from "@/lib/storefront/palette";
import { THEMES, type ThemeId } from "@/lib/storefront/themes";
import { THEME_FONT_VARS } from "@/lib/storefront/fonts";

/**
 * A small phone-sized sample of a theme + palette (Settings → Theme live
 * preview). Uses ONLY the colour tokens (bg-sf-*, text-sf-*) and the
 * theme's fonts, like the real shop page will. Shows the shop's own name,
 * logo, welcome text and first items when it has them.
 */
export type SampleItem = { name: string; price: string; salePrice?: string | null; photo: string | null };

const SHAPE: Record<ThemeId, { card: string; button: string; hero: string; heading: string }> = {
  atelier: { card: "rounded-none", button: "rounded-none uppercase tracking-[0.18em] text-[10px]", hero: "rounded-none", heading: "italic" },
  glow: { card: "rounded-3xl", button: "rounded-full", hero: "rounded-[28px]", heading: "tracking-wide" },
  pulse: { card: "rounded-lg border border-sf-border", button: "rounded-md uppercase tracking-wider text-[10px]", hero: "rounded-xl", heading: "uppercase" },
  menu: { card: "rounded-2xl", button: "rounded-full", hero: "rounded-2xl", heading: "" },
  bloom: { card: "rounded-3xl border-2 border-sf-text shadow-[3px_3px_0_0_var(--sf-text)]", button: "rounded-full border-2 border-sf-text", hero: "rounded-[32px]", heading: "" },
};

export function ThemeSample({
  theme,
  palette,
  shopName,
  logoUrl,
  heroText,
  items,
}: {
  theme: ThemeId;
  palette: ResolvedPalette;
  shopName: string;
  logoUrl: string | null;
  heroText: string | null;
  items: SampleItem[];
}) {
  const th = t.backoffice.settings.theme;
  const def = THEMES[theme];
  const shape = SHAPE[theme];
  const style = {
    ...paletteVars(palette),
    "--sf-font-heading": `var(${def.fonts.heading.cssVar})`,
    "--sf-font-body": `var(${def.fonts.body.cssVar})`,
  } as React.CSSProperties;
  const shown: SampleItem[] = items.length
    ? items.slice(0, 4)
    : [1, 2, 3, 4].map((n) => ({ name: fill(th.sampleItem, { n }), price: "$24", salePrice: n === 1 ? "$18" : null, photo: null }));

  return (
    <div
      className={`${THEME_FONT_VARS[theme]} mx-auto w-full max-w-[300px] overflow-hidden rounded-[36px] border-[6px] border-zinc-900 bg-sf-bg font-sf-body text-sf-text shadow-xl`}
      style={style}
      aria-hidden
    >
      <div className="h-[540px] overflow-hidden">
        <div className="overflow-hidden whitespace-nowrap bg-sf-accent px-3 py-1.5 text-center text-[10px] font-semibold text-sf-on-accent">
          {th.sampleAnnouncement}
        </div>
        <div className="flex items-center gap-2 border-b border-sf-border bg-sf-surface px-3 py-2.5">
          {logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element -- small preview of the shop's own logo
            <img src={logoUrl} alt="" className="h-7 w-7 rounded-full object-cover" />
          ) : (
            <span className="flex h-7 w-7 items-center justify-center rounded-full bg-sf-accent text-xs font-bold text-sf-on-accent">
              {shopName.trim().charAt(0).toUpperCase() || "?"}
            </span>
          )}
          <span className={`truncate font-sf-heading text-base font-semibold ${shape.heading}`}>{shopName}</span>
        </div>

        <div className="p-3">
          <div className={`flex flex-col gap-2 bg-sf-surface p-4 ${shape.hero}`}>
            <p className={`font-sf-heading text-xl leading-tight ${shape.heading}`}>{heroText?.trim() || th.sampleHero}</p>
            <span className={`w-fit bg-sf-accent px-3 py-1.5 text-[11px] font-semibold text-sf-on-accent ${shape.button}`}>{th.sampleButton}</span>
          </div>

          <div className="mt-3 grid grid-cols-2 gap-2.5">
            {shown.map((item, i) => (
              <div key={i} className={`overflow-hidden bg-sf-surface ${shape.card}`}>
                <div className="relative aspect-[4/5] bg-sf-border">
                  {item.photo && (
                    // eslint-disable-next-line @next/next/no-img-element -- small preview of the shop's own photo
                    <img src={item.photo} alt="" className="h-full w-full object-cover" />
                  )}
                  {item.salePrice && (
                    <span className="absolute start-1.5 top-1.5 rounded-full bg-sf-accent-2 px-2 py-0.5 text-[9px] font-bold text-sf-on-accent-2">
                      {th.sampleSale}
                    </span>
                  )}
                </div>
                <div className="flex flex-col gap-1 p-2">
                  <span className="truncate text-[11px]">{item.name}</span>
                  <span className="flex items-baseline gap-1 text-[11px]">
                    {item.salePrice ? (
                      <>
                        <b className="text-sf-accent-text">{item.salePrice}</b>
                        <s className="text-sf-muted">{item.price}</s>
                      </>
                    ) : (
                      <b>{item.price}</b>
                    )}
                  </span>
                  <span className={`mt-0.5 bg-sf-accent py-1 text-center text-[10px] font-semibold text-sf-on-accent ${shape.button}`}>
                    {th.sampleAdd}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
