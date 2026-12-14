"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { formatPrice, sumMoney } from "@/lib/format";
import { fill, plural, t } from "@/lib/i18n";
import { matchesSearch } from "@/lib/i18n/search";
import { ownerText } from "@/lib/i18n/owner-text";
import type { Lang } from "@/lib/i18n/owner-text";
import { normalizeLebanesePhone } from "@/lib/phone";
import { cleanEmail } from "@/lib/account/email";
import { can, type MemberRole } from "@/lib/backoffice/rights";
import { PICKABLE_SOURCES, sourceLabel, type OrderSource } from "@/lib/orders/sources";
import {
  addLine, belowMinimum, countByProduct, deliveryQuote, discountFor, itemsTotal, setQuantity,
  type DiscountInput, type NewLine,
} from "@/lib/orders/new-order";
import { listReach, type DeliveryPrices, type ReachList } from "@/lib/delivery/price-lists";
import type { StoreMenu } from "@/lib/restaurant/choices";
import { visibleDishes } from "@/lib/restaurant/dish";
import { isAvailable, priceRange } from "@/lib/storefront/pricing";
import { productText, type Reader } from "@/lib/storefront/view";
import type { DeliveryArea, StoreProduct } from "@/lib/storefront/types";
import { soldOutNow } from "@/lib/restaurant/menu";
import { createOrderAction, lookupPhoneAction, type CreateResult, type Lookup, type LookupAddress } from "@/app/dashboard/live/new/actions";
import { FocusedPhoto } from "@/components/photo/focused-photo";
import { ItemSheet } from "./item-sheet";

const N = t.backoffice.newOrder;
const E = N.errors;
type Method = "delivery" | "pickup";
type Step = "type" | "customer" | "items" | "review";
const STEPS: Step[] = ["type", "customer", "items", "review"];

export type NewOrderSetup = {
  role: MemberRole;
  lang: Lang;
  deliveryOn: boolean;
  whishOn: boolean;
  minOrder: number | null;
  products: StoreProduct[];
  menu: StoreMenu | null;
  prices: DeliveryPrices | null;
  governorates: DeliveryArea[]; // governorate → districts (governorate mode)
  /** Who delivers with today's prices: the Main company's name, or null = own drivers. */
  carrier: string | null;
  /** The shop's other active delivery companies + where they deliver (for "X delivers there"). */
  others: { name: string; reach: ReachList }[];
};

type Address = {
  areaId: string | null; governorate: string; district: string; city: string; neighbourhood: string;
  street: string; building: string; floor: string; apartment: string; details: string;
};
const NO_ADDRESS: Address = { areaId: null, governorate: "", district: "", city: "", neighbourhood: "", street: "", building: "", floor: "", apartment: "", details: "" };

const field = "min-h-11 w-full rounded-xl border border-bo-border bg-bo-card px-3 text-base";
const label = "flex flex-col gap-1 text-sm font-semibold";
const chip = (on: boolean) =>
  `min-h-11 rounded-xl border px-4 text-sm font-semibold ${on ? "border-bo-accent bg-bo-accent text-white" : "border-bo-border bg-bo-card"}`;

/**
 * Live → "+ New order": Type → Customer → Items (photo grid) → Review, with the totals bar always on screen.
 * Phone = the key: a number that ordered here before fills in the name, email and its addresses (latest first).
 * order_create decides everything again (stock, prices, coverage, rights).
 */
export function NewOrder({ setup }: { setup: NewOrderSetup }) {
  // A fresh form after each saved order (the page itself may be kept by the router).
  const [round, setRound] = useState(0);
  return <NewOrderForm key={round} setup={setup} onSaved={() => setRound((r) => r + 1)} />;
}

function NewOrderForm({ setup, onSaved }: { setup: NewOrderSetup; onSaved: () => void }) {
  const router = useRouter();
  const reader: Reader = { lang: setup.lang, def: setup.lang };
  const [now] = useState(() => Date.now());
  const [step, setStep] = useState<Step>("type");
  const [method, setMethod] = useState<Method>(setup.deliveryOn ? "delivery" : "pickup");
  const [source, setSource] = useState<OrderSource | null>(null);
  const [phone, setPhone] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [addr, setAddr] = useState<Address>(NO_ADDRESS);
  const [lookup, setLookup] = useState<Lookup | null>(null);
  const [looking, startLookup] = useTransition();
  const [lines, setLines] = useState<NewLine[]>([]);
  const [open, setOpen] = useState<StoreProduct | null>(null);
  const [query, setQuery] = useState("");
  const [cat, setCat] = useState<string | null>(null);
  const [discount, setDiscount] = useState<DiscountInput>({ mode: "none", value: "" });
  // null = the fee from the delivery prices (filled in by itself); a string = typed by an owner.
  const [ownFee, setOwnFee] = useState<string | null>(null);
  const [payment, setPayment] = useState<"cod" | "whish">("cod");
  const [notes, setNotes] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [result, setResult] = useState<Extract<CreateResult, { ok: false }> | null>(null);
  const [saving, startSave] = useTransition();
  const looked = useRef<string | null>(null);
  // What the last number filled in by itself (replaced when another number is typed, unless changed by hand).
  const filled = useRef<{ name: string; email: string; addr: Address }>({ name: "", email: "", addr: NO_ADDRESS });

  const areasMode = setup.prices?.mode === "areas";
  const govMode = setup.prices?.mode === "governorate";
  const products = useMemo(() => visibleDishes(setup.products, setup.menu, now), [setup.products, setup.menu, now]);
  const byId = useMemo(() => new Map(setup.products.map((p) => [p.id, p])), [setup.products]);

  // ---------- money
  const items = itemsTotal(lines);
  const quote = method === "delivery" ? deliveryQuote(setup.prices, { areaId: addr.areaId, governorate: addr.governorate || null }, items) : { fee: 0, covered: true, free: false };
  const canFee = can(setup.role, "change_delivery_fee");
  const feeTyped = method === "delivery" && canFee && ownFee !== null && ownFee.trim() !== "" ? Number(ownFee.replace(",", ".")) : null;
  const feeBad = feeTyped !== null && (!Number.isFinite(feeTyped) || feeTyped < 0 || feeTyped > 1000);
  const fee = method === "delivery" ? (feeTyped !== null && !feeBad ? Math.round(feeTyped * 100) / 100 : quote.fee) : 0;
  const canDiscount = can(setup.role, "give_discount");
  const disc = discountFor(items, fee ?? 0, canDiscount ? discount : { mode: "none", value: "" });
  // A new total above the order: added to the item prices once the owner confirms (right change_price).
  const canRaise = can(setup.role, "change_price");
  const [raiseOk, setRaiseOk] = useState<number | null>(null);
  const raise = disc.problem === "above" && canRaise && raiseOk === disc.extra ? disc.extra : 0;
  const total = sumMoney([items, -disc.amount, fee ?? 0, raise]);
  const listFeeText = quote.fee === null ? "" : String(quote.fee);
  const feeChanged = feeTyped !== null && !feeBad && fee !== quote.fee;
  // Not covered: which of the shop's other companies would deliver there.
  const placeName = areasMode ? null : addr.governorate;
  const othersThere = quote.covered === false
    ? setup.others.filter((o) => listReach(o.reach, { governorate: placeName, areaId: null, areaName: null }) === "yes").map((o) => o.name)
    : [];

  // ---------- phone lookup (a valid number we haven't looked up yet)
  const phoneE164 = normalizeLebanesePhone(phone);
  useEffect(() => {
    if (!phoneE164 || looked.current === phoneE164) return;
    looked.current = phoneE164;
    startLookup(async () => {
      const r = await lookupPhoneAction(phoneE164);
      if (looked.current !== phoneE164) return;
      setLookup(r);
      if (!r) return;
      // Fill what is empty or was filled by the PREVIOUS number (everything stays editable).
      const prev = filled.current;
      const next = {
        name: r.name ?? "",
        email: r.email ?? "",
        addr: r.addresses[0] ? addressFrom(r.addresses[0], setup.prices, setup.lang) : NO_ADDRESS,
      };
      filled.current = next;
      setName((n) => (n.trim() === "" || n === prev.name ? next.name : n));
      setEmail((e) => (e.trim() === "" || e === prev.email ? next.email : e));
      setAddr((a) => (a.street.trim() === "" || sameFields(a, prev.addr) ? next.addr : a));
    });
  }, [phoneE164, setup.prices, setup.lang]);

  const toAddress = (a: LookupAddress) => addressFrom(a, setup.prices, setup.lang);
  const sameAddress = (a: LookupAddress) => {
    const x = toAddress(a);
    return (["areaId", "governorate", "district", "city", "street", "building", "floor", "apartment"] as const).every((k) => (x[k] ?? "") === (addr[k] ?? ""));
  };

  // ---------- switching the type drops lines not "Available for" it
  function chooseMethod(m: Method) {
    setMethod(m);
    const gone = lines.filter((l) => !(byId.get(l.productId)?.orderTypes ?? []).includes(m));
    if (gone.length) {
      setLines(lines.filter((l) => !gone.includes(l)));
      setNotice(fill(t.orderTypes.removed, { type: t.dish.types[m], items: [...new Set(gone.map((l) => l.name))].join(", ") }));
    }
  }

  // ---------- checks per step
  function problems(s: Step): string[] {
    const out: string[] = [];
    if (s === "customer") {
      if (!phoneE164) out.push(E.phone);
      if (!name.trim()) out.push(E.name);
      if (email.trim() && !cleanEmail(email)) out.push(E.email);
      if (!source) out.push(E.source);
      if (method === "delivery") {
        if (areasMode && !addr.areaId) out.push(E.area);
        if (!areasMode && govMode && (!addr.governorate || !addr.district)) out.push(E.governorate);
        if (!areasMode && !addr.city.trim()) out.push(E.city);
        if (!addr.street.trim()) out.push(E.street);
        if (quote.covered === false) out.push(E.covered);
      }
    }
    if (s === "items" && lines.length === 0) out.push(E.items);
    if (s === "review") {
      if (disc.problem === "above" && !raise) out.push(fill(N.discount.above, { total: formatPrice(disc.total), order: formatPrice(sumMoney([items, fee ?? 0])) }));
      else if (disc.problem && disc.problem !== "above") out.push(disc.problem === "tooBig" ? N.discount.tooBig : N.discount.number);
      if (feeBad) out.push(E.fee);
    }
    return out;
  }
  const blockedAt = (target: Step) => STEPS.slice(0, STEPS.indexOf(target)).find((s) => problems(s).length > 0) ?? null;
  function go(target: Step) {
    const at = STEPS.indexOf(target) > STEPS.indexOf(step) ? blockedAt(target) : null;
    if (at) {
      setStep(at);
      setErrors(problems(at));
      return;
    }
    setErrors([]);
    setStep(target);
    window.scrollTo({ top: 0 });
  }

  function save() {
    const all = STEPS.flatMap(problems);
    if (all.length) {
      setErrors(all);
      return;
    }
    setResult(null);
    startSave(async () => {
      const r = await createOrderAction({
        method, source: source!, name, phone, email, areaId: method === "delivery" ? addr.areaId : null,
        governorate: method === "delivery" ? addr.governorate : "", district: method === "delivery" ? addr.district : "",
        city: method === "delivery" ? addr.city : "", neighbourhood: method === "delivery" ? addr.neighbourhood : "",
        street: method === "delivery" ? addr.street : "", building: method === "delivery" ? addr.building : "",
        floor: method === "delivery" ? addr.floor : "", apartment: method === "delivery" ? addr.apartment : "",
        details: method === "delivery" ? addr.details : "", notes, payment,
        discount: disc.amount > 0 ? disc.amount : null, deliveryFee: feeChanged ? fee : null, markup: raise > 0 ? raise : null,
        // The price on screen goes along: the database refuses the order if it isn't the real one.
        items: JSON.stringify(lines.map((l) => ({ productId: l.productId, variantId: l.variantId, quantity: l.quantity, unitPrice: l.unitPrice, ...(l.choices ? { choices: l.choices } : {}) }))),
      });
      if (r.ok) {
        router.push(`/dashboard/live?open=${r.orderId}`);
        onSaved(); // the next "+ New order" starts empty
      } else setResult(r);
    });
  }

  // ---------- the grid
  const categories = useMemo(() => {
    const used = new Set(products.flatMap((p) => p.categories));
    const ordered = (setup.menu?.categories ?? []).filter((c) => used.has(c));
    return [...ordered, ...[...used].filter((c) => !ordered.includes(c)).sort()];
  }, [products, setup.menu]);
  const shown = products.filter((p) => (!cat || p.categories.includes(cat)) && (!query.trim() || matchesSearch(query, productText(p, "name", reader), p.code, p.brand)));
  const counts = countByProduct(lines);

  const stepIndex = STEPS.indexOf(step);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="font-bo-heading text-2xl font-semibold">{N.title}</h1>
        <Link href="/dashboard/live" className="inline-flex min-h-11 items-center text-sm font-semibold text-bo-accent underline underline-offset-4">{N.back}</Link>
      </div>

      <nav aria-label={N.stepsLabel}>
        <ol className="grid grid-cols-4 gap-2">
          {STEPS.map((s, i) => (
            <li key={s}>
              <button
                type="button"
                onClick={() => go(s)}
                aria-current={s === step ? "step" : undefined}
                className={`min-h-11 w-full rounded-xl border px-2 text-sm font-semibold ${s === step ? "border-bo-accent bg-bo-accent text-white" : i < stepIndex ? "border-bo-accent text-bo-accent" : "border-bo-border text-bo-muted"}`}
              >
                {i + 1}. {N.steps[s]}
              </button>
            </li>
          ))}
        </ol>
      </nav>

      {notice && (
        <div role="status" className="flex items-start justify-between gap-3 rounded-xl bg-bo-attention-bg p-3 text-sm text-bo-attention-text">
          <p>{notice}</p>
          <button type="button" className="min-h-11 px-2 font-semibold underline" onClick={() => setNotice(null)}>OK</button>
        </div>
      )}
      {errors.length > 0 && (
        <ul role="alert" className="flex flex-col gap-1 rounded-xl bg-status-cancelled-bg p-3 text-sm font-semibold text-status-cancelled-fg">
          {errors.map((e) => <li key={e}>{e}</li>)}
        </ul>
      )}

      {/* ---------- 1. Type ---------- */}
      {step === "type" && (
        <section className="flex flex-col gap-3 rounded-bo-card border border-bo-border bg-bo-card p-4">
          <h2 className="font-semibold">{N.type.title}</h2>
          <div className="grid grid-cols-2 gap-3">
            {(["delivery", "pickup"] as const).map((m) => (
              <button key={m} type="button" aria-pressed={method === m} disabled={m === "delivery" && !setup.deliveryOn}
                onClick={() => chooseMethod(m)} className={`${chip(method === m)} min-h-16 text-base disabled:opacity-40`}>
                {N.type[m]}
              </button>
            ))}
          </div>
        </section>
      )}

      {/* ---------- 2. Customer ---------- */}
      {step === "customer" && (
        <section className="flex flex-col gap-4 rounded-bo-card border border-bo-border bg-bo-card p-4">
          <h2 className="font-semibold">{N.customer.title}</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className={label}>
              {N.customer.phone}
              <input className={field} type="tel" inputMode="tel" dir="ltr" autoComplete="off" maxLength={20} value={phone} onChange={(e) => setPhone(e.target.value)} />
              <span className="font-normal text-bo-muted">{N.customer.phoneHint}</span>
            </label>
            <div className="flex flex-wrap content-start items-center gap-2 pt-7 text-sm">
              {looking && <span className="text-bo-muted">{N.customer.looking}</span>}
              {!looking && lookup && phoneE164 && (
                <span className="rounded-full bg-bo-page px-3 py-1 font-semibold">
                  {lookup.known ? plural(lookup.orders, N.customer.known) : N.customer.newCustomer}
                </span>
              )}
              {!looking && lookup && lookup.refused > 0 && (
                <span className="rounded-full bg-status-cancelled-bg px-3 py-1 font-semibold text-status-cancelled-fg">{plural(lookup.refused, N.customer.refused)}</span>
              )}
            </div>
            <label className={label}>
              {N.customer.name}
              <input className={field} maxLength={100} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <label className={label}>
              {N.customer.email}
              <input className={field} type="email" inputMode="email" dir="ltr" autoComplete="off" maxLength={254} value={email} onChange={(e) => setEmail(e.target.value)} />
            </label>
          </div>

          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-semibold">{N.customer.source}</legend>
            <div className="flex flex-wrap gap-2">
              {PICKABLE_SOURCES.map((s) => (
                <button key={s} type="button" aria-pressed={source === s} onClick={() => setSource(s)} className={chip(source === s)}>{sourceLabel(s)}</button>
              ))}
            </div>
          </fieldset>

          {method === "delivery" && (
            <fieldset className="flex flex-col gap-3">
              <legend className="mb-1 text-sm font-semibold">{N.customer.address}</legend>
              {lookup && lookup.addresses.length > 1 && (
                <div className="flex flex-col gap-2">
                  <p className="text-sm text-bo-muted">{N.customer.addresses}</p>
                  {lookup.addresses.map((a, i) => (
                    <div key={i} className="flex items-center justify-between gap-3 rounded-xl border border-bo-border p-2 text-sm">
                      <span>{[a.areaName ?? a.city, a.street, a.building, a.floor].filter(Boolean).join(", ")}</span>
                      {sameAddress(a) ? (
                        <span className="px-3 font-semibold text-bo-accent">{N.customer.inUse}</span>
                      ) : (
                        <button type="button" className="min-h-11 rounded-xl border border-bo-border px-3 font-semibold" onClick={() => setAddr(toAddress(a))}>{N.customer.useAddress}</button>
                      )}
                    </div>
                  ))}
                </div>
              )}
              <div className="grid gap-3 sm:grid-cols-2">
                {areasMode ? (
                  <label className={label}>
                    {N.customer.area}
                    <select className={field} value={addr.areaId ?? ""} onChange={(e) => setAddr({ ...addr, areaId: e.target.value || null })}>
                      <option value="">{N.customer.chooseArea}</option>
                      {setup.prices!.areas.map((a) => (
                        <option key={a.id} value={a.id}>{ownerText(a.name, setup.lang, setup.lang)} · {formatPrice(a.fee)}</option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <>
                    <label className={label}>
                      {N.customer.governorate}
                      <select className={field} value={addr.governorate} onChange={(e) => setAddr({ ...addr, governorate: e.target.value, district: "" })}>
                        <option value="">{N.customer.chooseGovernorate}</option>
                        {setup.governorates.map((g) => (
                          <option key={g.governorate} value={g.governorate}>{g.governorate} · {g.fee !== null ? formatPrice(g.fee) : N.customer.noDelivery}</option>
                        ))}
                      </select>
                    </label>
                    <label className={label}>
                      {N.customer.district}
                      <select className={field} value={addr.district} onChange={(e) => setAddr({ ...addr, district: e.target.value })} disabled={!addr.governorate}>
                        <option value="">{N.customer.chooseDistrict}</option>
                        {(setup.governorates.find((g) => g.governorate === addr.governorate)?.districts ?? []).map((d) => <option key={d} value={d}>{d}</option>)}
                      </select>
                    </label>
                    <label className={label}>
                      {N.customer.city}
                      <input className={field} maxLength={100} value={addr.city} onChange={(e) => setAddr({ ...addr, city: e.target.value })} />
                    </label>
                  </>
                )}
                <label className={label}>
                  {N.customer.neighbourhood}
                  <input className={field} maxLength={100} value={addr.neighbourhood} onChange={(e) => setAddr({ ...addr, neighbourhood: e.target.value })} />
                </label>
                <label className={label}>
                  {N.customer.street}
                  <input className={field} maxLength={200} value={addr.street} onChange={(e) => setAddr({ ...addr, street: e.target.value })} />
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {(["building", "floor", "apartment"] as const).map((k) => (
                    <label key={k} className={label}>
                      {N.customer[k]}
                      <input className={field} maxLength={k === "building" ? 60 : 30} value={addr[k]} onChange={(e) => setAddr({ ...addr, [k]: e.target.value })} />
                    </label>
                  ))}
                </div>
                <label className={`${label} sm:col-span-2`}>
                  {N.customer.details}
                  <input className={field} maxLength={500} value={addr.details} onChange={(e) => setAddr({ ...addr, details: e.target.value })} />
                </label>
              </div>
              {quote.covered === false && (
                <div role="alert" className="flex flex-col gap-1 rounded-xl bg-status-cancelled-bg p-3 text-sm font-semibold text-status-cancelled-fg">
                  <p>{setup.carrier
                    ? fill(N.customer.notDeliveredCompany, { company: setup.carrier, place: addr.governorate })
                    : fill(N.customer.notDeliveredOwn, { place: addr.governorate })}</p>
                  {othersThere.length > 0 && <p className="font-normal">{fill(N.customer.othersDeliver, { companies: othersThere.join(", ") })}</p>}
                </div>
              )}
              {quote.covered && quote.fee !== null && (
                <p className="text-sm font-semibold">{fill(N.customer.feeLine, { fee: quote.free ? N.bar.free : formatPrice(quote.fee) })}</p>
              )}
            </fieldset>
          )}
        </section>
      )}

      {/* ---------- 3. Items (photo grid) ---------- */}
      {step === "items" && (
        <section className="flex flex-col gap-3">
          <input className={field} type="search" placeholder={N.items.search} aria-label={N.items.search} value={query} onChange={(e) => setQuery(e.target.value)} />
          {categories.length > 0 && (
            <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1">
              <button type="button" aria-pressed={cat === null} onClick={() => setCat(null)} className={`${chip(cat === null)} shrink-0`}>{N.items.all}</button>
              {categories.map((c) => (
                <button key={c} type="button" aria-pressed={cat === c} onClick={() => setCat(c)} className={`${chip(cat === c)} shrink-0`}>{c}</button>
              ))}
            </div>
          )}
          {shown.length === 0 ? (
            <p className="py-8 text-center text-bo-muted">{N.items.none}</p>
          ) : (
            <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
              {shown.map((p) => {
                const forType = p.orderTypes.includes(method);
                const out = !isAvailable(p) || soldOutNow(p.soldOutUntil, now);
                const n = counts[p.id] ?? 0;
                const pName = productText(p, "name", reader);
                const range = priceRange(p);
                return (
                  <li key={p.id} className="relative">
                    <button
                      type="button"
                      disabled={out || !forType}
                      onClick={() => setOpen(p)}
                      aria-label={`${pName}, ${formatPrice(range.min)}${n ? `, ${fill(N.items.inOrder, { n })}` : ""}`}
                      className={`relative flex w-full flex-col overflow-hidden rounded-xl border bg-bo-card text-start ${n ? "border-bo-accent ring-2 ring-bo-accent" : "border-bo-border"} disabled:opacity-50`}
                    >
                      {p.photos[0] ? (
                        <FocusedPhoto src={p.photos[0]} alt="" focus={p.photoFocus[0]} className="w-full" style={{ aspectRatio: "4 / 5" }} />
                      ) : (
                        <span className="flex w-full items-center justify-center bg-bo-page text-3xl font-bold text-bo-muted" style={{ aspectRatio: "4 / 5" }} aria-hidden>
                          {pName.slice(0, 1)}
                        </span>
                      )}
                      {n > 0 && (
                        <span className="absolute end-2 top-2 flex h-8 min-w-8 items-center justify-center rounded-full bg-bo-accent px-2 text-sm font-bold text-white" aria-hidden>
                          ✓ {n}
                        </span>
                      )}
                      <span className="flex flex-col gap-0.5 p-2">
                        <span className="line-clamp-2 text-sm font-semibold">{pName}</span>
                        <span className="text-sm text-bo-muted">
                          {out ? N.items.soldOut : !forType ? fill(N.items.notForType, { type: t.dish.types[method].toLowerCase() }) : formatPrice(range.min)}
                        </span>
                      </span>
                    </button>
                    {n > 0 && (
                      <button
                        type="button"
                        aria-label={fill(N.items.removeOne, { name: pName })}
                        onClick={() => {
                          const last = [...lines].reverse().find((l) => l.productId === p.id);
                          if (last) setLines(setQuantity(lines, last.key, last.quantity - 1));
                        }}
                        className="absolute start-1 top-1 flex h-11 w-11 items-center justify-center rounded-full bg-status-cancelled-fg text-2xl font-bold leading-none text-white shadow"
                      >
                        −
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {/* ---------- 4. Review ---------- */}
      {step === "review" && (
        <section className="flex flex-col gap-4">
          <div className="flex flex-col gap-2 rounded-bo-card border border-bo-border bg-bo-card p-4 text-sm">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-semibold">{N.review.customer}</h2>
              <button type="button" className="min-h-11 px-2 font-semibold text-bo-accent underline" onClick={() => go("customer")}>{N.review.edit}</button>
            </div>
            <p><strong>{name}</strong> · <span dir="ltr">{phone}</span>{email ? ` · ${email}` : ""}{source ? ` · ${sourceLabel(source)}` : ""}</p>
            <p className="text-bo-muted">
              {method === "pickup"
                ? N.review.noAddress
                : [areasMode ? ownerText(setup.prices!.areas.find((a) => a.id === addr.areaId)?.name, setup.lang, setup.lang) : addr.governorate,
                   addr.district, addr.city, addr.neighbourhood, addr.street, addr.building, addr.floor, addr.apartment, addr.details]
                    .filter((x, i, all) => x && all.indexOf(x) === i).join(", ")}
            </p>
          </div>

          <div className="flex flex-col gap-2 rounded-bo-card border border-bo-border bg-bo-card p-4 text-sm">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-semibold">{N.review.items}</h2>
              <button type="button" className="min-h-11 px-2 font-semibold text-bo-accent underline" onClick={() => go("items")}>{N.review.edit}</button>
            </div>
            <LineList lines={lines} onQty={(k, q) => setLines(setQuantity(lines, k, q))} />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            {method === "delivery" && (
              <div className="flex flex-col gap-2 rounded-bo-card border border-bo-border bg-bo-card p-4 text-sm">
                <h2 className="font-semibold">{N.fee.title}</h2>
                {quote.fee === null ? (
                  <p className="text-bo-muted">{N.fee.choosePlace}</p>
                ) : (
                  <>
                    <p className="text-bo-muted">
                      {fill(N.fee.fromList, { who: setup.carrier ?? N.fee.own, fee: quote.free ? N.bar.free : formatPrice(quote.fee) })}
                    </p>
                    {canFee ? (
                      <label className={label}>
                        {N.fee.label}
                        <input className={field} inputMode="decimal" dir="ltr" maxLength={8} value={ownFee ?? listFeeText} onChange={(e) => setOwnFee(e.target.value)} />
                      </label>
                    ) : (
                      <p className="text-bo-muted">{N.fee.staff}</p>
                    )}
                    {feeChanged && (
                      <p className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold">{N.fee.changed}</span>
                        <button type="button" className="min-h-11 rounded-xl border border-bo-border px-3 font-semibold" onClick={() => setOwnFee(null)}>
                          {fill(N.fee.reset, { fee: formatPrice(quote.fee) })}
                        </button>
                      </p>
                    )}
                  </>
                )}
              </div>
            )}
            <div className="flex flex-col gap-2 rounded-bo-card border border-bo-border bg-bo-card p-4 text-sm">
              <h2 className="font-semibold">{N.discount.title}</h2>
              {canDiscount ? (
                <>
                  <div className="flex gap-2">
                    {(["none", "total", "percent"] as const).map((m) => (
                      <button key={m} type="button" aria-pressed={discount.mode === m} onClick={() => setDiscount({ mode: m, value: "" })} className={chip(discount.mode === m)}>
                        {N.discount[m]}
                      </button>
                    ))}
                  </div>
                  {discount.mode !== "none" && (
                    <label className={label}>
                      {discount.mode === "total" ? N.discount.totalLabel : N.discount.percentLabel}
                      <input className={field} inputMode="decimal" dir="ltr" maxLength={10} value={discount.value} onChange={(e) => setDiscount({ ...discount, value: e.target.value })} />
                    </label>
                  )}
                  {disc.amount > 0 && <p className="font-semibold">{fill(N.discount.shows, { amount: formatPrice(disc.amount), percent: disc.percent })}</p>}
                  {disc.problem === "above" && (
                    raise > 0 ? (
                      <p className="flex flex-wrap items-center gap-2 font-semibold">
                        {fill(N.discount.aboveDone, { extra: formatPrice(raise) })}
                        <button type="button" className="min-h-11 rounded-xl border border-bo-border px-3" onClick={() => setRaiseOk(null)}>{N.discount.undo}</button>
                      </p>
                    ) : (
                      <div role="alert" className="flex flex-col gap-2 rounded-xl bg-status-cancelled-bg p-3 text-status-cancelled-fg">
                        <p className="font-semibold">{fill(N.discount.above, { total: formatPrice(disc.total), order: formatPrice(sumMoney([items, fee ?? 0])) })}</p>
                        {canRaise && (
                          <>
                            <p>{fill(N.discount.aboveAsk, { extra: formatPrice(disc.extra) })}</p>
                            <button type="button" className="min-h-11 w-fit rounded-xl bg-status-cancelled-fg px-4 font-semibold text-white" onClick={() => setRaiseOk(disc.extra)}>
                              {fill(N.discount.aboveYes, { extra: formatPrice(disc.extra) })}
                            </button>
                          </>
                        )}
                      </div>
                    )
                  )}
                  {disc.problem && disc.problem !== "above" && <p role="alert" className="font-semibold text-status-cancelled-fg">{disc.problem === "tooBig" ? N.discount.tooBig : N.discount.number}</p>}
                </>
              ) : (
                <p className="text-bo-muted">{N.discount.ownersOnly}</p>
              )}
            </div>
            <fieldset className="flex flex-col gap-2 rounded-bo-card border border-bo-border bg-bo-card p-4 text-sm">
              <legend className="sr-only">{N.payment.title}</legend>
              <p className="font-semibold" aria-hidden>{N.payment.title}</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" aria-pressed={payment === "cod"} onClick={() => setPayment("cod")} className={chip(payment === "cod")}>
                  {method === "pickup" ? N.payment.codPickup : N.payment.cod}
                </button>
                {setup.whishOn && (
                  <button type="button" aria-pressed={payment === "whish"} onClick={() => setPayment("whish")} className={chip(payment === "whish")}>{N.payment.whish}</button>
                )}
              </div>
            </fieldset>
            <label className={`${label} rounded-bo-card border border-bo-border bg-bo-card p-4`}>
              {N.notes}
              <textarea className={`${field} min-h-20 py-2`} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />
            </label>
          </div>

          {belowMinimum(setup.minOrder, items) && (
            <p role="status" className="rounded-xl bg-bo-attention-bg p-3 text-sm text-bo-attention-text">{fill(N.minimum, { min: formatPrice(setup.minOrder ?? 0) })}</p>
          )}
          {result && (
            <div role="alert" className="flex flex-col gap-1 rounded-xl bg-status-cancelled-bg p-3 text-sm text-status-cancelled-fg">
              <p className="font-semibold">{result.error}</p>
              {result.stock?.map((s, i) => <p key={`s${i}`}>{s.product}{s.option ? ` (${s.option})` : ""}: {s.available <= 0 ? N.items.soldOut : fill(N.items.left, { n: s.available })}</p>)}
              {result.prices?.map((p, i) => <p key={`p${i}`}>{p.product}{p.option ? ` (${p.option})` : ""}: {formatPrice(p.oldPrice)} → {formatPrice(p.newPrice)}</p>)}
            </div>
          )}
        </section>
      )}

      {/* ---------- the totals bar, always on screen ---------- */}
      <div className="sticky bottom-16 z-30 -mx-4 mt-2 border-t border-bo-border bg-bo-card px-4 py-3 shadow-[0_-4px_12px_rgba(0,0,0,0.06)] md:bottom-0 md:mx-0 md:rounded-t-2xl">
        <dl className="flex flex-wrap items-baseline gap-x-5 gap-y-1 text-sm">
          <div className="flex gap-1"><dt className="text-bo-muted">{N.bar.items}</dt><dd className="font-semibold">{formatPrice(items)}</dd></div>
          {disc.amount > 0 && <div className="flex gap-1"><dt className="text-bo-muted">{N.bar.discount}</dt><dd className="font-semibold">−{formatPrice(disc.amount)}</dd></div>}
          {raise > 0 && <div className="flex gap-1"><dt className="text-bo-muted">{N.bar.added}</dt><dd className="font-semibold">+{formatPrice(raise)}</dd></div>}
          {method === "delivery" && (
            <div className="flex gap-1"><dt className="text-bo-muted">{N.bar.delivery}</dt><dd className="font-semibold">{fee === null ? N.bar.choosePlace : fee === 0 ? N.bar.free : formatPrice(fee)}</dd></div>
          )}
          <div className="ms-auto flex gap-1 text-base"><dt className="font-semibold">{N.bar.total}</dt><dd className="font-bold">{formatPrice(total)}</dd></div>
        </dl>
        <div className="mt-2 flex gap-2">
          {stepIndex > 0 && (
            <button type="button" onClick={() => go(STEPS[stepIndex - 1])} className="min-h-12 rounded-xl border border-bo-border px-5 font-semibold">{N.prev}</button>
          )}
          {step === "review" ? (
            <button type="button" onClick={save} disabled={saving} className="min-h-12 flex-1 rounded-xl bg-bo-accent px-5 font-semibold text-white disabled:opacity-50">
              {saving ? N.review.saving : N.review.save}
            </button>
          ) : (
            <button type="button" onClick={() => go(STEPS[stepIndex + 1])} className="min-h-12 flex-1 rounded-xl bg-bo-accent px-5 font-semibold text-white">{N.next}</button>
          )}
        </div>
      </div>

      {open && (
        <ItemSheet
          product={open}
          all={setup.products}
          menu={setup.menu}
          reader={reader}
          lines={lines}
          onClose={() => setOpen(null)}
          onAdd={(l) => {
            setLines((ls) => addLine(ls, l));
            setOpen(null);
          }}
        />
      )}
    </div>
  );
}

const sameFields = (a: Address, b: Address) => (Object.keys(NO_ADDRESS) as (keyof Address)[]).every((k) => (a[k] ?? "") === (b[k] ?? ""));

/** A saved address → the form. Areas: the same area in today's list (by id, else by name), else choose it again. */
function addressFrom(a: LookupAddress, prices: DeliveryPrices | null, lang: Lang): Address {
  const area = prices?.mode === "areas"
    ? prices.areas.find((x) => x.id === a.areaId) ??
      prices.areas.find((x) => a.areaName && ownerText(x.name, lang, lang).toLowerCase() === a.areaName.toLowerCase())
    : undefined;
  return {
    areaId: area?.id ?? null, governorate: a.governorate ?? "", district: a.district ?? "", city: a.city ?? "",
    neighbourhood: a.neighbourhood ?? "", street: a.street ?? "", building: a.building ?? "", floor: a.floor ?? "",
    apartment: a.apartment ?? "", details: a.details ?? "",
  };
}

/** The order's lines with their picks and − / + (Review). */
function LineList({ lines, onQty }: { lines: NewLine[]; onQty: (key: string, q: number) => void }) {
  if (lines.length === 0) return <p className="text-bo-muted">{N.items.empty}</p>;
  return (
    <ul className="flex flex-col divide-y divide-bo-border">
      {lines.map((l) => (
        <li key={l.key} className="flex items-start gap-3 py-2">
          <div className="min-w-0 flex-1">
            <p className="font-semibold">{l.name}{l.optionText ? ` · ${l.optionText}` : ""}</p>
            {l.choiceLines.map((c) => <p key={c} className="text-bo-muted">{c}</p>)}
            <p className="text-bo-muted">{formatPrice(l.unitPrice)}</p>
          </div>
          <div className="flex items-center gap-1">
            <button type="button" aria-label={`${N.items.less}: ${l.name}`} onClick={() => onQty(l.key, l.quantity - 1)} className="h-11 w-11 rounded-xl border border-bo-border font-bold">−</button>
            <span className="w-7 text-center font-semibold">{l.quantity}</span>
            <button type="button" aria-label={`${N.items.more}: ${l.name}`} disabled={l.quantity >= l.maxQuantity} onClick={() => onQty(l.key, l.quantity + 1)} className="h-11 w-11 rounded-xl border border-bo-border font-bold disabled:opacity-40">+</button>
          </div>
          <p className="w-20 text-end font-semibold">{formatPrice(sumMoney([l.unitPrice * l.quantity]))}</p>
        </li>
      ))}
    </ul>
  );
}
