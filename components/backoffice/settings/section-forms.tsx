"use client";

import { useEffect, useId, useRef, useState } from "react";
import { fill, t } from "@/lib/i18n";
import { withText, type Localized } from "@/lib/i18n/owner-text";
import type { DesignData } from "@/lib/backoffice/design";
import type { CatalogLabel } from "@/lib/settings/types";
import { ACCEPT_ATTR, ImageError, prepareImage } from "@/lib/settings/image";
import { createClient } from "@/lib/supabase/client";
import { mediaUrl, SHOP_ASSETS_BUCKET, SHOP_MEDIA_BUCKET, shopAssetUrl } from "@/lib/storefront/photos";
import { HERO_VIDEO_MAX_BYTES } from "@/lib/storefront/safety";
import { LIMITS, NO_FOCUS, PER_LOAD, PHONE_SHAPES, TRUST_BADGES, type Focus, type HeroSlide, type PerLoad, type PhoneShape, type AnySection, type LinkTarget, type SectionContent, type TrustBadge } from "@/lib/storefront/section-types";
import { randomId } from "@/lib/random-id";
import { LinkPicker } from "./link-picker";
import { FocusedPhoto } from "@/components/photo/focused-photo";
import { AdjustPhotoDialog } from "@/components/backoffice/inventory/adjust-photo";
import { phoneRatio, phoneShape, videoNotes } from "@/lib/storefront/hero";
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
      count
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

/** Where a tile / circle / button leads ("Choose a page"). */
function TargetPicker({ label, value, onChange, ctx }: { label: string; value: LinkTarget; onChange: (v: LinkTarget) => void; ctx: FormContext }) {
  return <LinkPicker label={label} value={value} onChange={onChange} labels={ctx.labels} products={productOptions(ctx).map((o) => ({ id: o.value, name: o.label }))} />;
}

/** The shape a photo is shown in on the shop page (the Adjust frame uses it). */
type Frames = { label?: string; className: string; style?: React.CSSProperties }[];
const FRAMES = {
  circle: [{ className: "aspect-square w-56 rounded-full" }],
  tile: [{ className: "aspect-[4/5] w-full max-w-[16rem] rounded-2xl" }],
  look: [{ className: "aspect-[3/4] w-full max-w-[16rem] rounded-2xl" }],
  wide: [{ className: "aspect-[16/10] w-full max-w-sm rounded-xl" }],
} satisfies Record<string, Frames>;

/** A section photo: made smaller in the browser, uploaded to the shop's
 *  own folder ("shop-assets/<shop>/section-…"), saved with the page.
 *  "Adjust" = what part shows in its frame (drag + zoom); the file is never cut. */
/** One change to a photo, sent in ONE update (several separate updates
 *  would each start from the old values and undo each other). */
/** "Small photo" warnings: section photos / banner photos (shown much bigger). */
const SMALL_PHOTO_PX = 1000;
const HERO_SMALL_PHOTO_PX = 1200;

type PhotoPick = { photo: string | null; focus: Focus; w?: number | null; h?: number | null };

function PhotoField({
  value,
  focus,
  onPick,
  frames,
  ctx,
  label,
  minWidth = SMALL_PHOTO_PX,
}: {
  value: string | null;
  focus: Focus;
  onPick: (p: PhotoPick) => void;
  frames: Frames;
  ctx: FormContext;
  label?: string;
  /** Narrower than this = "small photo" warning (banner photos: 1200). */
  minWidth?: number;
}) {
  const readOnly = useReadOnly();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Photo width: the ORIGINAL for a just-chosen photo, the saved file for older ones.
  const [width, setWidth] = useState<{ path: string; px: number } | null>(null);
  const [adjusting, setAdjusting] = useState(false);
  const url = shopAssetUrl(value);
  const known = width && width.path === value ? width.px : null;
  const small = known !== null && known < minWidth ? known : null;

  useEffect(() => {
    if (!value || !url || (width && width.path === value)) return;
    const img = new Image();
    img.onload = () => img.naturalWidth && setWidth({ path: value, px: img.naturalWidth });
    img.src = url;
    return () => {
      img.onload = null;
    };
  }, [value, url, width]);

  async function onFile(file: File | undefined) {
    if (!file) return;
    setError(null);
    setBusy(true);
    try {
      const img = await prepareImage(file, "section"); // up to 1600 px
      const path = `${ctx.shopId}/section-${randomId()}.${img.ext}`;
      const { error: up } = await createClient().storage.from(SHOP_ASSETS_BUCKET).upload(path, img.blob, { contentType: img.type, cacheControl: "31536000", upsert: false });
      if (up) throw new Error(up.message);
      // A new photo starts centred (with its size, for the hero's "Whole photo")…
      setWidth({ path, px: img.sourceWidth });
      onPick({ photo: path, focus: NO_FOCUS, w: img.width, h: img.height });
      setAdjusting(true); // …and opens Adjust right away
    } catch (e) {
      setError(e instanceof ImageError ? e.message : t.backoffice.settings.image.uploadFailed);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <span className="text-sm font-semibold">{label ?? sp.photo}</span>
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex h-20 w-16 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-bo-border bg-bo-page">
          {url ? <FocusedPhoto src={url} alt="" focus={focus} className="h-full w-full" /> : <span className="text-xs text-bo-muted">—</span>}
        </div>
        {!readOnly && (
          <div className="flex flex-wrap gap-2">
            <input ref={input} type="file" accept={ACCEPT_ATTR} className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => onFile(e.target.files?.[0])} />
            <button type="button" className={secondaryButton} disabled={busy} onClick={() => input.current?.click()}>
              {busy ? sp.uploading : url ? sp.changePhoto : sp.choosePhoto}
            </button>
            {url && (
              <button type="button" className={secondaryButton} onClick={() => setAdjusting(true)}>{sp.adjust}</button>
            )}
            {url && (
              <button type="button" className={dangerButton} onClick={() => onPick({ photo: null, focus: NO_FOCUS, w: null, h: null })}>{sp.removePhoto}</button>
            )}
          </div>
        )}
      </div>
      {small !== null && url && <Note tone="warning">{fill(sp.photoSmall, { width: small, min: minWidth })}</Note>}
      {error ? <p role="alert" className="text-sm font-medium text-status-refused-fg">{error}</p> : <p className="text-sm text-bo-muted">{sp.photoHint}</p>}
      {adjusting && url && (
        <AdjustPhotoDialog
          src={url}
          initial={focus}
          frames={frames}
          title={sp.adjustTitle}
          hint={sp.adjustHint}
          saving={false}
          onCancel={() => setAdjusting(false)}
          onSave={(f) => {
            onPick({ photo: value, focus: f }); // saved with the page (Save button)
            setAdjusting(false);
          }}
        />
      )}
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
function VideoField({ value, onChange, ctx, phone }: { value: string | null; onChange: (v: string | null) => void; ctx: FormContext; phone: number }) {
  const readOnly = useReadOnly();
  // The video's own size (read from the preview) → "it will show in the middle" notes.
  const [size, setSize] = useState<{ src: string; w: number; h: number } | null>(null);
  const notes = size && size.src === value ? videoNotes(size.w, size.h, phone) : [];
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
        <video src={mediaUrl(value)} muted loop playsInline controls preload="metadata" onLoadedMetadata={(e) => setSize({ src: value, w: e.currentTarget.videoWidth, h: e.currentTarget.videoHeight })} className="max-h-48 w-fit max-w-full rounded-lg border border-bo-border" />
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
      {notes.map((n) => (
        <Note key={n}>{sp.videoShape[n]}</Note>
      ))}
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
          <PhotoField value={c.new_photo} focus={c.new_photo_focus} onPick={(x) => set({ ...c, new_photo: x.photo, new_photo_focus: x.focus })} frames={FRAMES.circle} ctx={ctx} />
        </div>
      )}
      <Toggle label={sp.autoSale} checked={c.auto_sale} onChange={(v) => set({ ...c, auto_sale: v })} />
      {c.auto_sale && (
        <div className="border-s-4 border-bo-border ps-3">
          <span className="text-sm font-semibold">{sp.autoCover}</span>
          <PhotoField value={c.sale_photo} focus={c.sale_photo_focus} onPick={(x) => set({ ...c, sale_photo: x.photo, sale_photo_focus: x.focus })} frames={FRAMES.circle} ctx={ctx} />
        </div>
      )}
    </div>
    <ListEditor items={c.items} max={LIMITS.highlights} onChange={(items) => set({ ...c, items })} make={() => ({ title: null, photo: null, photo_focus: NO_FOCUS, target: NONE })}
      render={(x, s) => (
        <>
          <LText label={fl.circleTitle} value={x.title} max={LIMITS.highlightTitle} onChange={(title) => s({ ...x, title })} />
          <PhotoField value={x.photo} focus={x.photo_focus} onPick={(p) => s({ ...x, photo: p.photo, photo_focus: p.focus })} frames={FRAMES.circle} ctx={ctx} />
          <TargetPicker label={fl.opens} value={x.target} onChange={(target) => s({ ...x, target })} ctx={ctx} />
        </>
      )} />
    </>
  );
}

/** Photos uploaded before sizes were saved: measure them in the browser. */
async function withSizes(slides: HeroSlide[]): Promise<HeroSlide[]> {
  return Promise.all(
    slides.map(async (s) => {
      const url = shopAssetUrl(s.photo);
      if (!url || (s.w && s.h)) return s;
      const size = await new Promise<{ w: number; h: number } | null>((done) => {
        const img = new Image();
        img.onload = () => done(img.naturalWidth && img.naturalHeight ? { w: img.naturalWidth, h: img.naturalHeight } : null);
        img.onerror = () => done(null);
        img.src = url;
      });
      return size ? { ...s, ...size } : s;
    }),
  );
}

/** The hero's Adjust frames: the chosen phone shape + the computer's wide frame. */
function heroFrames(shape: PhoneShape, slide: HeroSlide | null): Frames {
  const phone = phoneShape(shape, slide);
  return [
    { label: sp.heroPhone, className: `w-full max-w-[15rem] rounded-2xl ${phone.className}`, style: phone.ratio ? ({ "--hero-ratio": phone.ratio } as React.CSSProperties) : undefined },
    { label: sp.heroComputer, className: "aspect-[16/7] w-full max-w-sm rounded-xl" },
  ];
}

function HeroForm({ content: c, set, ctx }: Props<"hero">) {
  const first = c.slides.find((x) => !!x.photo) ?? null;
  const preview = heroFrames(c.phone_shape, first);
  const firstUrl = shopAssetUrl(first?.photo ?? null);
  const photoCount = c.slides.filter((x) => !!x.photo).length;
  return (
    <>
      <p className="text-sm text-bo-muted">{sp.heroSlidesHint}</p>
      <ListEditor
        items={c.slides}
        max={LIMITS.heroSlides}
        onChange={(slides) => set({ ...c, slides })}
        make={() => ({ photo: null, photo_focus: NO_FOCUS, w: null, h: null })}
        render={(x, s, i) => (
          <PhotoField
            label={fill(sp.heroSlide, { n: i + 1 })}
            value={x.photo}
            focus={x.photo_focus}
            onPick={(p) => s({ ...x, photo: p.photo, photo_focus: p.focus, w: p.w === undefined ? x.w : p.w, h: p.h === undefined ? x.h : p.h })}
            frames={heroFrames(c.phone_shape, x)}
            minWidth={HERO_SMALL_PHOTO_PX}
            ctx={ctx}
          />
        )}
      />
      <VideoField value={c.video} onChange={(video) => set({ ...c, video })} ctx={ctx} phone={phoneRatio(c.phone_shape, first)} />
      {c.video && (
        // Where the video plays among the photos (it's its own slide).
        <Select
          label={sp.videoSlide}
          value={String(Math.min(c.video_slide, photoCount + 1))}
          onChange={(v) => set({ ...c, video_slide: Number(v) })}
          options={Array.from({ length: photoCount + 1 }, (_, i) => ({
            value: String(i + 1),
            label: i === 0 ? fill(sp.videoSlideFirst, { n: 1 }) : i === photoCount ? fill(sp.videoSlideLast, { n: i + 1 }) : fill(sp.videoSlideN, { n: i + 1 }),
          }))}
        />
      )}
      <Choice
        label={sp.phoneShape}
        value={c.phone_shape}
        options={PHONE_SHAPES.map((x) => ({ value: x, label: sp.phoneShapes[x] }))}
        onChange={async (phone_shape) => {
          set({ ...c, phone_shape });
          // "Whole photo" needs each photo's size: older photos are measured now (saved with the page).
          if (phone_shape === "whole") set({ ...c, phone_shape, slides: await withSizes(c.slides) });
        }}
      />
      {/* Both sizes at once: the same focus point on phone and computer. */}
      {firstUrl && first && (
        <div className="flex flex-wrap items-end gap-4 rounded-xl border border-bo-border bg-bo-page/50 p-3">
          {preview.map((f, i) => (
            <div key={i} className="flex min-w-0 flex-1 basis-40 flex-col items-center gap-1">
              <span className="text-xs font-semibold text-bo-muted">{f.label}</span>
              <FocusedPhoto src={firstUrl} alt="" focus={first.photo_focus} style={f.style} className={`${f.className} border border-bo-border`} />
            </div>
          ))}
        </div>
      )}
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
      <ListEditor items={c.tiles} max={LIMITS.tiles} onChange={(tiles) => set({ ...c, tiles })} make={() => ({ label: null, photo: null, photo_focus: NO_FOCUS, target: { to: "collection", collection: "" } as LinkTarget })}
        render={(x, s) => (
          <>
            <LText label={fl.tileLabel} value={x.label} max={LIMITS.tileLabel} onChange={(label) => s({ ...x, label })} />
            <PhotoField value={x.photo} focus={x.photo_focus} onPick={(p) => s({ ...x, photo: p.photo, photo_focus: p.focus })} frames={FRAMES.tile} ctx={ctx} />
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
      <ListEditor items={c.items} max={LIMITS.lookbook} onChange={(items) => set({ ...c, items })} make={() => ({ title: null, photo: null, photo_focus: NO_FOCUS, target: NONE })}
        render={(x, s) => (
          <>
            <PhotoField value={x.photo} focus={x.photo_focus} onPick={(p) => s({ ...x, photo: p.photo, photo_focus: p.focus })} frames={FRAMES.look} ctx={ctx} />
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
      <PhotoField value={c.photo} focus={c.photo_focus} onPick={(p) => set({ ...c, photo: p.photo, photo_focus: p.focus })} frames={FRAMES.wide} ctx={ctx} />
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
  // Reviews hidden since they were picked are left out (the shop never shows them anyway).
  const picked = c.review_ids.filter((id) => reviews.some((r) => r.id === id));
  const toggle = (id: string) =>
    set({ ...c, review_ids: picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id].slice(0, LIMITS.reviews) });
  return (
    <>
    <LText label={sp.reviewsTitle} value={c.title} max={LIMITS.title} onChange={(title) => set({ ...c, title })} />
    <fieldset className="flex flex-col gap-3">
      <legend className="mb-1 text-sm font-semibold">{sp.pickReview}</legend>
      <div className="flex flex-col gap-2">
        {([true, false] as const).map((all) => (
          <label key={String(all)} className={`flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border px-3 py-2.5 ${c.all === all ? "border-bo-accent bg-bo-accent/5" : "border-bo-border bg-white"}`}>
            <input type="radio" name="review-mode" checked={c.all === all} onChange={() => set({ ...c, all })} className="mt-0.5 h-5 w-5 accent-bo-accent" />
            <span className="flex flex-col gap-0.5 text-sm">
              <span className="font-semibold">{all ? sp.reviewsAll : sp.reviewsPick}</span>
              {all && <span className="text-bo-muted">{sp.reviewsAllHint}</span>}
            </span>
          </label>
        ))}
      </div>
      {!c.all && (
        <>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-semibold">{fill(sp.reviewsPicked, { count: picked.length })}</span>
            <button type="button" onClick={() => set({ ...c, review_ids: reviews.map((r) => r.id).slice(0, LIMITS.reviews) })} className="min-h-11 rounded-xl px-2 font-semibold text-bo-accent underline underline-offset-4">
              {sp.reviewsSelectAll}
            </button>
            <button type="button" onClick={() => set({ ...c, review_ids: [] })} disabled={picked.length === 0} className="min-h-11 rounded-xl px-2 font-semibold text-bo-accent underline underline-offset-4 disabled:opacity-40">
              {sp.reviewsClear}
            </button>
          </div>
          {reviews.length > LIMITS.reviews && <Note>{fill(sp.reviewsMax, { max: LIMITS.reviews })}</Note>}
          {reviews.map((r) => {
            const on = picked.includes(r.id);
            return (
              <label key={r.id} className={`flex cursor-pointer items-start gap-3 rounded-xl border px-3 py-2.5 ${on ? "border-bo-accent bg-bo-accent/5" : "border-bo-border bg-white"}`}>
                <input type="checkbox" checked={on} onChange={() => toggle(r.id)} disabled={!on && picked.length >= LIMITS.reviews} className="mt-0.5 h-5 w-5 accent-bo-accent" />
                <span className="flex min-w-0 flex-col gap-0.5 text-sm">
                  <span className="font-semibold">{"★".repeat(r.rating)}<span className="text-bo-muted">{"★".repeat(5 - r.rating)}</span> · {r.name}{r.product ? ` · ${r.product}` : ""}</span>
                  {r.text && <span className="line-clamp-3 text-bo-muted">{r.text}</span>}
                </span>
              </label>
            );
          })}
        </>
      )}
    </fieldset>
    </>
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

function FooterForm({ content: c, set, ctx }: Props<"footer_links">) {
  return (
    <ListEditor items={c.links} max={LIMITS.footerLinks} onChange={(links) => set({ ...c, links })} make={() => ({ label: null, target: { to: "page" as const, page: "policy" as const } })}
      render={(x, s) => (
        <>
          <LText label={fl.linkLabel} value={x.label} max={LIMITS.footerLabel} onChange={(label) => s({ ...x, label })} />
          <TargetPicker label={fl.footerLink} value={x.target} onChange={(target) => s({ ...x, target })} ctx={ctx} />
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
    case "specials": return <TitleOnlyForm content={section.content} set={set} ctx={ctx} note={fl.specialsNote} />;
  }
}
