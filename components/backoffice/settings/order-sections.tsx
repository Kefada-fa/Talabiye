"use client";

import { useState } from "react";
import { itemsOnlyAllowed } from "@/lib/orders/whish-split";
import { brand } from "@/config/brand";
import {
  saveDepositsAction,
  saveNotificationsAction,
  savePrefixAction,
  saveTemplatesAction,
  saveWhishAction,
} from "@/app/dashboard/settings/actions";
import { AR_MESSAGES } from "@/lib/whatsapp-messages";
import { formatLebanesePhone } from "@/lib/phone";
import { formatPrice } from "@/lib/format";
import { fill, t } from "@/lib/i18n";
import { renderTemplate, TEMPLATE_PLACEHOLDERS, templateText, unknownPlaceholders } from "@/lib/settings/templates";
import { MSG_WORDS, WITH_TRACKING } from "@/lib/whatsapp-messages";
import type { ShopSettings } from "@/lib/settings/types";
import { withText, ownerText } from "@/lib/i18n/owner-text";
import { buildInvoice, builtPolicy } from "@/lib/invoices/invoice";
import { sampleInvoice } from "@/lib/invoices/sample";
import { InvoiceA4 } from "@/components/invoices/invoice-a4";
import { resolveShopPalette } from "@/lib/storefront/theme-settings";
import { saveInvoiceLookAction } from "@/app/dashboard/settings/actions";
import { validateInvoiceLook } from "@/lib/settings/validate";
import {
  TEMPLATE_KEYS,
  validateDeposits,
  validateEmail,
  validateNotifications,
  validatePrefix,
  validateTemplates,
  validateWhish,
  WHISH_MINUTES,
  type TemplateKey,
} from "@/lib/settings/validate";
import {
  Choice,
  dangerButton,
  inputClass,
  moneyText,
  Note,
  SectionCard,
  secondaryButton,
  TextField,
  Toggle,
  useSection,
} from "./kit";

const s = t.backoffice.settings;

// ------------------------------------------------------ Whish + deposits
/** Settings → Whish & deposits: two cards, each with its own Save. */
export function PaymentsSection({ settings }: { settings: ShopSettings }) {
  return (
    <div className="flex flex-col gap-4">
      <WhishSection settings={settings} />
      <DepositsSection settings={settings} />
    </div>
  );
}

export function WhishSection({ settings }: { settings: ShopSettings }) {
  const w = s.whish;
  const sec = useSection({
    whishOn: settings.whishOn,
    name: settings.whishName ?? "",
    number: settings.whishNumber ? formatLebanesePhone(settings.whishNumber) : "",
    note: settings.whishNote ?? "",
    minutes: String(settings.whishMinutes),
    itemsOnly: settings.whishItemsOnly,
  });
  const v = sec.value;
  return (
    <SectionCard
      id="whish"
      title={w.title}
      intro={w.intro}
      dirty={sec.dirty}
      pending={sec.pending}
      error={sec.error}
      savedAt={sec.savedAt}
      onSave={() => sec.save(saveWhishAction, (x) => validateWhish(x).errors)}
    >
      <Toggle find="whish.on" label={w.on} checked={v.whishOn} onChange={(x) => sec.update("whishOn", x)} />
      {v.whishOn && (
        <div className="flex flex-col gap-5 border-l-4 border-bo-border pl-4">
          <TextField find="whish.name" label={w.name} placeholder={w.namePlaceholder} value={v.name} onChange={(x) => sec.update("name", x)} error={sec.errors.name} max={60} />
          <TextField find="whish.number" label={w.number} hint={w.numberHint} value={v.number} onChange={(x) => sec.update("number", x)} error={sec.errors.number} inputMode="tel" className="max-w-60" />
          <label className="flex flex-col gap-1.5 text-sm font-semibold">
            {w.minutes}
            <select value={v.minutes} onChange={(e) => sec.update("minutes", e.target.value)} className={`${inputClass} max-w-48`}>
              {WHISH_MINUTES.map((n) => <option key={n} value={String(n)}>{fill(w.minutesOption, { n })}</option>)}
            </select>
            <span className="text-sm font-normal text-bo-muted">{w.minutesHint}</span>
          </label>
          {itemsOnlyAllowed(settings.deliveryBy) ? (
            <Toggle find="whish.items-only" label={w.itemsOnly} hint={w.itemsOnlyHint} checked={v.itemsOnly} onChange={(x) => sec.update("itemsOnly", x)} />
          ) : (
            <p className="text-sm text-bo-muted">{w.itemsOnlyCompanyOnly}</p>
          )}
          <TextField find="whish.note" label={w.note} placeholder={w.notePlaceholder} value={v.note} onChange={(x) => sec.update("note", x)} error={sec.errors.note} max={300} multiline rows={2} />
        </div>
      )}
    </SectionCard>
  );
}

// ---------------------------------------------------------------- deposits
export function DepositsSection({ settings }: { settings: ShopSettings }) {
  const d = s.deposits;
  const sec = useSection({
    depositOn: settings.depositOn,
    type: settings.depositType,
    amount: moneyText(settings.depositAmount),
    instructions: settings.depositInstructions ?? "",
  });
  const v = sec.value;
  return (
    <SectionCard
      id="deposits"
      title={d.title}
      intro={d.intro}
      dirty={sec.dirty}
      pending={sec.pending}
      error={sec.error}
      savedAt={sec.savedAt}
      onSave={() => sec.save(saveDepositsAction, (x) => validateDeposits(x).errors)}
    >
      <Toggle find="deposit.on" label={d.on} checked={v.depositOn} onChange={(x) => sec.update("depositOn", x)} />
      {v.depositOn && (
        <div className="flex flex-col gap-5 border-l-4 border-bo-border pl-4">
          <Choice find="deposit.type"
            label={d.type}
            value={v.type}
            onChange={(x) => sec.update("type", x)}
            options={[
              { value: "fixed", label: d.fixed },
              { value: "delivery_fee", label: d.sameAsDelivery },
            ]}
          />
          {v.type === "fixed" && (
            <TextField find="deposit.amount" label={d.amount} value={v.amount} onChange={(x) => sec.update("amount", x)} error={sec.errors.amount} inputMode="decimal" prefix="$" className="max-w-40" />
          )}
          <TextField find="deposit.instructions"
            label={d.instructions}
            hint={d.instructionsHint}
            placeholder={d.instructionsPlaceholder}
            value={v.instructions}
            onChange={(x) => sec.update("instructions", x)}
            error={sec.errors.instructions}
            max={300}
            multiline
            rows={2}
          />
        </div>
      )}
    </SectionCard>
  );
}

// -------------------------------------------------------------- templates
export function TemplatesSection({ settings }: { settings: ShopSettings }) {
  const tp = s.templates;
  const sec = useSection<Record<TemplateKey, string>>(
    Object.fromEntries(TEMPLATE_KEYS.map((k) => [k, templateText(k, settings.templates[k])])) as Record<TemplateKey, string>,
  );

  // Example data for the preview.
  const amount = settings.depositType === "fixed" ? (settings.depositAmount ?? 5) : 3;
  const sample = {
    name: tp.sample.name,
    order_number: tp.sample.orderNumber,
    total: formatPrice(48),
    items: tp.sample.items,
    address: tp.sample.address,
    deposit: formatPrice(amount),
    review_link: `https://${brand.domain}/${settings.slug}/review/…`,
    shop: settings.name || tp.sample.shop,
    to_pay: formatPrice(48),
    whish_name: settings.whishName ?? tp.sample.whishName,
    whish_number: settings.whishNumber ? formatLebanesePhone(settings.whishNumber) : tp.sample.whishNumber,
    pay_by: tp.sample.payBy,
    track_link: tp.sample.trackLink,
    my_link: tp.sample.myLink,
    account_link: tp.sample.myLink,
  };
  const labels: Record<TemplateKey, string> = {
    confirm: tp.confirm, deposit: tp.deposit, whish: tp.whish, onway_own: tp.onway_own, onway_company: tp.onway_company, review: tp.review,
  };

  return (
    <SectionCard
      id="whatsapp"
      title={tp.title}
      intro={tp.intro}
      dirty={sec.dirty}
      pending={sec.pending}
      error={sec.error}
      savedAt={sec.savedAt}
      onSave={() => sec.save(saveTemplatesAction, (x) => validateTemplates(x).errors)}
    >
      <Note>
        {tp.placeholders}{" "}
        {TEMPLATE_PLACEHOLDERS.map((p) => (
          <code key={p} className="mr-1.5 inline-block rounded bg-white px-1.5 py-0.5 font-mono text-xs text-bo-ink">{`{${p}}`}</code>
        ))}
      </Note>

      {TEMPLATE_KEYS.map((key) => {
        const text = sec.value[key];
        const unknown = unknownPlaceholders(text);
        const isDefault = text === tp.defaults[key];
        let preview = renderTemplate(text, sample);
        if (key === "deposit" && settings.depositInstructions) preview += `\n\n${settings.depositInstructions}`;
        if (key === "whish" && settings.whishNote) preview += `\n\n${settings.whishNote}`;
        // The tracking link is added at the end unless the text places {track_link} itself (Step 11 C2).
        if (WITH_TRACKING.includes(key) && !text.includes("{track_link}")) preview += `\n\n${renderTemplate(MSG_WORDS.en.track, sample)}`;
        if (key === "confirm" && !text.includes("{my_link}") && !text.includes("{account_link}")) preview += `\n${renderTemplate(MSG_WORDS.en.my, sample)}`;
        return (
          <div key={key} className="flex flex-col gap-3 rounded-xl border border-bo-border p-4">
            <TextField find={`whatsapp.${key}`}
              label={labels[key]}
              value={text}
              onChange={(x) => sec.update(key, x)}
              error={sec.errors[key]}
              max={1000}
              multiline
              rows={5}
            />
            {unknown.length > 0 && <Note tone="warning">{fill(tp.unknown, { list: unknown.join(", ") })}</Note>}
            {!isDefault && (
              <button type="button" className={`${secondaryButton} w-fit`} onClick={() => sec.update(key, tp.defaults[key])}>
                {tp.reset}
              </button>
            )}
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-semibold uppercase tracking-wide text-bo-muted">{tp.preview}</span>
              <p className="max-w-md whitespace-pre-line rounded-xl rounded-tl-none bg-[#dcf8c6] p-3 text-sm text-zinc-900 shadow-sm">
                {preview}
              </p>
            </div>
            <details className="text-sm">
              <summary className="min-h-11 cursor-pointer content-center font-semibold text-bo-muted">{tp.arabic}</summary>
              <p dir="rtl" lang="ar" className="max-w-md whitespace-pre-line rounded-xl bg-[#dcf8c6] p-3 text-zinc-900 shadow-sm">
                {renderTemplate(AR_MESSAGES[key], sample)}
              </p>
            </details>
          </div>
        );
      })}
    </SectionCard>
  );
}

// ---------------------------------------------------------- notifications
export function NotificationsSection({ settings }: { settings: ShopSettings }) {
  const n = s.notifications;
  const sec = useSection({ emailEnabled: settings.emailEnabled, emails: settings.orderEmails });
  const [draft, setDraft] = useState("");
  const [draftError, setDraftError] = useState<string | null>(null);
  const emails = sec.value.emails;

  function add() {
    const email = draft.trim();
    if (!validateEmail(email)) return setDraftError(n.errors.email);
    if (emails.some((e) => e.toLowerCase() === email.toLowerCase())) return setDraftError(n.errors.duplicate);
    if (emails.length >= 3) return setDraftError(n.errors.max);
    sec.update("emails", [...emails, email]);
    setDraft("");
    setDraftError(null);
  }

  return (
    <SectionCard
      id="notifications"
      title={n.title}
      intro={n.intro}
      dirty={sec.dirty}
      pending={sec.pending}
      error={sec.error}
      savedAt={sec.savedAt}
      onSave={() => sec.save(saveNotificationsAction, (x) => validateNotifications(x).errors)}
    >
      <Toggle find="notifications.email" label={n.on} checked={sec.value.emailEnabled} onChange={(x) => sec.update("emailEnabled", x)} />
      <div className="flex flex-col gap-2">
        <span className="text-sm font-semibold text-bo-ink">{n.emails}</span>
        {emails.length === 0 ? (
          <p className="text-sm text-bo-muted">{n.none}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {emails.map((email) => (
              <li key={email} className="flex items-center justify-between gap-2 rounded-xl border border-bo-border px-4 py-1">
                <span className="min-w-0 truncate">{email}</span>
                <button
                  type="button"
                  className={dangerButton}
                  aria-label={fill(n.remove, { email })}
                  onClick={() => sec.update("emails", emails.filter((e) => e !== email))}
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
        )}
        {sec.errors.emails && <p className="text-sm font-medium text-status-refused-fg">{sec.errors.emails}</p>}
        {emails.length < 3 && (
          <div className="flex flex-wrap gap-2">
            <input
              type="email"
              inputMode="email"
              autoComplete="off"
              aria-label={n.addPlaceholder}
              placeholder={n.addPlaceholder}
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value);
                setDraftError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  add();
                }
              }}
              className={`${inputClass} min-w-0 flex-1`}
              aria-invalid={!!draftError}
            />
            <button type="button" className={secondaryButton} onClick={add}>{n.add}</button>
          </div>
        )}
        {draftError && <p className="text-sm font-medium text-status-refused-fg">{draftError}</p>}
      </div>
    </SectionCard>
  );
}

// ---------------------------------------------------------------- invoices
export function InvoicesSection({ settings }: { settings: ShopSettings }) {
  return (
    <>
      <InvoicePrefixCard settings={settings} />
      <InvoiceLookCard settings={settings} />
    </>
  );
}

/** "Your invoice": tagline, policy, item codes + a live preview with a sample order (Step 13). */
function InvoiceLookCard({ settings }: { settings: ShopSettings }) {
  const L = s.invoices.look;
  const sec = useSection({ tagline: settings.tagline ?? "", policy: settings.invoicePolicy, showCodes: settings.invoiceShowCodes });
  // Not changed for invoices = the text built from the shop's policy + exchange days, shown in the box (editable).
  const built = builtPolicy(settings.policyText, settings.exchangeDays, t.invoiceDoc);
  const own = ownerText(sec.value.policy, "en");
  const edited = own.trim() !== "" && own.trim() !== built.trim();
  const setPolicy = (x: string) =>
    sec.update("policy", x.trim() === "" || x.trim() === built.trim() ? null : withText(sec.value.policy, "en", x));
  const view = buildInvoice(sampleInvoice({
    name: settings.name, tagline: sec.value.tagline.trim() || null, logoUrl: settings.logoUrl, whatsapp: settings.whatsapp,
    instagram: settings.instagram, prefix: settings.invoicePrefix, exchangeDays: settings.exchangeDays, policy: sec.value.policy, policyText: settings.policyText,
    showCodes: sec.value.showCodes, restaurant: settings.restaurantOn,
  }));
  const palette = resolveShopPalette(settings.theme, settings.themeSettings).palette;
  return (
    <SectionCard
      id="invoice-look"
      title={L.title}
      intro={L.intro}
      dirty={sec.dirty}
      pending={sec.pending}
      error={sec.error}
      savedAt={sec.savedAt}
      onSave={() => sec.save(saveInvoiceLookAction, (x) => validateInvoiceLook(x).errors)}
    >
      {settings.restaurantOn && <Note>{L.restaurantNote}</Note>}
      <TextField find="invoice.tagline" label={L.tagline} hint={L.taglineHint} value={sec.value.tagline} max={80} onChange={(x) => sec.update("tagline", x)} error={sec.errors.tagline} />
      {!settings.restaurantOn && (
        <TextField find="invoice.policy"
          label={L.policy}
          hint={settings.exchangeDays === null ? L.policyHintAny : fill(L.policyHint, { days: fill(L.policyDays, { days: settings.exchangeDays }) })}
          value={own || built}
          max={1200}
          multiline
          rows={5}
          onChange={setPolicy}
          error={sec.errors.policy}
        />
      )}
      {!settings.restaurantOn && edited && (
        <div className="flex flex-wrap items-center gap-3">
          <Note>{L.policyEdited}</Note>
          <button type="button" className={secondaryButton} onClick={() => sec.update("policy", null)}>{L.rebuild}</button>
        </div>
      )}
      <Toggle find="invoice.codes" label={L.codes} hint={L.codesHint} checked={sec.value.showCodes} onChange={(x) => sec.update("showCodes", x)} />
      {!settings.restaurantOn && (
        <div className="flex flex-col gap-2">
          <p className="text-sm font-semibold text-bo-ink">{L.preview}</p>
          <div className="overflow-x-auto rounded-xl border border-bo-border bg-bo-page p-3">
            <div className="w-[210mm] origin-top-left scale-[0.5] rtl:origin-top-right" style={{ marginBlockEnd: "-148mm" }}>
              <InvoiceA4 view={view} theme={settings.theme} palette={palette} />
            </div>
          </div>
        </div>
      )}
    </SectionCard>
  );
}

function InvoicePrefixCard({ settings }: { settings: ShopSettings }) {
  const inv = s.invoices;
  const sec = useSection({ prefix: settings.invoicePrefix });
  const prefix = sec.value.prefix.trim().toUpperCase();
  return (
    <SectionCard
      id="invoices"
      title={inv.title}
      intro={inv.intro}
      dirty={sec.dirty}
      pending={sec.pending}
      error={sec.error}
      savedAt={sec.savedAt}
      onSave={() => sec.save(savePrefixAction, (x) => validatePrefix(x).errors)}
    >
      <TextField find="invoice.prefix"
        label={inv.prefix}
        hint={inv.prefixHint}
        value={sec.value.prefix}
        onChange={(x) => sec.update("prefix", x.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 5))}
        error={sec.errors.prefix}
        className="max-w-40 font-mono uppercase"
      />
      <Note>
        {prefix.length >= 2 && fill(inv.example, { example: `${prefix}-0001` })} {inv.oldKeep}
      </Note>
    </SectionCard>
  );
}

