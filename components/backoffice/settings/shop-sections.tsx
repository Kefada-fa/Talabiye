"use client";

import { useState } from "react";
import { brand } from "@/config/brand";
import {
  saveDeliveryAction,
  saveLinkPreviewAction,
  saveOrderingAction,
  savePolicyAction,
  saveProductPageAction,
  saveReviewsAction,
} from "@/app/dashboard/settings/actions";
import { fill, t } from "@/lib/i18n";
import type { ShopSettings } from "@/lib/settings/types";
import {
  AREA_NAME_MAX,
  AREAS_MAX,
  type DeliveryInput,
  validateDelivery,
  validateLinkPreview,
  validateOrdering,
  validatePolicy,
  validateProductPage,
} from "@/lib/settings/validate";
import { ImagePicker, saveImageChoice, type ImageChoice } from "./image-picker";
import { Choice, inputClass, moneyText, Note, SectionCard, TextField, Toggle, useReadOnly, useSection } from "./kit";

const s = t.backoffice.settings;

// ------------------------------------------------------------ link preview
export function LinkPreviewSection({ settings }: { settings: ShopSettings }) {
  const readOnly = useReadOnly();
  const sec = useSection({ description: settings.description ?? "" });
  const [image, setImage] = useState<ImageChoice>({ kind: "keep" });
  const l = s.linkPreview;
  const shownImage = image.kind === "new" ? image.image.url : image.kind === "remove" ? null : settings.shareImageUrl;

  return (
    <SectionCard
      id="link-preview"
      title={l.title}
      intro={l.intro}
      dirty={sec.dirty || image.kind !== "keep"}
      pending={sec.pending}
      error={sec.error}
      savedAt={sec.savedAt}
      onSave={() =>
        sec.save(
          async (value) => {
            const img = await saveImageChoice(settings.shopId, "share", image);
            if (!img.ok) return img;
            if (image.kind !== "keep") setImage({ kind: "keep" });
            return saveLinkPreviewAction(value);
          },
          (value) => validateLinkPreview(value).errors,
        )
      }
    >
      <TextField
        label={l.description}
        hint={l.descriptionHint}
        value={sec.value.description}
        onChange={(x) => sec.update("description", x)}
        error={sec.errors.description}
        max={160}
        multiline
        rows={2}
      />
      <ImagePicker
        kind="share"
        label={l.image}
        hint={l.imageHint}
        currentUrl={settings.shareImageUrl}
        choice={image}
        onChange={setImage}
        chooseLabel={l.chooseImage}
        changeLabel={l.changeImage}
        removeLabel={l.removeImage}
        readOnly={readOnly}
      />

      {/* Chat-style preview */}
      <div className="flex flex-col gap-1.5">
        <span className="text-sm font-semibold text-bo-ink">{l.previewLabel}</span>
        <div className="max-w-sm overflow-hidden rounded-xl border border-bo-border bg-[#e7f6e9]">
          {shownImage ? (
            // eslint-disable-next-line @next/next/no-img-element -- preview
            <img src={shownImage} alt="" className="aspect-[1200/630] w-full object-cover" />
          ) : (
            <p className="bg-bo-page p-3 text-xs text-bo-muted">{l.noImage}</p>
          )}
          <div className="p-3">
            <p className="text-sm font-semibold text-zinc-900">{settings.name}</p>
            <p className="line-clamp-2 text-xs text-zinc-600">{sec.value.description || settings.tagline || ""}</p>
            <p className="mt-1 text-xs text-zinc-500">{brand.domain}</p>
          </div>
        </div>
      </div>
    </SectionCard>
  );
}

// ---------------------------------------------------------- taking orders
export function OrderingSection({ settings }: { settings: ShopSettings }) {
  const o = s.ordering;
  const sec = useSection({
    acceptingOrders: settings.acceptingOrders,
    closedMessage: settings.closedMessage ?? "",
    minOrder: moneyText(settings.minOrder),
    maxPieces: String(settings.maxPieces),
  });
  const v = sec.value;
  return (
    <SectionCard
      id="ordering"
      title={o.title}
      intro={o.intro}
      dirty={sec.dirty}
      pending={sec.pending}
      error={sec.error}
      savedAt={sec.savedAt}
      onSave={() => sec.save(saveOrderingAction, (x) => validateOrdering(x).errors)}
    >
      <Toggle label={o.open} hint={o.openHint} checked={v.acceptingOrders} onChange={(x) => sec.update("acceptingOrders", x)} />
      <TextField
        label={o.closedMessage}
        hint={fill(o.closedDefault, { shop: settings.name })}
        placeholder={o.closedPlaceholder}
        value={v.closedMessage}
        onChange={(x) => sec.update("closedMessage", x)}
        error={sec.errors.closedMessage}
        max={200}
        multiline
        rows={2}
      />
      <div className="grid gap-5 md:grid-cols-2">
        <TextField label={o.minOrder} hint={o.minOrderHint} value={v.minOrder} onChange={(x) => sec.update("minOrder", x)} error={sec.errors.minOrder} inputMode="decimal" prefix="$" />
        <TextField label={o.maxPieces} hint={o.maxPiecesHint} value={v.maxPieces} onChange={(x) => sec.update("maxPieces", x)} error={sec.errors.maxPieces} inputMode="numeric" />
      </div>
    </SectionCard>
  );
}

// ------------------------------------------------------- delivery + pickup
export function DeliverySection({ settings }: { settings: ShopSettings }) {
  const d = s.delivery;
  const sec = useSection({
    deliveryOn: settings.deliveryOn,
    where: (settings.deliveryMode === "areas" ? "areas" : "lebanon") as "lebanon" | "areas",
    mode: (settings.deliveryMode === "governorate" ? "governorate" : "fixed") as "fixed" | "governorate",
    areas: settings.areas.map((a) => ({
      id: a.id as string | null,
      name: a.name.en ?? Object.values(a.name).find(Boolean) ?? "",
      fee: moneyText(a.fee),
      minOrder: moneyText(a.minOrder),
      freeOver: moneyText(a.freeOver),
      extraMinutes: a.extraMinutes ? String(a.extraMinutes) : "",
      visible: a.visible,
    })),
    areasWhatsappOn: settings.areasWhatsappOn,
    fixedFee: moneyText(settings.deliveryFixed),
    fees: Object.fromEntries(settings.governorates.map((g) => [g, moneyText(settings.fees[g])])) as Record<string, string>,
    freeOn: settings.freeOn,
    freeAbove: moneyText(settings.freeAbove),
    deliveryNote: settings.deliveryNote ?? "",
    pickupOn: settings.pickupOn,
    deliveryBy: settings.deliveryBy,
    pickupNote: settings.pickupNote ?? "",
  });
  const v = sec.value;
  const e = sec.errors;
  const bothOff = !v.deliveryOn && !v.pickupOn;

  return (
    <SectionCard
      id="delivery"
      title={d.title}
      intro={d.intro}
      dirty={sec.dirty}
      pending={sec.pending}
      error={sec.error}
      savedAt={sec.savedAt}
      onSave={() => sec.save(saveDeliveryAction, (x) => validateDelivery(x, settings.governorates).errors)}
    >
      <Toggle label={d.deliveryOn} hint={d.deliveryOnHint} checked={v.deliveryOn} onChange={(x) => sec.update("deliveryOn", x)} />

      {v.deliveryOn && (
        <div className="flex flex-col gap-5 border-l-4 border-bo-border pl-4">
          <Choice
            label={d.where}
            value={v.where}
            onChange={(x) => sec.update("where", x)}
            options={[
              { value: "lebanon", label: d.whereLebanon },
              { value: "areas", label: d.whereAreas },
            ]}
          />
          <p className="-mt-3 text-sm text-bo-muted">{v.where === "areas" ? d.whereAreasHint : d.whereLebanonHint}</p>

          {v.where === "areas" ? (
            <AreasEditor
              areas={v.areas}
              errors={e}
              onChange={(areas) => sec.update("areas", areas)}
              whatsappOn={v.areasWhatsappOn}
              onWhatsapp={(x) => sec.update("areasWhatsappOn", x)}
            />
          ) : (
          <>
          <Choice
            label={d.feeType}
            value={v.mode}
            onChange={(x) => sec.update("mode", x)}
            options={[
              { value: "fixed", label: d.fixed },
              { value: "governorate", label: d.perGov },
            ]}
          />
          {v.mode === "fixed" ? (
            <TextField label={d.fixedFee} value={v.fixedFee} onChange={(x) => sec.update("fixedFee", x)} error={e.fixedFee} inputMode="decimal" prefix="$" className="max-w-40" />
          ) : (
            <div className="flex flex-col gap-2">
              <p className="text-sm text-bo-muted">{d.perGovHint}</p>
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="text-bo-muted">
                    <th scope="col" className="py-2 font-semibold">{d.governorate}</th>
                    <th scope="col" className="py-2 font-semibold">{d.fee}</th>
                  </tr>
                </thead>
                <tbody>
                  {settings.governorates.map((g) => {
                    const fee = v.fees[g] ?? "";
                    const err = e[`fee:${g}`];
                    return (
                      <tr key={g} className="border-t border-bo-border align-top">
                        <th scope="row" className="py-2 pr-3 text-base font-medium">{g}</th>
                        <td className="py-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <div className="flex w-32 items-stretch">
                              <span className="inline-flex items-center rounded-l-xl border border-r-0 border-bo-border bg-bo-page px-3 text-bo-muted">$</span>
                              <input
                                aria-label={`${d.fee}: ${g}`}
                                value={fee}
                                inputMode="decimal"
                                onChange={(ev) => sec.update("fees", { ...v.fees, [g]: ev.target.value })}
                                aria-invalid={!!err}
                                className={`${inputClass} rounded-l-none`}
                              />
                            </div>
                            {fee.trim() === "" && (
                              <span className="rounded-full bg-status-cancelled-bg px-2.5 py-1 text-xs font-semibold text-status-cancelled-fg">
                                {d.notAvailable}
                              </span>
                            )}
                          </div>
                          {err && <p className="mt-1 text-sm font-medium text-status-refused-fg">{err}</p>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {e.fees && <p className="text-sm font-medium text-status-refused-fg">{e.fees}</p>}
            </div>
          )}
          </>
          )}

          <Toggle label={d.freeOn} checked={v.freeOn} onChange={(x) => sec.update("freeOn", x)} />
          {v.freeOn && (
            <TextField label={d.freeAbove} value={v.freeAbove} onChange={(x) => sec.update("freeAbove", x)} error={e.freeAbove} inputMode="decimal" prefix="$" className="max-w-40" />
          )}
          <TextField label={d.deliveryNote} hint={d.deliveryNoteHint} value={v.deliveryNote} onChange={(x) => sec.update("deliveryNote", x)} error={e.deliveryNote} max={160} />
          {/* Staff only: customers never see who delivers. */}
          <Choice
            label={d.deliveryBy}
            value={v.deliveryBy}
            options={[
              { value: "company", label: d.deliveryByOptions.company },
              { value: "own", label: d.deliveryByOptions.own },
              { value: "both", label: d.deliveryByOptions.both },
            ]}
            onChange={(x) => sec.update("deliveryBy", x)}
          />
          <p className="text-sm text-bo-muted">{d.deliveryByHint}</p>
        </div>
      )}

      <Toggle label={d.pickupOn} hint={d.pickupOnHint} checked={v.pickupOn} onChange={(x) => sec.update("pickupOn", x)} />
      {v.pickupOn && (
        <div className="border-l-4 border-bo-border pl-4">
          <TextField label={d.pickupNote} hint={d.pickupNoteHint} value={v.pickupNote} onChange={(x) => sec.update("pickupNote", x)} error={e.pickupNote} max={160} />
        </div>
      )}

      {bothOff && <Note tone="warning">{d.errors.bothOff}</Note>}
    </SectionCard>
  );
}

// ------------------------------------------------------- own delivery areas
type AreaForm = DeliveryInput["areas"][number];

/** The shop's own delivery areas: name, fee, optional minimum / free over / extra minutes, order, shown / hidden. */
function AreasEditor({
  areas, errors, onChange, whatsappOn, onWhatsapp,
}: {
  areas: AreaForm[];
  errors: Record<string, string>;
  onChange: (a: AreaForm[]) => void;
  whatsappOn: boolean;
  onWhatsapp: (x: boolean) => void;
}) {
  const d = s.delivery;
  const set = (i: number, patch: Partial<AreaForm>) => onChange(areas.map((a, j) => (j === i ? { ...a, ...patch } : a)));
  const move = (i: number, by: number) => {
    const next = [...areas];
    const [x] = next.splice(i, 1);
    next.splice(i + by, 0, x);
    onChange(next);
  };
  const err = (i: number, k: string) => errors[`area:${i}:${k}`];
  return (
    <div className="flex flex-col gap-3">
      <div>
        <h3 className="font-semibold">{d.areasTitle}</h3>
        <p className="text-sm text-bo-muted">{d.areasIntro}</p>
      </div>
      <ol className="flex flex-col gap-3">
        {areas.map((a, i) => {
          const label = a.name.trim() || d.newArea;
          return (
            <li key={a.id ?? `new-${i}`} className={`flex min-w-0 flex-col gap-3 rounded-bo-card border border-bo-border p-3 ${a.visible ? "" : "opacity-70"}`}>
              <div className="flex flex-wrap items-end gap-2">
                <TextField label={d.areaName} value={a.name} onChange={(x) => set(i, { name: x })} error={err(i, "name")} max={AREA_NAME_MAX} placeholder={d.areaNamePlaceholder} className="min-w-40 flex-1" />
                <TextField label={d.areaFee} value={a.fee} onChange={(x) => set(i, { fee: x })} error={err(i, "fee")} inputMode="decimal" prefix="$" className="w-32" />
              </div>
              <div className="grid gap-2 sm:grid-cols-3">
                <TextField label={d.areaMin} hint={d.areaMinHint} value={a.minOrder} onChange={(x) => set(i, { minOrder: x })} error={err(i, "minOrder")} inputMode="decimal" prefix="$" />
                <TextField label={d.areaFree} hint={d.areaFreeHint} value={a.freeOver} onChange={(x) => set(i, { freeOver: x })} error={err(i, "freeOver")} inputMode="decimal" prefix="$" />
                <TextField label={d.areaExtra} hint={d.areaExtraHint} value={a.extraMinutes} onChange={(x) => set(i, { extraMinutes: x })} error={err(i, "extraMinutes")} inputMode="numeric" />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Toggle label={a.visible ? d.areaShown : d.areaHidden} checked={a.visible} onChange={(x) => set(i, { visible: x })} />
                <span className="flex-1" />
                <button type="button" disabled={i === 0} onClick={() => move(i, -1)} aria-label={fill(d.moveUp, { name: label })} className="min-h-11 min-w-11 rounded-xl border border-bo-border font-semibold disabled:opacity-40">↑</button>
                <button type="button" disabled={i === areas.length - 1} onClick={() => move(i, 1)} aria-label={fill(d.moveDown, { name: label })} className="min-h-11 min-w-11 rounded-xl border border-bo-border font-semibold disabled:opacity-40">↓</button>
                <button type="button" onClick={() => onChange(areas.filter((_, j) => j !== i))} aria-label={fill(d.removeArea, { name: label })} className="min-h-11 rounded-xl border border-bo-border px-3 font-semibold text-status-refused-fg">✕</button>
              </div>
            </li>
          );
        })}
      </ol>
      {areas.length < AREAS_MAX && (
        <button type="button" onClick={() => onChange([...areas, { id: null, name: "", fee: "", minOrder: "", freeOver: "", extraMinutes: "", visible: true }])}
          className="min-h-11 self-start rounded-xl border border-dashed border-bo-border px-4 font-semibold">
          + {d.addArea}
        </button>
      )}
      {errors.areas && <p className="text-sm font-medium text-status-refused-fg">{errors.areas}</p>}
      <Toggle label={d.areasWhatsapp} hint={d.areasWhatsappHint} checked={whatsappOn} onChange={onWhatsapp} />
    </div>
  );
}

// ------------------------------------------------------------ product page
export function ProductPageSection({ settings }: { settings: ShopSettings }) {
  const pp = s.productPage;
  const sec = useSection({ descriptionOn: settings.descriptionOn, lowStockAt: String(settings.lowStockAt) });
  const n = Number(sec.value.lowStockAt);
  return (
    <SectionCard
      id="product-page"
      title={pp.title}
      intro={pp.intro}
      dirty={sec.dirty}
      pending={sec.pending}
      error={sec.error}
      savedAt={sec.savedAt}
      onSave={() => sec.save(saveProductPageAction, (x) => validateProductPage(x).errors)}
    >
      <Toggle label={pp.descriptionOn} checked={sec.value.descriptionOn} onChange={(x) => sec.update("descriptionOn", x)} />
      <TextField
        label={pp.lowStock}
        hint={pp.lowStockHint}
        value={sec.value.lowStockAt}
        onChange={(x) => sec.update("lowStockAt", x)}
        error={sec.errors.lowStockAt}
        inputMode="numeric"
        className="max-w-28"
      />
      {Number.isInteger(n) && n > 0 && n <= 99 && (
        <Note>{fill(pp.lowStockExample, { text: fill(t.product.onlyLeft, { count: Math.min(n, 2) }) })}</Note>
      )}
    </SectionCard>
  );
}

// ------------------------------------------------------------------ policy
export function PolicySection({ settings }: { settings: ShopSettings }) {
  const po = s.policy;
  const sec = useSection({ policyOn: settings.policyOn, policyText: settings.policyText ?? "" });
  const v = sec.value;
  return (
    <SectionCard
      id="policy"
      title={po.title}
      intro={po.intro}
      dirty={sec.dirty}
      pending={sec.pending}
      error={sec.error}
      savedAt={sec.savedAt}
      onSave={() => sec.save(savePolicyAction, (x) => validatePolicy(x).errors)}
    >
      <Toggle label={po.on} checked={v.policyOn} onChange={(x) => sec.update("policyOn", x)} />
      <TextField label={po.text} value={v.policyText} onChange={(x) => sec.update("policyText", x)} error={sec.errors.policyText} max={1000} multiline rows={5} />
      {v.policyOn ? (
        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-semibold text-bo-ink">{po.preview}</span>
          {/* Same look as the checkout's policy box */}
          <div className="flex flex-col gap-3 rounded-2xl border border-zinc-200 bg-white p-4 text-zinc-900">
            <h3 className="font-semibold">{t.checkout.policyTitle}</h3>
            <p className="whitespace-pre-line text-sm text-zinc-700">{v.policyText || "…"}</p>
            <span className="flex items-start gap-3 text-sm">
              <span aria-hidden className="mt-0.5 inline-block h-5 w-5 shrink-0 rounded border border-zinc-400" />
              {t.checkout.policyAgree}
            </span>
          </div>
        </div>
      ) : (
        <Note>{po.offNote}</Note>
      )}
    </SectionCard>
  );
}

// ----------------------------------------------------------------- reviews
export function ReviewsSection({ settings }: { settings: ShopSettings }) {
  const r = s.reviews;
  const sec = useSection({ reviewsOn: settings.reviewsOn, needApproval: settings.reviewsNeedApproval });
  return (
    <SectionCard
      id="reviews"
      title={r.title}
      intro={r.intro}
      dirty={sec.dirty}
      pending={sec.pending}
      error={sec.error}
      savedAt={sec.savedAt}
      onSave={() => sec.save(saveReviewsAction)}
    >
      <Toggle label={r.on} checked={sec.value.reviewsOn} onChange={(x) => sec.update("reviewsOn", x)} />
      <Toggle label={r.approval} hint={r.approvalHint} checked={sec.value.needApproval} onChange={(x) => sec.update("needApproval", x)} />
    </SectionCard>
  );
}
