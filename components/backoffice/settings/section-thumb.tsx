import { paletteVars, type ResolvedPalette } from "@/lib/storefront/palette";
import type { SectionType } from "@/lib/storefront/section-types";

/**
 * A tiny drawn phone page (inline SVG, no image files) in the shop's own
 * theme colours: THIS section is drawn and outlined in the accent colour,
 * at its place on the page (top → bottom by its position); the rest of
 * the page is greyed bars. Uses only the colour tokens (--sf-*), so dark
 * palettes work; mirrored for right-to-left pages. Decorative only
 * (aria-hidden): the section name next to it is the label.
 */
const W = 38; // drawing width inside the screen
const H = 22; // drawing height
const X = 5; // left edge of the drawing

type Draw = (y: number) => React.ReactNode;

const bar = (x: number, y: number, w: number, h = 2, fill = "var(--sf-text)", o = 0.85) => (
  <rect x={x} y={y} width={w} height={h} rx={h / 2} fill={fill} opacity={o} />
);
const box = (x: number, y: number, w: number, h: number, fill = "var(--sf-surface)", r = 1.5) => (
  <rect x={x} y={y} width={w} height={h} rx={r} fill={fill} stroke="var(--sf-border)" strokeWidth={0.5} />
);
const photo = (x: number, y: number, w: number, h: number) => (
  <>
    {box(x, y, w, h, "var(--sf-border)")}
    <path d={`M${x + 1} ${y + h - 1} L${x + w * 0.4} ${y + h * 0.45} L${x + w * 0.65} ${y + h * 0.7} L${x + w * 0.8} ${y + h * 0.55} L${x + w - 1} ${y + h - 1} Z`} fill="var(--sf-muted)" opacity={0.6} />
  </>
);
const star = (cx: number, cy: number) => (
  <path
    d={`M${cx} ${cy - 2} L${cx + 0.6} ${cy - 0.6} L${cx + 2} ${cy - 0.6} L${cx + 0.9} ${cy + 0.3} L${cx + 1.3} ${cy + 1.8} L${cx} ${cy + 0.9} L${cx - 1.3} ${cy + 1.8} L${cx - 0.9} ${cy + 0.3} L${cx - 2} ${cy - 0.6} L${cx - 0.6} ${cy - 0.6} Z`}
    fill="var(--sf-accent)"
  />
);

const DRAW: Record<SectionType, Draw> = {
  announcement: (y) => (
    <>
      <rect x={X} y={y + 7} width={W} height={7} rx={1} fill="var(--sf-accent)" />
      {bar(X + 8, y + 9.5, 22, 2, "var(--sf-on-accent)", 1)}
    </>
  ),
  highlights: (y) => (
    <>
      {[0, 1, 2, 3].map((i) => (
        <g key={i}>
          <circle cx={X + 4.5 + i * 9.7} cy={y + 9} r={4} fill="var(--sf-border)" stroke="var(--sf-accent)" strokeWidth={0.9} />
          {bar(X + 2 + i * 9.7, y + 15.5, 5, 1.5)}
        </g>
      ))}
    </>
  ),
  hero: (y) => (
    <>
      {photo(X, y + 1, W, H - 2)}
      {bar(X + 3, y + 6, 22, 2.5, "var(--sf-text)", 1)}
      {bar(X + 3, y + 10, 16, 2.5, "var(--sf-text)", 1)}
      <rect x={X + 3} y={y + 15} width={11} height={4} rx={2} fill="var(--sf-accent)" />
    </>
  ),
  category_tiles: (y) => (
    <>
      {[0, 1, 2].map((c) =>
        [0, 1].map((r) => <g key={`${c}${r}`}>{photo(X + c * 13, y + 1 + r * 10.5, 12, 9.5)}</g>),
      )}
    </>
  ),
  product_row: (y) => (
    <>
      {[0, 1, 2].map((i) => (
        <g key={i}>
          {photo(X + i * 13, y + 1, 12, 14)}
          {bar(X + i * 13, y + 16.5, 8, 1.5)}
          {bar(X + i * 13, y + 19.5, 5, 1.5, "var(--sf-accent-text)", 1)}
        </g>
      ))}
    </>
  ),
  lookbook: (y) => (
    <>
      {photo(X, y + 1, 17, 20)}
      {photo(X + 19, y + 1, 17, 20)}
      {bar(X + 2, y + 17, 9, 2, "var(--sf-surface)", 1)}
      {bar(X + 21, y + 17, 9, 2, "var(--sf-surface)", 1)}
    </>
  ),
  promo_banner: (y) => (
    <>
      {box(X, y + 2, W, 18, "var(--sf-surface)")}
      {photo(X + 1.5, y + 3.5, 13, 15)}
      {bar(X + 17, y + 6, 17, 2.5, "var(--sf-text)", 1)}
      {bar(X + 17, y + 10, 12, 2)}
      <rect x={X + 17} y={y + 14} width={10} height={4} rx={2} fill="var(--sf-accent)" />
    </>
  ),
  occasions: (y) => (
    <>
      {bar(X, y + 4, 16, 2.5, "var(--sf-text)", 1)}
      {[0, 1, 2].map((i) => (
        <rect key={i} x={X + i * 13} y={y + 10} width={11.5} height={6} rx={3} fill={i === 0 ? "var(--sf-accent)" : "var(--sf-surface)"} stroke="var(--sf-accent)" strokeWidth={0.6} />
      ))}
    </>
  ),
  shade_finder: (y) => (
    <>
      {bar(X, y + 4, 16, 2.5, "var(--sf-text)", 1)}
      {["var(--sf-accent)", "var(--sf-accent-2)", "var(--sf-text)", "var(--sf-muted)", "var(--sf-border)"].map((c, i) => (
        <circle key={i} cx={X + 4 + i * 7.5} cy={y + 14} r={3.2} fill={c} stroke="var(--sf-border)" strokeWidth={0.5} />
      ))}
    </>
  ),
  flash_deal: (y) => (
    <>
      {box(X, y + 1, W, 20)}
      {photo(X + 1.5, y + 2.5, 14, 17)}
      {[0, 1, 2].map((i) => (
        <rect key={i} x={X + 18 + i * 6} y={y + 4} width={5} height={6} rx={1} fill="var(--sf-accent)" />
      ))}
      {bar(X + 18, y + 13, 14, 2)}
      {bar(X + 18, y + 16.5, 9, 2, "var(--sf-accent-text)", 1)}
    </>
  ),
  steps: (y) => (
    <>
      {[0, 1, 2].map((i) => (
        <g key={i}>
          <circle cx={X + 6 + i * 13} cy={y + 7} r={3.5} fill="var(--sf-accent)" />
          {bar(X + 1.5 + i * 13, y + 13, 9, 1.8)}
          {bar(X + 2.5 + i * 13, y + 16.5, 7, 1.8, "var(--sf-muted)", 0.8)}
        </g>
      ))}
    </>
  ),
  trust_badges: (y) => (
    <>
      {[0, 1, 2].map((i) => (
        <g key={i}>
          <rect x={X + 3 + i * 13} y={y + 4} width={7} height={7} rx={2} fill="var(--sf-accent-2)" />
          {bar(X + 1 + i * 13, y + 14, 11, 1.8)}
        </g>
      ))}
    </>
  ),
  review_highlight: (y) => (
    <>
      {box(X, y + 1, W, 20)}
      {[0, 1, 2, 3, 4].map((i) => <g key={i}>{star(X + 5 + i * 5, y + 6)}</g>)}
      {bar(X + 3, y + 11, 30, 1.8)}
      {bar(X + 3, y + 14.5, 24, 1.8)}
      {bar(X + 3, y + 18, 10, 1.6, "var(--sf-muted)", 0.9)}
    </>
  ),
  about: (y) => (
    <>
      {bar(X, y + 3, 14, 2.6, "var(--sf-text)", 1)}
      {bar(X, y + 9, 36, 1.8)}
      {bar(X, y + 12.5, 33, 1.8)}
      {bar(X, y + 16, 27, 1.8)}
    </>
  ),
  contact: (y) => (
    <>
      {[0, 1, 2].map((i) => (
        <g key={i}>
          <circle cx={X + 3} cy={y + 5 + i * 6} r={2.2} fill="var(--sf-accent)" />
          {bar(X + 7.5, y + 4 + i * 6, 18 - i * 3, 1.8)}
        </g>
      ))}
    </>
  ),
  specials: (y) => (
    <>
      {[0, 1, 2].map((i) => (
        <g key={i}>
          {photo(X + i * 13, y + 2, 11, 11)}
          {box(X + i * 13 + 1, y + 3, 5, 2.4, "var(--sf-accent)", 1.2)}
          {bar(X + i * 13, y + 15, 9, 1.6)}
        </g>
      ))}
    </>
  ),
  welcome: (y) => (
    <>
      {bar(X + 6, y + 6, 26, 2.6, "var(--sf-text)", 1)}
      {bar(X + 3, y + 11, 32, 1.8)}
      {bar(X + 8, y + 14.5, 22, 1.8)}
    </>
  ),
  all_items: (y) => (
    <>
      {box(X, y + 1, W, 3.5, "var(--sf-surface)", 1.75)}
      {[0, 1, 2].map((i) => (
        <g key={i}>
          {photo(X + i * 13, y + 6, 11, 11)}
          {bar(X + i * 13, y + 18.5, 8, 1.6)}
        </g>
      ))}
    </>
  ),
  footer_links: (y) => (
    <>
      <rect x={X - 2} y={y + 3} width={W + 4} height={17} fill="var(--sf-surface)" stroke="var(--sf-border)" strokeWidth={0.5} />
      {[0, 1].map((c) => [0, 1, 2].map((r) => <g key={`${c}${r}`}>{bar(X + 2 + c * 18, y + 6.5 + r * 4.2, 12 - r * 2, 1.6)}</g>))}
    </>
  ),
};

export function SectionThumb({
  type,
  index,
  total,
  palette,
  dim = false,
}: {
  type: SectionType;
  index: number;
  total: number;
  palette: ResolvedPalette;
  dim?: boolean; // hidden / not used: drawn faded
}) {
  // Where the section sits: top for the first, bottom for the last.
  const top = 8;
  const room = 76 - top - H;
  const y = top + (total > 1 ? (index / (total - 1)) * room : 0);
  const filler: number[] = [];
  for (let fy = top; fy < 75; fy += 5) if (fy + 3 < y - 1 || fy > y + H + 1) filler.push(fy);

  return (
    <svg
      viewBox="0 0 48 82"
      aria-hidden
      focusable="false"
      className={`h-[72px] w-[42px] shrink-0 rtl:-scale-x-100 ${dim ? "opacity-45 grayscale" : ""}`}
      style={paletteVars(palette) as React.CSSProperties}
    >
      {/* phone */}
      <rect x={1} y={1} width={46} height={80} rx={6} fill="var(--sf-bg)" stroke="var(--sf-text)" strokeOpacity={0.55} strokeWidth={1.2} />
      <rect x={18} y={3.5} width={12} height={1.6} rx={0.8} fill="var(--sf-text)" opacity={0.35} />
      {/* the rest of the page, greyed */}
      {filler.map((fy, i) => (
        <rect key={fy} x={X} y={fy} width={i % 3 === 2 ? 24 : 38} height={3} rx={1.5} fill="var(--sf-muted)" opacity={0.22} />
      ))}
      {/* this section */}
      <rect x={X - 2.5} y={y - 1.5} width={W + 5} height={H + 3} rx={2.5} fill="var(--sf-accent)" fillOpacity={0.12} stroke="var(--sf-accent)" strokeWidth={1.2} />
      {DRAW[type](y)}
    </svg>
  );
}
