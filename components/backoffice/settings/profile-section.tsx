"use client";

import { useState } from "react";
import { brand } from "@/config/brand";
import { saveProfileAction } from "@/app/dashboard/settings/actions";
import { t } from "@/lib/i18n";
import type { ShopSettings } from "@/lib/settings/types";
import { validateProfile } from "@/lib/settings/validate";
import { SETTINGS_BASE } from "@/lib/settings/sections";
import Link from "next/link";
import { ImagePicker, saveImageChoice, type ImageChoice } from "./image-picker";
import { Field, inputClass, Note, SectionCard, secondaryButton, TextField, useReadOnly, useSection } from "./kit";

const p = t.backoffice.settings.profile;

/** "+96170123456" → "70 123 456" (how people type it). */
function localPhone(e164: string | null): string {
  if (!e164) return "";
  const d = e164.replace(/^\+961/, "");
  return d.length === 7 ? `0${d.slice(0, 1)} ${d.slice(1, 4)} ${d.slice(4)}` : `${d.slice(0, 2)} ${d.slice(2, 5)} ${d.slice(5)}`;
}

export function ProfileSection({ settings }: { settings: ShopSettings }) {
  const readOnly = useReadOnly();
  const sec = useSection({
    name: settings.name,
    tagline: settings.tagline ?? "",
    heroText: settings.heroText ?? "",
    whatsapp: localPhone(settings.whatsapp),
    instagram: settings.instagram ?? "",
    facebook: settings.facebook ?? "",
  });
  const [logo, setLogo] = useState<ImageChoice>({ kind: "keep" });
  const [copied, setCopied] = useState(false);
  const v = sec.value;
  const e = sec.errors;

  const shopUrl = `${brand.domain}/${settings.slug}`;

  function onSave() {
    sec.save(
      async (value) => {
        // Picture first (upload + save its path), then the text fields.
        const img = await saveImageChoice(settings.shopId, "logo", logo);
        if (!img.ok) return img;
        if (logo.kind !== "keep") setLogo({ kind: "keep" });
        return saveProfileAction(value);
      },
      (value) => validateProfile(value).errors,
    );
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(`https://${shopUrl}`);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard blocked: nothing to do */
    }
  }

  return (
    <SectionCard
      id="profile"
      title={p.title}
      intro={p.intro}
      dirty={sec.dirty || logo.kind !== "keep"}
      pending={sec.pending}
      error={sec.error}
      savedAt={sec.savedAt}
      onSave={onSave}
    >
      <TextField label={p.name} value={v.name} onChange={(x) => sec.update("name", x)} error={e.name} max={100} />
      <TextField label={p.tagline} hint={p.taglineHint} value={v.tagline} onChange={(x) => sec.update("tagline", x)} error={e.tagline} max={80} />
      <TextField label={p.hero} hint={p.heroHint} value={v.heroText} onChange={(x) => sec.update("heroText", x)} error={e.heroText} max={300} multiline rows={2} />

      <Field label={p.address} hint={p.addressHint} htmlFor="shop-address">
        <div className="flex flex-wrap gap-2">
          <input id="shop-address" readOnly value={shopUrl} className={`${inputClass} flex-1 bg-bo-page`} />
          <button type="button" onClick={copy} className={secondaryButton} disabled={false}>
            {copied ? p.copied : p.copy}
          </button>
        </div>
      </Field>

      <div className="grid gap-5 md:grid-cols-2">
        <TextField label={p.whatsapp} hint={p.whatsappHint} value={v.whatsapp} onChange={(x) => sec.update("whatsapp", x)} error={e.whatsapp} type="tel" inputMode="tel" placeholder="70 123 456" />
        <TextField label={p.instagram} hint={p.instagramHint} value={v.instagram} onChange={(x) => sec.update("instagram", x)} error={e.instagram} prefix="@" />
      </div>
      <TextField label={p.facebook} hint={p.facebookHint} value={v.facebook} onChange={(x) => sec.update("facebook", x)} error={e.facebook} type="url" inputMode="url" placeholder="https://facebook.com/…" />

      <ImagePicker
        kind="logo"
        label={p.logo}
        hint={p.logoHint}
        currentUrl={settings.logoUrl}
        choice={logo}
        onChange={setLogo}
        chooseLabel={p.chooseLogo}
        changeLabel={p.changeLogo}
        removeLabel={p.removeLogo}
        readOnly={readOnly}
      />

      {/* Colours moved to Settings → Theme & colours (one place for colours). */}
      <Note>
        {p.colorsMoved}{" "}
        <Link href={`${SETTINGS_BASE}/theme`} className="font-semibold text-bo-accent underline">{p.colorsMovedLink}</Link>
      </Note>
    </SectionCard>
  );
}
