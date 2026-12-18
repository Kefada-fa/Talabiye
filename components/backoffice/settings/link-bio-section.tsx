"use client";

import { useState } from "react";
import { saveLinkBioAction } from "@/app/dashboard/settings/actions";
import { fill, t } from "@/lib/i18n";
import { withText } from "@/lib/i18n/owner-text";
import { BIO_KINDS, BIO_MAX_BUTTONS, BIO_MAX_CUSTOM, BIO_LABEL_MAX, linkBioProblems, type BioButton, type BioKind, type LinkBio } from "@/lib/storefront/link-bio";
import { shopUrl } from "@/lib/storefront/shop-url";
import type { ShopSettings } from "@/lib/settings/types";
import { LinkPicker } from "./link-picker";
import { dangerButton, inputClass, Note, SectionCard, secondaryButton, TextField, Toggle, useReadOnly, useSection } from "./kit";

const lb = () => t.backoffice.settings.linkBio;
const names = () => t.shop.linkBio.buttons;

/**
 * Settings → Shop info → "Link in bio": the <shop>/links page for the
 * Instagram / TikTok bio. Owners edit (staff see it read-only). Each
 * ready-made button once; custom buttons use "Choose a page".
 */
export function LinkBioSection({ settings, products }: { settings: ShopSettings; products: { id: string; name: string }[] }) {
  const readOnly = useReadOnly();
  const sec = useSection<LinkBio>(settings.linkBio);
  const bio = sec.value;
  const [copied, setCopied] = useState(false);
  const url = shopUrl(settings.slug, "/links");
  const set = (buttons: BioButton[]) => sec.setValue({ ...bio, buttons });
  const used = new Set(bio.buttons.map((b) => b.kind));
  const addable = BIO_KINDS.filter((k) => k === "custom" ? bio.buttons.filter((b) => b.kind === "custom").length < BIO_MAX_CUSTOM : !used.has(k));
  const move = (i: number, to: number) => {
    if (to < 0 || to >= bio.buttons.length) return;
    const next = [...bio.buttons];
    const [x] = next.splice(i, 1);
    next.splice(to, 0, x);
    set(next);
  };

  function save() {
    sec.save(
      async (v) => saveLinkBioAction(v),
      (v) => {
        const p = linkBioProblems(v, lb().errors);
        const errs: Record<string, string> = {};
        if (p.length) errs.form = p.join(" ");
        return errs;
      },
    );
  }

  return (
    <SectionCard id="link-bio" title={lb().title} intro={lb().intro} dirty={sec.dirty} pending={sec.pending} error={sec.error} savedAt={sec.savedAt} onSave={save}>
      <div className="flex flex-wrap items-center gap-2">
        <input readOnly value={url} aria-label={lb().address} className={`${inputClass} flex-1 bg-bo-page`} />
        <button type="button" className={secondaryButton} onClick={async () => {
          try {
            await navigator.clipboard.writeText(url);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 2000);
          } catch { /* clipboard blocked */ }
        }}>{copied ? lb().copied : lb().copy}</button>
        <a href={url} target="_blank" rel="noopener" className={secondaryButton}>{lb().open} ↗</a>
      </div>
      <p className="text-sm text-bo-muted">{lb().bioHint}</p>
      <Toggle find="link-bio.on" label={lb().on} checked={bio.on} onChange={(on) => sec.setValue({ ...bio, on })} />

      <ol className="flex flex-col gap-2">
        {bio.buttons.map((b, i) => (
          <li key={i} className="flex flex-col gap-3 rounded-xl border border-bo-border p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold">{i + 1}. {b.kind === "custom" ? lb().custom : names()[b.kind]}</span>
              {!readOnly && (
                <span className="flex gap-1">
                  <button type="button" className={`${secondaryButton} min-w-11 px-2`} aria-label={fill(lb().moveUp, { n: i + 1 })} disabled={i === 0} onClick={() => move(i, i - 1)}>↑</button>
                  <button type="button" className={`${secondaryButton} min-w-11 px-2`} aria-label={fill(lb().moveDown, { n: i + 1 })} disabled={i === bio.buttons.length - 1} onClick={() => move(i, i + 1)}>↓</button>
                  <button type="button" className={dangerButton} onClick={() => set(bio.buttons.filter((_, j) => j !== i))}>{lb().remove}</button>
                </span>
              )}
            </div>
            <TextField find={null}
              label={b.kind === "custom" ? lb().customLabel : lb().ownLabel}
              hint={b.kind === "custom" ? undefined : fill(lb().ownLabelHint, { label: names()[b.kind] })}
              value={b.label?.en ?? ""}
              max={BIO_LABEL_MAX}
              onChange={(x) => set(bio.buttons.map((y, j) => (j === i ? { ...y, label: withText(y.label, "en", x) } : y)))}
            />
            {b.kind === "custom" && (
              <LinkPicker
                label={lb().opens}
                value={b.target ?? { to: "page", page: "home" }}
                allowNone={false}
                labels={settings.labels}
                products={products}
                onChange={(target) => set(bio.buttons.map((y, j) => (j === i ? { ...y, target } : y)))}
              />
            )}
          </li>
        ))}
      </ol>
      {!readOnly && bio.buttons.length < BIO_MAX_BUTTONS && addable.length > 0 && (
        <label className="flex flex-wrap items-center gap-2 text-sm font-semibold">
          {lb().add}
          <select
            value=""
            onChange={(e) => {
              const kind = e.target.value as BioKind;
              if (!kind) return;
              set([...bio.buttons, kind === "custom" ? { kind, label: null, target: { to: "page", page: "home" } } : { kind, label: null }]);
            }}
            className={`${inputClass} w-auto`}
          >
            <option value="">{lb().choose}</option>
            {addable.map((k) => (
              <option key={k} value={k}>{k === "custom" ? lb().custom : names()[k]}</option>
            ))}
          </select>
        </label>
      )}
      <Note>{lb().skipped}</Note>
    </SectionCard>
  );
}
