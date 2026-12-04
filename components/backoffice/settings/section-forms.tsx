"use client";

import { useId, useRef, useState } from "react";
import { fill, t } from "@/lib/i18n";
import { withText, type Localized } from "@/lib/i18n/owner-text";
import type { DesignData } from "@/lib/backoffice/design";
import type { CatalogLabel } from "@/lib/settings/types";
import { ACCEPT_ATTR, ImageError, prepareImage } from "@/lib/settings/image";
import { createClient } from "@/lib/supabase/client";
import { mediaUrl, SHOP_ASSETS_BUCKET, SHOP_MEDIA_BUCKET, shopAssetUrl } from "@/lib/storefront/photos";
import { HERO_VIDEO_MAX_BYTES } from "@/lib/storefront/safety";
import { LIMITS, PER_LOAD, TRUST_BADGES, type PerLoad, type AnySection, type LinkTarget, type SectionContent, type TrustBadge } from "@/lib/storefront/section-types";
import { randomId } from "@/lib/random-id";
import { Choice, dangerButton, Field, inputClass, Note, secondaryButton, TextField, Toggle, useReadOnly } from "./kit";

const sp = t.backoffice.shopPage;
const fl = sp.fields;

/** Everything a section form may need from the shop. */
export type FormContext = {
  shopId: string;
  labels: CatalogLabel[];
  design: DesignData;
  heroText: string | null; // the old Shop profile "Welcome text" (fills an empty Welcome section)
};

// ======================================================= small inputs
/** An owner text stored as { en, ar, fr } — English edited for now. */
function LText({ label, value, max, onChange, multiline }: { label: string; value: Localized | null; max: number; onChange: (v: Localized | null) => void; multiline?: boolean }) {
  return (
    <TextField
      label={label}
      value={value?.en ?? ""}
      max={max}
      multiline={multiline}
      rows={2}
      onChange={(x) => onChange(withText(value, "en", x))}
    />
  );
}

function Select({ label, value, onChange, options, placeholder }: { label: string; value: string; onChange: (v: string) => void; options: { value: string; label: string }[]; placeholder?: string }) {
  const id = useId();
  return (
    <Field label={label} htmlFor={id}>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className={inputClass}>
        {placeholder !== undefined && <option value="">{placeholder}</option>}
        {options.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>
    </Field>
  );
}

const labelNames = (ctx: FormContext, kind: "collection" | "category") => ctx.labels.filter((l) => l.kind === kind).map((l) => ({ value: l.name, label: l.name }));
const productOptions = (ctx: FormContext) => ctx.design.products.map((p) => ({ value: p.id, label: p.name }));

/** Where a tile / circle / button leads. */
function TargetPicker({ label, value, onChange, ctx }: { label: string; value: LinkTarget; onChange: (v: LinkTarget) => void; ctx: FormContext }) {
  const tg = sp.targets;
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Select
        label={label}
        value={value.to}
        onChange={(to) => onChange({ to: to as LinkTarget["to"] })}
        options={(["none", "collection", "category", "product", "link"] as const).map((x) => ({ value: x, label: tg[x] }))}
      />
      {value.to === "collection" && (
        <Select label={fl.collection} value={value.collection ?? ""} onChange={(x) => onChange({ to: "collection", collection: x })} options={labelNames(ctx, "collection")} placeholder={sp.chooseCollection} />
      )}
      {value.to === "category" && (
        <Select label={tg.category} value={value.category ?? ""} onChange={(x) => onChange({ to: "category", category: x })} options={labelNames(ctx, "category")} placeholder={sp.chooseCategory} />
      )}
      {value.to === "product" && (
        <Select label={fl.product} value={value.product_id ?? ""} onChange={(x) => onChange({ to: "product", product_id: x })} options={productOptions(ctx)} placeholder={sp.pickProduct} />
      )}
      {value.to === "link" && (
        <TextField label={tg.link} hint={sp.linkHint} value={value.link ?? ""} placeholder="/…  or  https://…" type="url" inputMode="url" onChange={(x) => onChange({ to: "link", link: x.trim() })} />
      )}
    </div>
  );
}

/** A section photo: made smaller in the browser, uploaded to the shop's
 *  own folder ("shop-assets/<shop>/section-…"), saved with the page. */
function PhotoField({ value, onChange, ctx }: { value: string | null; onChange: (v: string | null) => void; ctx: FormContext }) {
  const readOnly = useReadOnly();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [small, setSmall] = useState<number | null>(null); // width of a just-chosen small photo
  const url = shopAssetUrl(value);

  async function onFile(file: File | undefined) {
    if (!file) return;
    setError(null);
    setBusy(true);
    try {
      const img = await prepareImage(file, "section"); // up to 1600 px
      setSmall(img.sourceWidth < 1000 ? img.sourceWidth : null);
      const path = `${ctx.shopId}/section-${randomId()}.${img.ext}`;
      const { error: up } = await createClient().storage.from(SHOP_ASSETS_BUCKET).upload(path, img.blob, { contentType: img.type, cacheControl: "31536000", upsert: false });
      if (up) throw new Error(up.message);
      onChange(path);
    } catch (e) {
      setError(e instanceof ImageError ? e.message : t.backoffice.settings.image.uploadFailed);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <span className="text-sm font-semibold">{sp.photo}</span>
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex h-20 w-16 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-bo-border bg-bo-page">
          {url ? (
            // eslint-disable-next-line @next/next/no-img-element -- the shop's own uploaded photo
            <img src={url} alt="" className="h-full w-full object-cover" />
          ) : (
            <span className="text-xs text-bo-muted">—</span>
          )}
        </div>
        {!readOnly && (
          <div className="flex flex-wrap gap-2">
            <input ref={input} type="file" accept={ACCEPT_ATTR} className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => onFile(e.target.files?.[0])} />
            <button type="button" className={secondaryButton} disabled={busy} onClick={() => input.current?.click()}>
              {busy ? sp.uploading : url ? sp.changePhoto : sp.choosePhoto}
            </button>
            {url && (
              <button type="button" className={dangerButton} onClick={() => onChange(null)}>{sp.removePhoto}</button>
            )}
          </div>
        )}
      </div>
      {small !== null && url && <Note tone="warning">{fill(sp.photoSmall, { width: small })}</Note>}
      {error ? <p role="alert" className="text-sm font-medium text-status-refused-fg">{error}</p> : <p className="text-sm text-bo-muted">{sp.photoHint}</p>}
    </div>
  );
}

const HERO_TYPES = ["video/mp4", "video/webm"];
function heroVideoType(file: File): string | null {
  if (HERO_TYPES.includes(file.type)) return file.type;
  if (file.type && file.type !== "application/octet-stream") return null;
  const ext = file.name.toLowerCase().split(".").pop();
  return ext === "mp4" || ext === "m4v" ? "video/mp4" : ext === "webm" ? "video/webm" : null;
}

/** Hero video (owners): "shop-media/<shop>/hero/…", max 8 MB, MP4/WebM. */
function VideoField({ value, onChange, ctx }: { value: string | null; onChange: (v: string | null) => void; ctx: FormContext }) {
  const readOnly = useReadOnly();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onFile(file: File | undefined) {
    if (!file) return;
    setError(null);
    const type = heroVideoType(file);
    if (!type) return setError(sp.videoType);
    if (file.size > HERO_VIDEO_MAX_BYTES) return setError(sp.videoTooBig);
    setBusy(true);
    try {
      const path = `${ctx.shopId}/hero/${randomId()}.${type === "video/webm" ? "webm" : "mp4"}`;
      // Re-label with the real type (some phones give none).
      const body = file.type === type ? file : file.slice(0, file.size, type);
      const { error: up } = await createClient().storage.from(SHOP_MEDIA_BUCKET).upload(path, body, { contentType: type, cacheControl: "31536000", upsert: false });
      if (up) throw new Error(up.message);
      onChange(path);
    } catch {
      setError(t.backoffice.settings.image.uploadFailed);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <span className="text-sm font-semibold">{sp.video}</span>
      {value && (
        <video src={mediaUrl(value)} muted loop playsInline controls preload="metadata" className="max-h-48 w-fit max-w-full rounded-lg border border-bo-border" />
      )}
      {!readOnly && (
        <div className="flex flex-wrap gap-2">
          <input ref={input} type="file" accept="video/mp4,video/webm" className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => onFile(e.target.files?.[0])} />
          <button type="button" className={secondaryButton} disabled={busy} onClick={() => input.current?.click()}>
            {busy ? sp.uploading : sp.chooseVideo}
          </button>
          {value && <button type="button" className={dangerButton} onClick={() => onChange(null)}>{sp.removeVideo}</button>}
        </div>
      )}
      {error ? <p role="alert" className="text-sm font-medium text-status-refused-fg">{error}</p> : <p className="text-sm text-bo-muted">{sp.videoHint}</p>}
    </div>
  );
}

/** A list of small cards (tiles, circles, chips…) with add / remove / order. */
function ListEditor<T>({
  items,
  max,
  onChange,
  make,
  render,
}: {
  items: T[];
  max: number;
  onChange: (v: T[]) => void;
  make: () => T;
  render: (item: T, set: (v: T) => void, index: number) => React.ReactNode;
}) {
  const readOnly = useReadOnly();
  const move = (i: number, to: number) => {
    if (to < 0 || to >= items.length) return;
    const next = [...items];
    const [x] = next.splice(i, 1);
    next.splice(to, 0, x);
    onChange(next);
  };
  return (
    <div className="flex flex-col gap-3">
      {items.length === 0 && <p className="text-sm text-bo-muted">{sp.empty}</p>}
      {items.map((item, i) => (
        <div key={i} className="flex flex-col gap-3 rounded-xl border border-bo-border bg-bo-page/50 p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-semibold text-bo-muted">{fill(sp.itemN, { n: i + 1 })}</span>
            {!readOnly && (
              <span className="flex gap-1">
                <button type="button" className={`${secondaryButton} min-w-11 px-2`} aria-label={sp.moveUp} disabled={i === 0} onClick={() => move(i, i - 1)}>↑</button>
                <button type="button" className={`${secondaryButton} min-w-11 px-2`} aria-label={sp.moveDown} disabled={i === items.length - 1} onClick={() => move(i, i + 1)}>↓</button>
                <button type="button" className={dangerButton} onClick={() => onChange(items.filter((_, j) => j !== i))}>{sp.removeItem}</button>
              </span>
            )}
          </div>
          {render(item, (v) => onChange(items.map((x, j) => (j === i ? v : x))), i)}
        </div>
      ))}
      {!readOnly && items.length < max && (
        <button type="button" className={`${secondaryButton} w-fit`} onClick={() => onChange([...items, make()])}>
          {sp.addItem} <span className="ms-1 text-bo-muted">({items.length}/{max})</span>
        </button>
      )}
    </div>
  );
}

// ======================================================= per-type forms
type Props<K extends AnySection["type"]> = { content: SectionContent[K]; set: (c: SectionContent[K]) => void; ctx: FormContext };

const NONE: LinkTarget = { to: "none" };

function AnnouncementForm({ content: c, set }: Props<"announcement">) {
  return (
    <>
      <ListEditor items={c.texts} max={LIMITS.announcements} onChange={(texts) => set({ ...c, texts })} make={() => null}
        render={(x, s) => <LText label={fl.announcement} value={x} max={LIMITS.announcement} onChange={s} />} />
      <Choice label={fl.speed} value={c.speed} options={(["slow", "normal", "fast"] as const).map((x) => ({ value: x, label: sp.speeds[x] }))} onChange={(speed) => set({ ...c, speed })} />
    </>
  );
}

function HighlightsForm({ content: c, set, ctx }: Props<"highlights">) {
  return (
    <>
    <div className="flex flex-col gap-3 rounded-xl border border-bo-border p-3">
      <p className="text-sm text-bo-muted">{sp.autoHint}</p>
      <Toggle label={sp.autoNew} checked={c.auto_new} onChange={(v) => set({ ...c, auto_new: v })} />
      {c.auto_new && (
        <div className="border-s-4 border-bo-border ps-3">
          <span className="text-sm font-semibold">{sp.autoCover}</span>
          <PhotoField value={c.new_photo} onChange={(new_photo) => set({ ...c, new_photo })} ctx={ctx} />
        </div>
      )}
      <Toggle label={sp.autoSale} checked={c.auto_sale} onChange={(v) => set({ ...c, auto_sale: v })} />
      {c.auto_sale && (
        <div className="border-s-4 border-bo-border ps-3">
          <span className="text-sm font-semibold">{sp.autoCover}</span>
          <PhotoField value={c.sale_photo} onChange={(sale_photo) => set({ ...c, sale_photo })} ctx={ctx} />
        </div>
      )}
    </div>
    <ListEditor items={c.items} max={LIMITS.highlights} onChange={(items) => set({ ...c, items })} make={() => ({ title: null, photo: null, target: NONE })}
      render={(x, s) => (
        <>
          <LText label={fl.circleTitle} value={x.title} max={LIMITS.highlightTitle} onChange={(title) => s({ ...x, title })} />
          <PhotoField value={x.photo} onChange={(photo) => s({ ...x, photo })} ctx={ctx} />
          <TargetPicker label={fl.opens} value={x.target} onChange={(target) => s({ ...x, target })} ctx={ctx} />
        </>
      )} />
    </>
  );
}

function HeroForm({ content: c, set, ctx }: Props<"hero">) {
  return (
    <>
      <PhotoField value={c.photo} onChange={(photo) => set({ ...c, photo })} ctx={ctx} />
      <VideoField value={c.video} onChange={(video) => set({ ...c, video })} ctx={ctx} />
      <LText label={fl.label} value={c.label} max={LIMITS.heroLabel} onChange={(label) => set({ ...c, label })} />
      <LText label={fl.headline} value={c.headline} max={LIMITS.heroHeadline} onChange={(headline) => set({ ...c, headline })} multiline />
      <LText label={fl.button} value={c.button} max={LIMITS.button} onChange={(button) => set({ ...c, button })} />
      <TargetPicker label={fl.buttonOpens} value={c.target} onChange={(target) => set({ ...c, target })} ctx={ctx} />
    </>
  );
}

function TilesForm({ content: c, set, ctx }: Props<"category_tiles">) {
  return (
    <>
      <LText label={fl.title} value={c.title} max={LIMITS.title} onChange={(title) => set({ ...c, title })} />
      <ListEditor items={c.tiles} max={LIMITS.tiles} onChange={(tiles) => set({ ...c, tiles })} make={() => ({ label: null, photo: null, target: { to: "collection", collection: "" } as LinkTarget })}
        render={(x, s) => (
          <>
            <LText label={fl.tileLabel} value={x.label} max={LIMITS.tileLabel} onChange={(label) => s({ ...x, label })} />
            <PhotoField value={x.photo} onChange={(photo) => s({ ...x, photo })} ctx={ctx} />
            <TargetPicker label={fl.opens} value={x.target} onChange={(target) => s({ ...x, target })} ctx={ctx} />
          </>
        )} />
    </>
  );
}

function ProductRowForm({ content: c, set, ctx }: Props<"product_row">) {
  const names = new Map(ctx.design.products.map((p) => [p.id, p.name]));
  const left = productOptions(ctx).filter((o) => !c.product_ids.includes(o.value));
  return (
    <>
      <LText label={fl.title} value={c.title} max={LIMITS.title} onChange={(title) => set({ ...c, title })} />
      <Choice label={fl.source} value={c.source} options={(["new", "bestsellers", "collection", "picked"] as const).map((x) => ({ value: x, label: sp.sources[x] }))} onChange={(source) => set({ ...c, source })} />
      {c.source === "collection" && (
        <Select label={fl.collection} value={c.collection ?? ""} onChange={(x) => set({ ...c, collection: x || null })} options={labelNames(ctx, "collection")} placeholder={sp.chooseCollection} />
      )}
      {c.source === "picked" ? (
        <div className="flex flex-col gap-2">
          <span className="text-sm font-semibold">{fill(sp.pickProducts, { count: c.product_ids.length, max: LIMITS.rowProducts })}</span>
          {ctx.design.products.length === 0 && <Note>{sp.noProducts}</Note>}
          <ul className="flex flex-col gap-1.5">
            {c.product_ids.map((id, i) => (
              <li key={id} className="flex min-h-11 items-center justify-between gap-2 rounded-lg border border-bo-border bg-white px-3">
                <span className="truncate text-sm">{names.get(id) ?? "—"}</span>
                <span className="flex gap-1">
                  <button type="button" className={`${secondaryButton} min-w-11 px-2`} aria-label={sp.moveUp} disabled={i === 0}
                    onClick={() => { const n = [...c.product_ids]; [n[i - 1], n[i]] = [n[i], n[i - 1]]; set({ ...c, product_ids: n }); }}>↑</button>
                  <button type="button" className={dangerButton} onClick={() => set({ ...c, product_ids: c.product_ids.filter((x) => x !== id) })}>{sp.removeItem}</button>
                </span>
              </li>
            ))}
          </ul>
          {c.product_ids.length < LIMITS.rowProducts && left.length > 0 && (
            <Select label={sp.pickProduct} value="" onChange={(x) => x && set({ ...c, product_ids: [...c.product_ids, x] })} options={left} placeholder={sp.pickProduct} />
          )}
        </div>
      ) : (
        <TextField label={fl.count} value={String(c.count)} type="number" inputMode="numeric" onChange={(x) => set({ ...c, count: Number(x) || 0 })} hint={fill(sp.errors.count, { min: 2, max: LIMITS.rowProducts })} />
      )}
      <Choice label={fl.layout} value={c.layout} options={(["scroll", "grid"] as const).map((x) => ({ value: x, label: sp.layouts[x] }))} onChange={(layout) => set({ ...c, layout })} />
      {c.layout === "scroll" && <Toggle label={sp.autoplay} hint={sp.autoplayHint} checked={c.autoplay} onChange={(autoplay) => set({ ...c, autoplay })} />}
    </>
  );
}

function LookbookForm({ content: c, set, ctx }: Props<"lookbook">) {
  return (
    <>
      <LText label={fl.title} value={c.title} max={LIMITS.title} onChange={(title) => set({ ...c, title })} />
      <ListEditor items={c.items} max={LIMITS.lookbook} onChange={(items) => set({ ...c, items })} make={() => ({ title: null, photo: null, target: NONE })}
        render={(x, s) => (
          <>
            <PhotoField value={x.photo} onChange={(photo) => s({ ...x, photo })} ctx={ctx} />
            <LText label={fl.photoTitle} value={x.title} max={LIMITS.lookbookTitle} onChange={(title) => s({ ...x, title })} />
            <TargetPicker label={fl.opens} value={x.target} onChange={(target) => s({ ...x, target })} ctx={ctx} />
          </>
        )} />
    </>
  );
}

function PromoForm({ content: c, set, ctx }: Props<"promo_banner">) {
  return (
    <>
      <LText label={fl.promoText} value={c.text} max={LIMITS.promo} onChange={(text) => set({ ...c, text })} multiline />
      <PhotoField value={c.photo} onChange={(photo) => set({ ...c, photo })} ctx={ctx} />
      <LText label={fl.button} value={c.button} max={LIMITS.button} onChange={(button) => set({ ...c, button })} />
      <TargetPicker label={fl.buttonOpens} value={c.target} onChange={(target) => set({ ...c, target })} ctx={ctx} />
    </>
  );
}

function OccasionsForm({ content: c, set, ctx }: Props<"occasions">) {
  return (
    <>
      <LText label={fl.title} value={c.title} max={LIMITS.title} onChange={(title) => set({ ...c, title })} />
      <ListEditor items={c.chips} max={LIMITS.chips} onChange={(chips) => set({ ...c, chips })} make={() => ({ label: null, target: { to: "collection", collection: "" } as LinkTarget })}
        render={(x, s) => (
          <>
            <LText label={fl.chip} value={x.label} max={LIMITS.chip} onChange={(label) => s({ ...x, label })} />
            <TargetPicker label={fl.opens} value={x.target} onChange={(target) => s({ ...x, target })} ctx={ctx} />
          </>
        )} />
    </>
  );
}

function ShadeFinderForm({ content: c, set, ctx }: Props<"shade_finder">) {
  const opts = ctx.design.swatchOptions;
  return (
    <>
      <LText label={fl.title} value={c.title} max={LIMITS.title} onChange={(title) => set({ ...c, title })} />
      {opts.length === 0 ? (
        <Note tone="warning">{sp.noSwatches}</Note>
      ) : (
        <Select label={fl.optionType} value={c.option_name ?? ""} onChange={(x) => set({ ...c, option_name: x || null })} options={opts.map((o) => ({ value: o, label: o }))} placeholder="—" />
      )}
    </>
  );
}

function FlashDealForm({ content: c, set, ctx }: Props<"flash_deal">) {
  const p = ctx.design.products.find((x) => x.id === c.product_id);
  const ends = p?.saleEndsAt ? new Date(p.saleEndsAt) : null;
  const [now] = useState(() => Date.now()); // the time the form opened
  const live = p && p.salePrice !== null && ends && ends.getTime() > now;
  return (
    <>
      <LText label={fl.title} value={c.title} max={LIMITS.title} onChange={(title) => set({ ...c, title })} />
      <Select label={fl.product} value={c.product_id ?? ""} onChange={(x) => set({ ...c, product_id: x || null })} options={productOptions(ctx)} placeholder={sp.pickProduct} />
      {p && (live ? (
        <Note>{fill(sp.saleEnds, { date: ends!.toLocaleString(t.locale, { timeZone: "Asia/Beirut", dateStyle: "medium", timeStyle: "short" }) })}</Note>
      ) : (
        <Note tone="warning">{sp.noSaleEnd}</Note>
      ))}
    </>
  );
}

function StepsForm({ content: c, set }: Props<"steps">) {
  return (
    <>
      <LText label={fl.title} value={c.title} max={LIMITS.title} onChange={(title) => set({ ...c, title })} />
      {c.steps.map((x, i) => (
        <LText key={i} label={fill(fl.step, { n: i + 1 })} value={x} max={LIMITS.step} onChange={(v) => set({ ...c, steps: c.steps.map((y, j) => (j === i ? v : y)) })} />
      ))}
    </>
  );
}

function BadgesForm({ content: c, set }: Props<"trust_badges">) {
  const toggle = (b: TrustBadge) => set({ ...c, badges: c.badges.includes(b) ? c.badges.filter((x) => x !== b) : [...c.badges, b] });
  return (
    <>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-semibold">{fl.badges}</legend>
        {TRUST_BADGES.map((b) => (
          <label key={b} className="flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border border-bo-border bg-white px-3 py-2.5">
            <input type="checkbox" checked={c.badges.includes(b)} onChange={() => toggle(b)} className="mt-0.5 h-5 w-5 accent-bo-accent" />
            <span className="flex flex-col">
              <span className="text-sm font-semibold">{sp.badges[b]}</span>
              {b in sp.badgeRules && <span className="text-xs text-bo-muted">{sp.badgeRules[b as keyof typeof sp.badgeRules]}</span>}
            </span>
          </label>
        ))}
      </fieldset>
      <ListEditor items={c.custom} max={LIMITS.customBadges} onChange={(custom) => set({ ...c, custom })} make={() => null}
        render={(x, s) => <LText label={fl.ownBadge} value={x} max={LIMITS.badgeText} onChange={s} />} />
    </>
  );
}

function ReviewForm({ content: c, set, ctx }: Props<"review_highlight">) {
  const reviews = ctx.design.reviews;
  if (reviews.length === 0) return <Note tone="warning">{sp.noReviews}</Note>;
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-sm font-semibold">{sp.pickReview}</legend>
      {reviews.map((r) => (
        <label key={r.id} className={`flex cursor-pointer items-start gap-3 rounded-xl border px-3 py-2.5 ${c.review_id === r.id ? "border-bo-accent bg-bo-accent/5" : "border-bo-border bg-white"}`}>
          <input type="radio" name="review-highlight" checked={c.review_id === r.id} onChange={() => set({ review_id: r.id })} className="mt-0.5 h-5 w-5 accent-bo-accent" />
          <span className="flex min-w-0 flex-col gap-0.5 text-sm">
            <span className="font-semibold">{"★".repeat(r.rating)}<span className="text-bo-muted">{"★".repeat(5 - r.rating)}</span> · {r.name}{r.product ? ` · ${r.product}` : ""}</span>
            {r.text && <span className="line-clamp-3 text-bo-muted">{r.text}</span>}
          </span>
        </label>
      ))}
    </fieldset>
  );
}

function TitleOnlyForm({ content: c, set, note }: Props<"about"> & { note: string }) {
  return (
    <>
      <LText label={fl.title} value={c.title} max={LIMITS.title} onChange={(title) => set({ ...c, title })} />
      <Note>{note}</Note>
    </>
  );
}

function FooterForm({ content: c, set }: Props<"footer_links">) {
  return (
    <ListEditor items={c.links} max={LIMITS.footerLinks} onChange={(links) => set({ ...c, links })} make={() => ({ label: null, link: "" })}
      render={(x, s) => (
        <>
          <LText label={fl.linkLabel} value={x.label} max={LIMITS.footerLabel} onChange={(label) => s({ ...x, label })} />
          <TextField label={fl.footerLink} hint={sp.linkHint} value={x.link} type="url" inputMode="url" placeholder="/…  or  https://…" onChange={(link) => s({ ...x, link: link.trim() })} />
        </>
      )} />
  );
}

function WelcomeForm({ content: c, set, ctx }: Props<"welcome">) {
  // Empty = the old Welcome text from Shop profile, shown pre-filled.
  const shown = c.text ?? (ctx.heroText?.trim() ? { en: ctx.heroText.trim() } : null);
  return (
    <>
      <LText label={fl.welcomeText} value={shown} max={LIMITS.welcome} multiline onChange={(text) => set({ ...c, text: text ?? { en: "" } })} />
      <p className="text-xs text-bo-muted">{fl.welcomeHint}</p>
      <Note>{fl.singleNote}</Note>
    </>
  );
}

function AllItemsForm({ content: c, set }: Props<"all_items">) {
  return (
    <>
      <LText label={fl.allItemsTitle} value={c.title} max={LIMITS.title} onChange={(title) => set({ ...c, title })} />
      <p className="text-xs text-bo-muted">{fl.allItemsTitleHint}</p>
      <Choice
        label={fl.perLoad}
        value={String(c.per_load) as "12" | "24" | "48"}
        options={PER_LOAD.map((n) => ({ value: String(n) as "12" | "24" | "48", label: String(n) }))}
        onChange={(v) => set({ ...c, per_load: Number(v) as PerLoad })}
      />
      <Note>{fl.alwaysOn}</Note>
    </>
  );
}

/** The form for one section (by its type). */
export function SectionForm({ section, onChange, ctx }: { section: AnySection; onChange: (s: AnySection) => void; ctx: FormContext }) {
  const set = (content: unknown) => onChange({ ...section, content } as AnySection);
  switch (section.type) {
    case "announcement": return <AnnouncementForm content={section.content} set={set} ctx={ctx} />;
    case "highlights": return <HighlightsForm content={section.content} set={set} ctx={ctx} />;
    case "hero": return <HeroForm content={section.content} set={set} ctx={ctx} />;
    case "category_tiles": return <TilesForm content={section.content} set={set} ctx={ctx} />;
    case "product_row": return <ProductRowForm content={section.content} set={set} ctx={ctx} />;
    case "lookbook": return <LookbookForm content={section.content} set={set} ctx={ctx} />;
    case "promo_banner": return <PromoForm content={section.content} set={set} ctx={ctx} />;
    case "occasions": return <OccasionsForm content={section.content} set={set} ctx={ctx} />;
    case "shade_finder": return <ShadeFinderForm content={section.content} set={set} ctx={ctx} />;
    case "flash_deal": return <FlashDealForm content={section.content} set={set} ctx={ctx} />;
    case "steps": return <StepsForm content={section.content} set={set} ctx={ctx} />;
    case "trust_badges": return <BadgesForm content={section.content} set={set} ctx={ctx} />;
    case "review_highlight": return <ReviewForm content={section.content} set={set} ctx={ctx} />;
    case "about": return <TitleOnlyForm content={section.content} set={set} ctx={ctx} note={fl.aboutText} />;
    case "contact": return <TitleOnlyForm content={section.content} set={set} ctx={ctx} note={fl.contactText} />;
    case "footer_links": return <FooterForm content={section.content} set={set} ctx={ctx} />;
    case "welcome": return <WelcomeForm content={section.content} set={set} ctx={ctx} />;
    case "all_items": return <AllItemsForm content={section.content} set={set} ctx={ctx} />;
  }
}
