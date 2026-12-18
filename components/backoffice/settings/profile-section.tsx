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
  });
  const [logo, setLogo] = useState<ImageChoice>({ kind: "keep" });
  const [logoFocus, setLogoFocus] = useState(settings.logoFocus);
  const focusChanged = JSON.stringify(logoFocus) !== JSON.stringify(settings.logoFocus);
  const [copied, setCopied] = useState(false);
  const v = sec.value;
  const e = sec.errors;

  const shopUrl = `${brand.domain}/${settings.slug}`;

  function onSave() {
    sec.save(
      async (value) => {
        // Picture first (upload + save its path), then the text fields.
        const img = await saveImageChoice(settings.shopId, "logo", logo, { value: logoFocus, changed: focusChanged });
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
      dirty={sec.dirty || logo.kind !== "keep" || focusChanged}
      pending={sec.pending}
      error={sec.error}
      savedAt={sec.savedAt}
      onSave={onSave}
    >
      <TextField find="profile.name" label={p.name} value={v.name} onChange={(x) => sec.update("name", x)} error={e.name} max={100} />
      <TextField find="profile.tagline" label={p.tagline} hint={p.taglineHint} value={v.tagline} onChange={(x) => sec.update("tagline", x)} error={e.tagline} max={80} />
      {/* The old Welcome text stays saved (the Welcome section shows it until you type your own there). */}
      <Note>
        {p.heroMoved}{" "}
        <Link href={`${SETTINGS_BASE}/page-sections`} className="font-semibold text-bo-accent underline">{p.heroMovedLink}</Link>
      </Note>

      <Field find="profile.address" label={p.address} hint={p.addressHint} htmlFor="shop-address">
        <div className="flex flex-wrap gap-2">
          <input id="shop-address" readOnly value={shopUrl} className={`${inputClass} flex-1 bg-bo-page`} />
          <button type="button" onClick={copy} className={secondaryButton} disabled={false}>
            {copied ? p.copied : p.copy}
          </button>
        </div>
      </Field>

      <div className="grid gap-5 md:grid-cols-2">
        <TextField find="profile.whatsapp" label={p.whatsapp} hint={p.whatsappHint} value={v.whatsapp} onChange={(x) => sec.update("whatsapp", x)} error={e.whatsapp} type="tel" inputMode="tel" placeholder="70 123 456" />
      </div>
      <Note>
        {p.socialMoved}{" "}
        <Link href={`${SETTINGS_BASE}/shop-info#social`} className="font-semibold text-bo-accent underline">{p.socialMovedLink}</Link>
      </Note>

      <ImagePicker
        kind="logo"
        label={p.logo}
        hint={p.logoHint}
        currentUrl={settings.logoUrl}
        choice={logo}
        onChange={setLogo}
        focus={logoFocus}
        onFocus={setLogoFocus}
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
