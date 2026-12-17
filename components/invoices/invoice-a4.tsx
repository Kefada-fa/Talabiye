/*
 * Step 13: the shop's A4 invoice (Kefada's KF-0005 layout) + the gift slip. Pure drawing from InvoiceView:
 * used by the back-office print page, the Settings preview, the private link and the PDF. Colours come from the
 * shop's palette through invoiceColors() (every text 4.5:1); fonts = the shop theme's heading / body fonts.
 * Logical CSS only (start / end), so the Arabic invoice mirrors by itself.
 */
import { brand } from "@/config/brand";
import { fill, plural } from "@/lib/i18n";
import { formatPrice } from "@/lib/format";
import { formatLebanesePhone } from "@/lib/phone";
import { invoiceColors, type InvoiceView, packingLines } from "@/lib/invoices/invoice";
import { invoiceWords } from "@/lib/invoices/words";
import { THEME_FONT_VARS } from "@/lib/storefront/fonts";
import { INVOICE_ARABIC_FAMILY, INVOICE_ARABIC_VAR } from "@/lib/invoices/fonts";
import { THEMES, type ThemeId } from "@/lib/storefront/themes";
import type { ResolvedPalette } from "@/lib/storefront/palette";

type Props = { view: InvoiceView; theme: ThemeId; palette: ResolvedPalette };

const phoneText = (p: string | null) => {
  if (!p) return null;
  try { return formatLebanesePhone(p); } catch { return p; }
};

function Frame({ view, theme, palette, children }: Props & { children: React.ReactNode }) {
  const f = THEMES[theme].fonts;
  const c = invoiceColors(palette);
  return (
    <article
      dir={view.dir}
      lang={view.lang}
      className={`${THEME_FONT_VARS[theme]} ${INVOICE_ARABIC_VAR} invoice-page relative mx-auto flex min-h-[297mm] w-full max-w-[210mm] flex-col bg-white shadow-sm print:shadow-none`}
      style={{
        color: c.ink,
        // Arabic: the theme font BY NAME (Latin letters), then the Arabic font — never next/font's Arial fallback, which
        // has Arabic letters on Windows and would catch them first.
        fontFamily: view.lang === "ar" ? `'${f.body.family}', ${INVOICE_ARABIC_FAMILY}, system-ui, sans-serif` : `var(${f.body.cssVar}), system-ui, sans-serif`,
        ["--inv-heading" as string]: view.lang === "ar" ? `'${f.heading.family}', ${INVOICE_ARABIC_FAMILY}, Georgia, serif` : `var(${f.heading.cssVar}), Georgia, serif`,
        printColorAdjust: "exact",
        WebkitPrintColorAdjust: "exact",
      }}
    >
      {children}
    </article>
  );
}

function Band({ view, palette, title, sub }: { view: InvoiceView; palette: ResolvedPalette; title: string; sub: string }) {
  const c = invoiceColors(palette);
  return (
    <header className="flex items-center justify-between gap-6 px-[12mm] py-[9mm]" style={{ background: c.band, borderBlockEnd: `3px solid ${c.bandRule}` }}>
      <div className="flex min-w-0 items-center gap-5">
        <div className="flex size-[22mm] shrink-0 items-center justify-center overflow-hidden rounded-full bg-white" style={{ border: `2px solid ${c.bandRule}` }}>
          {view.shop.logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element -- printed / PDF page: a plain image is the most reliable
            <img src={view.shop.logoUrl} alt="" className="size-full object-cover" />
          ) : (
            <span className="text-[9mm] font-semibold" style={{ color: c.bandInk, fontFamily: "var(--inv-heading)" }}>{view.shop.initials}</span>
          )}
        </div>
        <div className="min-w-0">
          <p className="break-words text-[11mm] leading-tight" style={{ color: c.bandInk, fontFamily: "var(--inv-heading)" }}>{view.shop.name}</p>
          {view.shop.tagline && <p className="mt-1 text-[3.4mm] uppercase tracking-[0.2em] rtl:tracking-normal" style={{ color: c.bandMuted }} dir="auto">{view.shop.tagline}</p>}
        </div>
      </div>
      <div className="shrink-0 text-end">
        <p className="text-[10mm] italic leading-none rtl:not-italic" style={{ color: c.bandInk, fontFamily: "var(--inv-heading)" }}>{title}</p>
        <p className="mt-2 text-[5mm] font-bold" style={{ color: c.bandInk }}>{view.number}</p>
        <p className="text-[4mm]" style={{ color: c.bandInk }}>{sub}</p>
      </div>
    </header>
  );
}

function Label({ children, color }: { children: React.ReactNode; color: string }) {
  return <p className="text-[3.3mm] font-bold uppercase tracking-[0.12em] rtl:tracking-normal" style={{ color }}>{children}</p>;
}

function Footer({ view, palette }: { view: InvoiceView; palette: ResolvedPalette }) {
  const W = invoiceWords(view.lang);
  const c = invoiceColors(palette);
  const contacts = [
    view.shop.whatsapp ? fill(W.whatsapp, { number: phoneText(view.shop.whatsapp) ?? "" }) : null,
    view.shop.instagram ? fill(W.instagram, { handle: view.shop.instagram }) : null,
  ].filter(Boolean);
  return (
    <footer className="mt-4 text-center">
      <p className="text-[7mm]" style={{ color: c.accentInk, fontFamily: "var(--inv-heading)" }}>{fill(W.thanks, { shop: view.shop.name })}</p>
      {contacts.length > 0 && <p className="mt-1 text-[3.8mm]" style={{ color: c.muted }}>{contacts.join(" · ")}</p>}
      <p className="mt-3 text-[2.8mm] uppercase tracking-[0.15em] rtl:tracking-normal" style={{ color: c.muted }}>{fill(W.powered, { brand: brand.name })}</p>
    </footer>
  );
}

function BilledTo({ view, palette }: { view: InvoiceView; palette: ResolvedPalette }) {
  const W = invoiceWords(view.lang);
  const c = invoiceColors(palette);
  return (
    <div className="min-w-0">
      <Label color={c.muted}>{W.billedTo}</Label>
      <p className="mt-2 text-[5.5mm] font-semibold" dir="auto">{view.billedTo.name || "—"}</p>
      {view.billedTo.phone && <p className="text-[4.2mm]" style={{ color: c.muted }} dir="ltr">{phoneText(view.billedTo.phone)}</p>}
      {view.billedTo.address ? (
        view.billedTo.address.map((l, i) => <p key={i} className="text-[4mm]" style={{ color: c.muted }} dir="auto">{l}</p>)
      ) : (
        <p className="text-[4mm]" style={{ color: c.muted }}>{W.pickup}</p>
      )}
    </div>
  );
}

/** The A4 invoice. */
export function InvoiceA4(props: Props) {
  const { view, palette } = props;
  const W = invoiceWords(view.lang);
  const c = invoiceColors(palette);
  const cell = "py-[3.2mm] align-top";
  return (
    <Frame {...props}>
      <Band view={view} palette={palette} title={W.invoice} sub={view.date} />
      {view.cancelled && (
        <p
          aria-label={W.cancelled}
          className="pointer-events-none absolute start-1/2 top-[120mm] -translate-x-1/2 -rotate-12 rounded-lg border-[1.2mm] px-6 py-2 text-[14mm] font-black uppercase tracking-[0.2em] rtl:tracking-normal opacity-80 rtl:translate-x-1/2"
          style={{ color: "#B42318", borderColor: "#B42318" }}
        >
          {W.cancelled}
        </p>
      )}
      <div className="flex flex-1 flex-col px-[12mm] pt-[9mm] pb-[8mm]">
        <div className="flex items-start justify-between gap-8">
          <BilledTo view={view} palette={palette} />
          <div className="text-end">
            <Label color={c.muted}>{W.payment}</Label>
            <p className="mt-2 text-[5.5mm] font-semibold">{view.payment}</p>
            {view.exchangeOf && <p className="mt-1 text-[4mm]" style={{ color: c.muted }}>{fill(W.exchangeOf, { number: view.exchangeOf })}</p>}
          </div>
        </div>

        <table className="mt-[9mm] w-full border-collapse text-[4.2mm]">
          <thead>
            <tr style={{ borderBlockEnd: `2px solid ${c.rule}` }}>
              <th className="pb-[2.5mm] text-start"><Label color={c.muted}>{W.item}</Label></th>
              {view.optionHeader && <th className="w-[22mm] pb-[2.5mm] text-start"><Label color={c.muted}>{view.optionHeader}</Label></th>}
              <th className="w-[14mm] pb-[2.5mm] text-start"><Label color={c.muted}>{W.qty}</Label></th>
              <th className="w-[22mm] pb-[2.5mm] text-end"><Label color={c.muted}>{W.price}</Label></th>
              <th className="w-[24mm] pb-[2.5mm] text-end"><Label color={c.muted}>{W.amount}</Label></th>
            </tr>
          </thead>
          <tbody>
            {view.lines.map((l, i) => (
              <tr key={i} style={{ borderBlockEnd: "1px solid #E7E2E0" }}>
                <td className={`${cell} pe-3`}>
                  <p className="font-semibold" dir="auto">{l.name}</p>
                  {l.code && <p className="text-[3.4mm]" style={{ color: c.muted }}>{fill(W.code, { code: l.code })}</p>}
                </td>
                {view.optionHeader && <td className={`${cell} pe-2`}>{l.options}</td>}
                <td className={cell}>{l.qty}</td>
                <td className={`${cell} text-end tabular-nums`}>{l.free ? W.free : formatPrice(l.price)}</td>
                <td className={`${cell} text-end font-bold tabular-nums`}>{l.free ? W.free : formatPrice(l.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <div className="mt-[5mm] flex justify-end">
          <div className="w-[85mm] max-w-full">
            <dl className="flex flex-col gap-[1.6mm] text-[4.2mm]">
              {view.totals.map((l, i) => (
                <div key={i} className="flex justify-between gap-4" style={{ color: c.muted }}>
                  <dt>{l.label}</dt>
                  <dd className="tabular-nums" style={{ color: c.ink }}>{l.text}</dd>
                </div>
              ))}
            </dl>
            <div className="mt-[3mm] flex items-center justify-between rounded-[2.5mm] px-[4.5mm] py-[3.5mm]" style={{ background: c.tint }}>
              <span className="text-[6mm] font-semibold">{W.total}</span>
              <span className="text-[6.5mm] font-bold tabular-nums">{view.totalText}</span>
            </div>
            {view.lbp && <p className="mt-1 text-end text-[3.6mm]" style={{ color: c.muted }}>{view.lbp}</p>}
            <p className="mt-[2.5mm] text-end text-[4.2mm] font-bold" style={{ color: view.status.kind === "cancelled" ? "#B42318" : c.ink }}>{view.status.text}</p>
            {view.money.map((m, i) => <p key={i} className="text-end text-[4mm] font-semibold">{m}</p>)}
            {view.notes.map((m, i) => <p key={i} className="mt-1 text-end text-[3.6mm]" style={{ color: c.muted }}>{m}</p>)}
          </div>
        </div>

        {view.gift && (
          <section className="mt-[6mm] rounded-[2.5mm] px-[5mm] py-[3.5mm]" style={{ border: `1px solid ${c.rule}` }}>
            <Label color={c.accentInk}>{W.gift}</Label>
            {view.gift.wrap && <p className="mt-1 text-[4mm]">{W.giftWrap}</p>}
            {view.gift.message && <p className="mt-1 whitespace-pre-line text-[4mm]">{W.giftMessage}: <bdi>{view.gift.message}</bdi></p>}
          </section>
        )}

        <div className="mt-auto pt-[8mm]">
          {view.policy && (
            <section className="rounded-[2.5mm] px-[5mm] py-[4mm]" style={{ border: `1.5px solid ${c.rule}` }}>
              <Label color={c.accentInk}>{W.policyTitle}</Label>
              <div className="mt-1.5 text-[4mm] leading-relaxed">
                {view.policy.split("\n").map((line, i) => <p key={i} dir="auto" className="min-h-[1em]">{line}</p>)}
              </div>
            </section>
          )}
          <Footer view={view} palette={palette} />
        </div>
      </div>
    </Frame>
  );
}

/** The gift slip: what is in the parcel, the message — never a price. */
export function GiftSlip(props: Props) {
  const { view, palette } = props;
  const W = invoiceWords(view.lang);
  const c = invoiceColors(palette);
  return (
    <Frame {...props}>
      <Band view={view} palette={palette} title={W.giftSlip} sub={view.date} />
      <div className="flex flex-1 flex-col px-[12mm] pt-[9mm] pb-[8mm]">
        <div>
          <Label color={c.muted}>{W.giftFor}</Label>
          <p className="mt-2 text-[5.5mm] font-semibold" dir="auto">{view.billedTo.name || "—"}</p>
        </div>
        {view.gift?.message && (
          <section className="mt-[7mm] rounded-[2.5mm] px-[6mm] py-[6mm] text-center" style={{ background: c.tint }}>
            <Label color={c.accentInk}>{W.giftMessage}</Label>
            <p className="mt-2 whitespace-pre-line text-[6mm]" style={{ fontFamily: "var(--inv-heading)" }} dir="auto">{view.gift.message}</p>
          </section>
        )}
        <table className="mt-[8mm] w-full border-collapse text-[4.2mm]">
          <thead>
            <tr style={{ borderBlockEnd: `2px solid ${c.rule}` }}>
              <th className="pb-[2.5mm] text-start"><Label color={c.muted}>{W.item}</Label></th>
              {view.optionHeader && <th className="w-[40mm] pb-[2.5mm] text-start"><Label color={c.muted}>{view.optionHeader}</Label></th>}
              <th className="w-[14mm] pb-[2.5mm] text-end"><Label color={c.muted}>{W.qty}</Label></th>
            </tr>
          </thead>
          <tbody>
            {view.lines.map((l, i) => (
              <tr key={i} style={{ borderBlockEnd: "1px solid #E7E2E0" }}>
                <td className="py-[3.2mm] pe-3 font-semibold"><span dir="auto">{l.name}</span></td>
                {view.optionHeader && <td className="py-[3.2mm] pe-2">{l.options}</td>}
                <td className="py-[3.2mm] text-end">{l.qty}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="mt-auto pt-[8mm]">
          <Footer view={view} palette={palette} />
        </div>
      </div>
    </Frame>
  );
}


/**
 * Packing slip (Step 13.4): what goes in the parcel — the customer, the address, every item with its code, options and
 * quantity, a tick box per line, gift wrap / gift slip reminders and the shop's own note. NEVER a price.
 */
export function PackingSlip(props: Props & { note: string | null; method: "delivery" | "pickup" | "dine_in" }) {
  const { view, palette, note, method } = props;
  const W = invoiceWords(view.lang);
  const c = invoiceColors(palette);
  // Only name / code / options / quantity reach the slip: no price can be drawn.
  const { lines, pieces } = packingLines(view);
  return (
    <Frame {...props}>
      <Band view={view} palette={palette} title={W.packingSlip} sub={view.date} />
      <div className="flex flex-1 flex-col px-[12mm] pt-[9mm] pb-[8mm]">
        <div className="flex items-start justify-between gap-8">
          <div className="min-w-0">
            <Label color={c.muted}>{W.shipTo}</Label>
            <p className="mt-2 text-[5.5mm] font-semibold" dir="auto">{view.billedTo.name || "—"}</p>
            {view.billedTo.phone && <p className="text-[4.2mm]" style={{ color: c.muted }} dir="ltr">{phoneText(view.billedTo.phone)}</p>}
            {view.billedTo.address ? (
              view.billedTo.address.map((l, i) => <p key={i} className="text-[4mm]" style={{ color: c.muted }} dir="auto">{l}</p>)
            ) : (
              <p className="text-[4mm]" style={{ color: c.muted }}>{W.pickup}</p>
            )}
          </div>
          <div className="shrink-0 text-end">
            <p className="text-[6mm] font-bold uppercase tracking-[0.08em] rtl:tracking-normal" style={{ color: c.accentInk }}>{method === "pickup" ? W.methodPickup : W.methodDelivery}</p>
            <p className="mt-1 text-[4.2mm] font-semibold">{plural(pieces, W.pieces)}</p>
          </div>
        </div>
        {(view.gift || note) && (
          <div className="mt-[6mm] flex flex-col gap-[3mm]">
            {view.gift?.wrap && <p className="rounded-[2mm] px-[4mm] py-[2.5mm] text-[4.2mm] font-semibold" style={{ background: c.tint }}>🎁 {W.giftWrapIt}</p>}
            {view.gift?.message && <p className="rounded-[2mm] px-[4mm] py-[2.5mm] text-[4.2mm] font-semibold" style={{ background: c.tint }}>✉ {W.giftSlipIn}</p>}
            {note && (
              <div className="rounded-[2mm] px-[4mm] py-[2.5mm]" style={{ border: `1px solid ${c.rule}` }}>
                <Label color={c.muted}>{W.shopNote}</Label>
                <p className="mt-1 whitespace-pre-line text-[4.2mm]">{note}</p>
              </div>
            )}
          </div>
        )}
        <table className="mt-[7mm] w-full border-collapse text-[4.2mm]">
          <thead>
            <tr style={{ borderBlockEnd: `2px solid ${c.rule}` }}>
              <th className="w-[12mm] pb-[2.5mm] text-start"><Label color={c.muted}>{W.check}</Label></th>
              <th className="pb-[2.5mm] text-start"><Label color={c.muted}>{W.item}</Label></th>
              {view.optionHeader && <th className="w-[40mm] pb-[2.5mm] text-start"><Label color={c.muted}>{view.optionHeader}</Label></th>}
              <th className="w-[14mm] pb-[2.5mm] text-end"><Label color={c.muted}>{W.qty}</Label></th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={i} style={{ borderBlockEnd: "1px solid #E7E2E0" }}>
                <td className="py-[3.2mm] align-top"><span aria-hidden className="inline-block size-[5mm] rounded-[1mm]" style={{ border: `1.5px solid ${c.ink}` }} /></td>
                <td className="py-[3.2mm] pe-3 align-top">
                  <p className="font-semibold" dir="auto">{l.name}</p>
                  {l.code && <p className="text-[3.4mm]" style={{ color: c.muted }}>{fill(W.code, { code: l.code })}</p>}
                  {!view.optionHeader && l.options && <p className="text-[3.6mm]" style={{ color: c.muted }}>{l.options}</p>}
                </td>
                {view.optionHeader && <td className="py-[3.2mm] pe-2 align-top">{l.options}</td>}
                <td className="py-[3.2mm] text-end align-top text-[5mm] font-bold">{l.qty}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="mt-auto flex items-end justify-between gap-6 pt-[10mm]">
          <p className="text-[4mm]" style={{ color: c.muted }}>{W.packedBy}: ____________________</p>
          <p className="text-[3.2mm] uppercase tracking-[0.15em] rtl:tracking-normal" style={{ color: c.muted }}>{fill(W.powered, { brand: brand.name })}</p>
        </div>
      </div>
    </Frame>
  );
}
