"use client";

import { useId, useState } from "react";
import { saveLoyaltyAction } from "@/app/dashboard/settings/loyalty-actions";
import { formatPrice } from "@/lib/format";
import { fill, t } from "@/lib/i18n";
import type { LoyaltyData, LoyaltyProduct } from "@/lib/loyalty/data";
import {
  anyOptionWarning, cheapestVariant, MAX_POINTS_REWARDS, programText, saveWarnings, shopOrderTypes, validateLoyalty,
  type LoyaltyForm, type OrderType, type RewardKind, type RewardRow,
} from "@/lib/loyalty/rules";
import { TabBar, TabPanel, useTabState } from "@/components/backoffice/tabs";
import { LoyaltyCustomersTab } from "./loyalty-customers";
import { LoyaltyGameForm } from "./loyalty-game";
import { Choice, inputClass, moneyText, Note, primaryButton, secondaryButton, SectionCard, TextField, useSection } from "./kit";

const s = t.backoffice.settings;
const L = t.backoffice.loyalty;
const REWARD_KINDS: RewardKind[] = ["free_item", "amount", "percent"];

let rowSeq = 0;
const newKey = () => `r${++rowSeq}`;

function formOf(data: LoyaltyData): LoyaltyForm {
  const x = data.settings;
  return {
    kind: x?.kind ?? "off",
    stampMin: moneyText(x?.stampMin ?? 10),
    stampsPerCard: String(x?.stampsPerCard ?? 8),
    cardRewardKind: x?.cardRewardKind ?? "free_item",
    cardRewardValue: moneyText(x?.cardRewardValue),
    cardRewardProductId: x?.cardRewardProductId ?? "",
    cardRewardVariantId: x?.cardRewardVariantId ?? "",
    cardRewardDays: x?.cardRewardDays === null || x?.cardRewardDays === undefined ? "" : String(x.cardRewardDays),
    pointsPerUsd: String(x?.pointsPerUsd ?? 10),
    earnTypes: x?.earnTypes ?? ["delivery", "pickup", "dine_in"],
    useTypes: x?.useTypes ?? ["delivery", "pickup", "dine_in"],
    expiryMonths: x?.expiryMonths === null || x?.expiryMonths === undefined ? "" : String(x.expiryMonths),
    rewards: data.rewards.map((r) => ({
      key: r.id ?? newKey(), id: r.id, name: r.name, kind: r.kind, value: moneyText(r.value),
      productId: r.productId ?? "", variantId: r.variantId ?? "", cost: String(r.cost), minOrder: r.minOrder ? moneyText(r.minOrder) : "", active: r.active,
    })),
  };
}

/**
 * Settings → Loyalty (Step 10b++). Owners: "Settings" (program, earning, expiry, This month) +
 * "Customers with rewards". Staff: only "Customers with rewards" (read-only, Part 3).
 */
export function LoyaltyPage({ data, isOwner }: { data: LoyaltyData; isOwner: boolean }) {
  const tabs = isOwner
    ? [{ id: "settings", label: L.tabs.settings }, { id: "game", label: L.tabs.game }, { id: "customers", label: L.tabs.customers }]
    : [{ id: "customers", label: L.tabs.customers }];
  const [active, setActive] = useTabState(tabs);
  return (
    <div className="flex flex-col gap-4">
      <TabBar idBase="loyalty" tabs={tabs} active={active} onChange={setActive} label={L.tabsLabel} />
      {isOwner && (
        <TabPanel idBase="loyalty" id="settings" active={active}>
          <LoyaltySettingsForm data={data} />
        </TabPanel>
      )}
      {isOwner && data.game && (
        <TabPanel idBase="loyalty" id="game" active={active}>
          <LoyaltyGameForm data={data} />
        </TabPanel>
      )}
      <TabPanel idBase="loyalty" id="customers" active={active}>
        <LoyaltyCustomersTab isOwner={isOwner} shopName={data.shop.name} accountLink={data.shop.accountLink} />
      </TabPanel>
    </div>
  );
}

function LoyaltySettingsForm({ data }: { data: LoyaltyData }) {
  const sec = useSection(formOf(data));
  const v = sec.value;
  const e = sec.errors;
  const [confirming, setConfirming] = useState(false);
  const types = shopOrderTypes(data.dineIn);
  const products = data.products;
  const ctx = { productIds: new Set(products.map((p) => p.id)), types };
  const warnings = saveWarnings(sec.saved, v);

  const set = <K extends keyof LoyaltyForm>(k: K, x: LoyaltyForm[K]) => {
    sec.update(k, x);
    sec.setError(null);
    setConfirming(false);
  };
  function save() {
    if (warnings.length > 0 && !confirming) {
      // Check the fields first, then ask.
      const r = validateLoyalty(v, ctx);
      if (!r.value) return sec.save(saveLoyaltyAction, () => r.errors as Record<string, string>);
      return setConfirming(true);
    }
    setConfirming(false);
    sec.save(saveLoyaltyAction, (x) => validateLoyalty(x, ctx).errors as Record<string, string>);
  }

  const cardItem = products.find((p) => p.id === v.cardRewardProductId);
  const previewSettings = {
    kind: v.kind, stampMin: Number(v.stampMin.replace(",", ".")) || 0, stampsPerCard: Number(v.stampsPerCard) || 0,
    cardRewardKind: v.cardRewardKind, cardRewardValue: Number(v.cardRewardValue.replace(",", ".")) || 0,
    cardRewardProductId: null, cardRewardVariantId: null, cardRewardDays: null,
    pointsPerUsd: Number(v.pointsPerUsd) || 0, earnTypes: v.earnTypes, useTypes: v.useTypes, expiryMonths: null,
  };
  const preview = programText(previewSettings, cardItem?.name, cardItem?.variants.find((x) => x.id === v.cardRewardVariantId)?.label);

  return (
    <div className="flex flex-col gap-4 pb-2">
      {data.month && <MonthBox m={data.month} />}

      <SectionCard id="loyalty" title={L.title} intro={L.intro} dirty={sec.dirty}>
        <Choice find="loyalty.kind"
          label={L.kindLabel}
          value={v.kind}
          options={(["off", "stamps", "points"] as const).map((k) => ({ value: k, label: L.kinds[k] }))}
          onChange={(k) => set("kind", k)}
        />
        {v.kind === "off" && <p className="text-sm text-bo-muted">{L.offHint}</p>}

        {v.kind === "stamps" && (
          <fieldset className="flex min-w-0 flex-col gap-4 border-s-4 border-bo-border ps-4">
            <legend className="mb-2 font-bo-heading text-lg font-semibold">{L.stamp.title}</legend>
            <div className="grid min-w-0 gap-4 sm:grid-cols-2">
              <TextField find="loyalty.stamp-min" label={L.stamp.min} hint={L.stamp.minHint} value={v.stampMin} onChange={(x) => set("stampMin", x)} inputMode="decimal" prefix="$" error={e.stampMin} />
              <TextField find="loyalty.stamps-per-card" label={L.stamp.perCard} hint={L.stamp.perCardHint} value={v.stampsPerCard} onChange={(x) => set("stampsPerCard", x)} inputMode="numeric" error={e.stampsPerCard} />
            </div>
            <RewardFields
              legend={L.stamp.reward}
              kind={v.cardRewardKind} value={v.cardRewardValue} productId={v.cardRewardProductId} variantId={v.cardRewardVariantId}
              products={products} error={e.cardReward}
              onChange={(p) => {
                if (p.kind !== undefined) set("cardRewardKind", p.kind);
                if (p.value !== undefined) set("cardRewardValue", p.value);
                if (p.productId !== undefined) {
                  set("cardRewardProductId", p.productId);
                  set("cardRewardVariantId", cheapestVariant(products.find((x) => x.id === p.productId)));
                }
                if (p.variantId !== undefined) set("cardRewardVariantId", p.variantId);
              }}
            />
            <TextField find="loyalty.card-reward-days" label={L.stamp.days} hint={L.stamp.daysHint} value={v.cardRewardDays} onChange={(x) => set("cardRewardDays", x)} inputMode="numeric" error={e.cardRewardDays} className="max-w-40" />
          </fieldset>
        )}

        {v.kind === "points" && (
          <fieldset className="flex min-w-0 flex-col gap-4 border-s-4 border-bo-border ps-4">
            <legend className="mb-2 font-bo-heading text-lg font-semibold">{L.points.title}</legend>
            <TextField find="loyalty.points-rate" label={L.points.rate} hint={L.points.rateHint} value={v.pointsPerUsd} onChange={(x) => set("pointsPerUsd", x)} inputMode="numeric" error={e.pointsPerUsd} className="max-w-40" />
            <PointsRewards rows={v.rewards} products={products} errors={e} onChange={(rows) => set("rewards", rows)} />
          </fieldset>
        )}

        {v.kind !== "off" && preview && (
          <Note>
            <span className="font-semibold text-bo-ink">{L.preview}: </span>{preview}
          </Note>
        )}

        <TypeChecks legend={L.earn.title} types={types} value={v.earnTypes} onChange={(x) => set("earnTypes", x)} error={e.earnTypes} />
        <TypeChecks legend={L.earn.use} types={types} value={v.useTypes} onChange={(x) => set("useTypes", x)} error={e.useTypes} />
        <TextField find="loyalty.expiry" label={L.expiry.label} hint={L.expiry.hint} value={v.expiryMonths} onChange={(x) => set("expiryMonths", x)} inputMode="numeric" error={e.expiryMonths} className="max-w-40" />
      </SectionCard>

      {(sec.dirty || sec.savedAt > 0 || sec.error) && (
        <div className="sticky bottom-16 z-10 -mx-4 flex flex-col gap-2 border-t border-bo-border bg-bo-page/95 px-4 py-3 backdrop-blur md:bottom-0 md:mx-0 md:rounded-bo-card md:border">
          {confirming && warnings.length > 0 && (
            <div role="alert" className="flex flex-col gap-2 rounded-xl bg-bo-attention-bg p-3 text-sm text-bo-attention-text">
              <p className="font-semibold">{L.warn.title}</p>
              {warnings.map((w) => <p key={w}>{w}</p>)}
            </div>
          )}
          {sec.error && <p role="alert" className="rounded-xl bg-status-refused-bg p-3 text-sm text-status-refused-fg">{sec.error}</p>}
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" onClick={save} disabled={sec.pending || !sec.dirty} className={primaryButton}>
              {sec.pending ? s.saving : confirming ? L.warn.confirm : s.delivery.page.saveChanges}
            </button>
            {confirming && <button type="button" onClick={() => setConfirming(false)} className={secondaryButton}>{L.warn.cancel}</button>}
            <span role="status" aria-live="polite" className={`text-sm font-semibold ${sec.dirty ? "text-bo-attention-text" : "text-status-paid-fg"}`}>
              {sec.dirty ? s.delivery.page.notSaved : sec.savedAt > 0 ? s.saved : ""}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

/** "This month": rewards used, game prizes, customers with stamps / points, % who came back. */
function MonthBox({ m }: { m: NonNullable<LoyaltyData["month"]> }) {
  const tiles = [
    { label: L.month.rewardsUsed, value: String(m.rewardsUsed), sub: formatPrice(m.rewardsValue) },
    { label: L.month.prizes, value: String(m.prizes), sub: formatPrice(m.prizesValue) },
    { label: L.month.customers, value: String(m.customers) },
    { label: L.month.cameBack, value: m.cameBackPct === null ? L.month.none : `${m.cameBackPct}%`, hint: L.month.cameBackHint },
  ];
  return (
    <section aria-labelledby="loyalty-month" className="rounded-bo-card border border-bo-border bg-bo-card p-5 md:p-6">
      <h2 id="loyalty-month" className="mb-3 font-bo-heading text-lg font-semibold">{L.month.title}</h2>
      <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {tiles.map((x) => (
          <div key={x.label} className="rounded-xl bg-bo-page p-3" title={x.hint}>
            <dt className="text-xs font-semibold text-bo-muted">{x.label}</dt>
            <dd className="mt-1 font-bo-heading text-2xl font-semibold tabular-nums">{x.value}</dd>
            {x.sub && <dd className="text-sm text-bo-muted tabular-nums">{x.sub}</dd>}
          </div>
        ))}
      </dl>
    </section>
  );
}

/** Delivery / Pickup / Dine-in tick boxes (at least one). */
function TypeChecks({ legend, types, value, onChange, error }: {
  legend: string; types: OrderType[]; value: OrderType[]; onChange: (x: OrderType[]) => void; error?: string;
}) {
  const id = useId();
  return (
    <fieldset className="flex flex-col gap-2" aria-describedby={error ? `${id}-err` : undefined}>
      <legend className="mb-1.5 text-sm font-semibold text-bo-ink">{legend}</legend>
      <div className="flex flex-wrap gap-2">
        {types.map((x) => (
          <label key={x} className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-xl border px-4 py-2 ${value.includes(x) ? "border-bo-accent bg-bo-accent/5" : "border-bo-border bg-white"}`}>
            <input
              type="checkbox"
              className="h-5 w-5 accent-bo-accent"
              checked={value.includes(x)}
              onChange={(ev) => onChange(ev.target.checked ? [...value.filter((y) => y !== x), x] : value.filter((y) => y !== x))}
            />
            {L.earn.types[x]}
          </label>
        ))}
      </div>
      {error && <p id={`${id}-err`} className="text-sm font-medium text-status-refused-fg">{error}</p>}
    </fieldset>
  );
}

type RewardPatch = Partial<{ kind: RewardKind; value: string; productId: string; variantId: string }>;

/** A reward: a free item (+ option) / $ off / % off. */
function RewardFields({ legend, kind, value, productId, variantId, products, error, onChange }: {
  legend: string; kind: RewardKind; value: string; productId: string; variantId: string;
  products: LoyaltyProduct[]; error?: string; onChange: (p: RewardPatch) => void;
}) {
  const id = useId();
  const item = products.find((p) => p.id === productId);
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <Choice find={null} label={legend} value={kind} options={REWARD_KINDS.map((k) => ({ value: k, label: L.rewardKinds[k] }))} onChange={(k) => onChange({ kind: k })} />
      {kind === "free_item" ? (
        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
          <label className="flex min-w-0 flex-col gap-1.5 text-sm font-semibold" htmlFor={`${id}-item`}>
            {L.item}
            <select id={`${id}-item`} className={`${inputClass} font-normal`} value={productId} onChange={(ev) => onChange({ productId: ev.target.value })} aria-invalid={!!error}>
              <option value="">{L.itemPick}</option>
              {products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          {item && item.variants.length > 0 && (
            <label className="flex min-w-0 flex-col gap-1.5 text-sm font-semibold" htmlFor={`${id}-opt`}>
              {L.option}
              <select id={`${id}-opt`} className={`${inputClass} font-normal`} value={variantId} onChange={(ev) => onChange({ variantId: ev.target.value })}>
                <option value="">{L.anyOption}</option>
                {item.variants.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
              </select>
            </label>
          )}
          {anyOptionWarning(item, variantId) && <div className="sm:col-span-2"><Note tone="warning">{anyOptionWarning(item, variantId)}</Note></div>}
        </div>
      ) : (
        <TextField find={null}
          label={kind === "amount" ? L.amount : L.percent}
          value={value}
          onChange={(x) => onChange({ value: x })}
          inputMode="decimal"
          prefix={kind === "amount" ? "$" : "%"}
          className="max-w-40"
        />
      )}
      {error && <p role="alert" className="text-sm font-medium text-status-refused-fg">{error}</p>}
    </div>
  );
}

/** The points rewards list: add / edit / remove / reorder. */
function PointsRewards({ rows, products, errors, onChange }: {
  rows: RewardRow[]; products: LoyaltyProduct[]; errors: Record<string, string>; onChange: (rows: RewardRow[]) => void;
}) {
  const patch = (i: number, p: Partial<RewardRow>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...p } : r)));
  const move = (i: number, d: -1 | 1) => {
    const next = [...rows];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    onChange(next);
  };
  return (
    <section aria-labelledby="loyalty-rewards" className="flex min-w-0 flex-col gap-3">
      <div>
        <h3 id="loyalty-rewards" className="font-semibold">{L.points.rewards}</h3>
        <p className="text-sm text-bo-muted">{L.points.rewardsIntro}</p>
      </div>
      {rows.length === 0 && <Note tone="warning">{L.points.none}</Note>}
      <ol className="flex flex-col gap-3">
        {rows.map((r, i) => (
          <li key={r.key} className="flex min-w-0 flex-col gap-3 rounded-xl border border-bo-border bg-white p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-bold text-bo-muted">{fill(L.points.reward, { n: i + 1 })}</span>
              <div className="flex flex-wrap gap-2">
                <button type="button" className={secondaryButton} disabled={i === 0} onClick={() => move(i, -1)} aria-label={`${L.points.up}: ${r.name || i + 1}`}>↑</button>
                <button type="button" className={secondaryButton} disabled={i === rows.length - 1} onClick={() => move(i, 1)} aria-label={`${L.points.down}: ${r.name || i + 1}`}>↓</button>
                <button type="button" className={`${secondaryButton} text-status-refused-fg`} onClick={() => onChange(rows.filter((_, j) => j !== i))}>{L.points.remove}</button>
              </div>
            </div>
            <div className="grid min-w-0 gap-3 sm:grid-cols-3">
              <TextField find={null} label={L.points.name} placeholder={L.points.namePlaceholder} value={r.name} onChange={(x) => patch(i, { name: x })} max={60} className="sm:col-span-1" />
              <TextField find={null} label={L.points.cost} value={r.cost} onChange={(x) => patch(i, { cost: x })} inputMode="numeric" />
              <TextField find={null} label={L.points.minOrder} value={r.minOrder} onChange={(x) => patch(i, { minOrder: x })} inputMode="decimal" prefix="$" />
            </div>
            <RewardFields
              legend={L.points.type}
              kind={r.kind} value={r.value} productId={r.productId} variantId={r.variantId} products={products}
              onChange={(p) => patch(i, { ...p, ...(p.productId !== undefined ? { variantId: cheapestVariant(products.find((x) => x.id === p.productId)) } : {}) })}
            />
            <label className="flex min-h-11 items-center gap-3 text-sm font-semibold">
              <input type="checkbox" className="h-5 w-5 accent-bo-accent" checked={r.active} onChange={(ev) => patch(i, { active: ev.target.checked })} />
              {L.points.on}
            </label>
            {errors[`rewards.${i}`] && <p role="alert" className="text-sm font-medium text-status-refused-fg">{errors[`rewards.${i}`]}</p>}
          </li>
        ))}
      </ol>
      {rows.length < MAX_POINTS_REWARDS && (
        <button
          type="button"
          className={`${secondaryButton} w-fit border-dashed`}
          onClick={() => onChange([...rows, { key: newKey(), id: null, name: "", kind: "amount", value: "", productId: "", variantId: "", cost: "", minOrder: "", active: true }])}
        >
          + {L.points.add}
        </button>
      )}
      {errors.rewards && <p role="alert" className="text-sm font-medium text-status-refused-fg">{errors.rewards}</p>}
    </section>
  );
}
