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
import { editOrderAction } from "@/app/dashboard/live/edit/actions";
import { editReview } from "@/lib/orders/edit";
import { exchangeMoney, lineCredit } from "@/lib/orders/exchange";
import { exchangeOrderAction } from "@/app/dashboard/invoices/exchange-actions";
import { createOrderAction, lookupPhoneAction, tableRoundAction, type CreateResult, type Lookup, type LookupAddress } from "@/app/dashboard/live/new/actions";
import { FocusedPhoto } from "@/components/photo/focused-photo";
import { ItemSheet } from "./item-sheet";
import { cashChange, formatLbp } from "@/lib/orders/counter";
import { PrintButton, printSilently } from "@/components/backoffice/print-sheet";

const N = t.backoffice.newOrder;
const E = N.errors;
type Method = "delivery" | "pickup" | "dine_in";
type Step = "type" | "customer" | "items" | "review" | "returns";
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
  /** The shop's LBP rate (null = no LBP at the counter). */
  lbpRate: number | null;
  /** Restaurant mode: a counter sale still goes through the kitchen (its ticket prints). */
  restaurant: boolean;
  /** Restaurant with dine-in: the third type, on a table's bill. */
  dineIn: boolean;
  tables: { id: string; name: string; seats: number | null; zone: string | null; bill: number | null }[];
};

/** "Edit order": the order as it is now (Live → order → Edit order). */
export type EditData = {
  id: string;
  number: string;
  method: "delivery" | "pickup";
  status: string;
  total: number;
  refundOwed: number | null;
  paidBefore: number | null;
  depositPaid: number;
  customer: string;
  shopDiscount: number;
  fee: number;
  /** Items-only Whish: the delivery fee goes to the driver in cash (not in the shop's total / Whish amount). */
  courier: boolean;
  notes: string;
  reward: string | null;
  lines: NewLine[];
  addr: Address;
};

/** Invoices → "Exchange": the finished order's lines that can still come back (order_exchange decides again). */
export type ExchangeData = {
  id: string;
  number: string;
  method: "delivery" | "pickup";
  customer: string;
  address: string;
  /** Where it goes: the exchange delivery fee starts at the shop's normal fee for this place. */
  place: { areaId: string | null; governorate: string | null };
  /** What the customer really paid per $1 of item price (creditFactor). */
  factor: number;
  lines: { lineId: string; name: string; option: string | null; unitPrice: number; left: number }[];
};

/** A box that is missing / wrong: its id ("phone", "street"…) + the message under it. */
type Problem = { field: string; text: string };

function FieldError({ text }: { text?: string }) {
  return text ? <span className="text-sm font-semibold text-status-cancelled-fg">{text}</span> : null;
}

export type Address = {
  areaId: string | null; governorate: string; district: string; city: string; neighbourhood: string;
  street: string; building: string; floor: string; apartment: string; details: string;
};
const NO_ADDRESS: Address = { areaId: null, governorate: "", district: "", city: "", neighbourhood: "", street: "", building: "", floor: "", apartment: "", details: "" };

// The same discount choices on "+ New order" and "Edit order" (Free order = owners: it also sets the delivery fee to $0).
const DISCOUNT_MODES = ["none", "amount", "total", "percent", "free"] as const;

const field = "min-h-11 w-full rounded-xl border border-bo-border bg-bo-card px-3 text-base";
const label = "flex flex-col gap-1 text-sm font-semibold";
const chip = (on: boolean) =>
  `min-h-11 rounded-xl border px-4 text-sm font-semibold ${on ? "border-bo-accent bg-bo-accent text-white" : "border-bo-border bg-bo-card"}`;

/**
 * Live → "+ New order": Type → Customer → Items (photo grid) → Review, with the totals bar always on screen.
 * Phone = the key: a number that ordered here before fills in the name, email and its addresses (latest first).
 * order_create decides everything again (stock, prices, coverage, rights).
 */
export function NewOrder({ setup, edit, exchange, startPhone }: { setup: NewOrderSetup; edit?: EditData; exchange?: ExchangeData; startPhone?: string }) {
  // A fresh form after each saved order (the page itself may be kept by the router).
  const [round, setRound] = useState({ n: 0, counter: false });
  if (edit) return <NewOrderForm key={edit.id} setup={setup} startCounter={false} onSaved={() => {}} edit={edit} />;
  if (exchange) return <NewOrderForm key={exchange.id} setup={setup} startCounter={false} onSaved={() => {}} exchange={exchange} />;
  // "+ New order for this customer" (Customers page): the phone is filled in, so the lookup fills the rest.
  return <NewOrderForm key={round.n} setup={setup} startCounter={round.counter} startPhone={round.n === 0 ? startPhone : undefined} onSaved={(counter) => setRound((r) => ({ n: r.n + 1, counter }))} />;
}

function NewOrderForm({ setup, startCounter, onSaved, edit, exchange, startPhone }: { setup: NewOrderSetup; startCounter: boolean; onSaved: (counter: boolean) => void; edit?: EditData; exchange?: ExchangeData; startPhone?: string }) {
  const router = useRouter();
  const reader: Reader = { lang: setup.lang, def: setup.lang };
  const [now] = useState(() => Date.now());
  // Editing: no Type step (the type stays); Customer = the address (delivery).
  // Exchange: what comes back → the new items → review (customer, address and type stay the order's).
  const steps: Step[] = exchange ? ["returns", "items", "review"] : edit ? ["customer", "items", "review"] : STEPS;
  const [step, setStep] = useState<Step>(exchange ? "returns" : edit ? (edit.method === "delivery" ? "customer" : "items") : startCounter ? "items" : "type");
  const [method, setMethod] = useState<Method>(exchange ? exchange.method : edit ? edit.method : startCounter || !setup.deliveryOn ? "pickup" : "delivery");
  // Exchange: pieces given back per line (+ damaged), the optional exchange delivery fee.
  const [back, setBack] = useState<Record<string, { qty: number; damaged: boolean }>>({});
  // Starts at the shop's delivery fee for this place (active price list; no free-delivery threshold for an exchange).
  const [exFee, setExFee] = useState(() => {
    if (!exchange || exchange.method !== "delivery") return "";
    const q = deliveryQuote(setup.prices, exchange.place, 0);
    return q.fee === null ? "" : String(q.fee);
  });
  const [noRefund, setNoRefund] = useState(false);
  const [note, setNote] = useState("");
  // Counter sale: pickup, "Customer is here — pay now".
  const [counter, setCounter] = useState(startCounter);
  const [recUsd, setRecUsd] = useState("");
  const [recLbp, setRecLbp] = useState("");
  const [done, setDone] = useState<{ id: string; number: string } | null>(null);
  const [tableId, setTableId] = useState<string | null>(null);
  const table = setup.tables.find((x) => x.id === tableId) ?? null;
  const [source, setSource] = useState<OrderSource | null>(null);
  const [phone, setPhone] = useState(startPhone ?? "");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [addr, setAddr] = useState<Address>(edit?.addr ?? NO_ADDRESS);
  const [lookup, setLookup] = useState<Lookup | null>(null);
  const [looking, startLookup] = useTransition();
  const [lines, setLines] = useState<NewLine[]>(edit?.lines ?? []);
  const [open, setOpen] = useState<StoreProduct | null>(null);
  const [query, setQuery] = useState("");
  const [cat, setCat] = useState<string | null>(null);
  const [discount, setDiscount] = useState<DiscountInput>(edit && edit.shopDiscount > 0 ? { mode: "amount", value: String(edit.shopDiscount) } : { mode: "none", value: "" });
  // null = the fee from the delivery prices (filled in by itself); a string = typed by an owner.
  const [ownFee, setOwnFee] = useState<string | null>(null);
  const [payment, setPayment] = useState<"cod" | "whish">("cod");
  const [notes, setNotes] = useState(edit?.notes ?? "");
  const [notice, setNotice] = useState<string | null>(null);
  // The step whose missing boxes are shown (after pressing Next / Save on it); they update as they are fixed.
  const [tried, setTried] = useState<Step | null>(null);
  const focusFirst = useRef(false);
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
  // Editing: the order's own fee while the place (area / governorate) stays the same.
  const placeChanged = !!edit && (addr.areaId !== edit.addr.areaId || addr.governorate !== edit.addr.governorate);
  // No place chosen yet = no fee shown ("choose the place"), even with one fixed fee (S12-1).
  const placeChosen = areasMode ? !!addr.areaId : addr.governorate.trim() !== "";
  const quote = method !== "delivery" ? { fee: 0, covered: true, free: false }
    : edit && !placeChanged ? { fee: edit.fee, covered: true, free: edit.fee === 0 }
    : !placeChosen ? { fee: null, covered: null, free: false }
    : deliveryQuote(setup.prices, { areaId: addr.areaId, governorate: addr.governorate || null }, items);
  const canFee = can(setup.role, "change_delivery_fee");
  const feeTyped = method === "delivery" && canFee && ownFee !== null && ownFee.trim() !== "" ? Number(ownFee.replace(",", ".")) : null;
  const feeBad = feeTyped !== null && (!Number.isFinite(feeTyped) || feeTyped < 0 || feeTyped > 1000);
  const canDiscount = can(setup.role, "give_discount");
  // "Free order" (owners): the items AND the delivery fee are free.
  const freeOrder = method !== "dine_in" && canDiscount && canFee && discount.mode === "free";
  const fee = method === "delivery" ? (freeOrder ? 0 : feeTyped !== null && !feeBad ? Math.round(feeTyped * 100) / 100 : quote.fee) : 0;
  // Dine-in: no discount / fee here (the bill has its own).
  // Staff editing an order keep the owner's discount as it is.
  const kept: DiscountInput = edit && edit.shopDiscount > 0 ? { mode: "amount", value: String(edit.shopDiscount) } : { mode: "none", value: "" };
  const disc = discountFor(items, fee ?? 0, method === "dine_in" ? { mode: "none", value: "" } : canDiscount ? discount : kept);
  // A new total above the order: added to the item prices once the owner confirms (right change_price).
  const canRaise = can(setup.role, "change_price") && !edit;
  const [raiseOk, setRaiseOk] = useState<number | null>(null);
  const raise = disc.problem === "above" && canRaise && raiseOk === disc.extra ? disc.extra : 0;
  const exFeeNum = exFee.trim() === "" ? 0 : Number(exFee.trim().replace(",", "."));
  const exFeeBad = !!exchange && exchange.method === "delivery" && exFee.trim() !== "" && (!Number.isFinite(exFeeNum) || exFeeNum < 0 || exFeeNum > 1000);
  const credit = exchange ? sumMoney(exchange.lines.map((l) => lineCredit(l.unitPrice, back[l.lineId]?.qty ?? 0, exchange.factor))) : 0;
  const exMoney = exchange ? exchangeMoney(credit, items, exchange.method === "delivery" && !exFeeBad ? Math.round(exFeeNum * 100) / 100 : 0) : null;
  const total = exMoney ? exMoney.pays : sumMoney([items, -disc.amount, fee ?? 0, raise]);
  const cash = cashChange(total, recUsd, recLbp, setup.lbpRate);
  const listFeeText = quote.fee === null ? "" : String(quote.fee);
  const feeChanged = freeOrder ? method === "delivery" && quote.fee !== 0 : feeTyped !== null && !feeBad && fee !== quote.fee;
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
  function problems(s: Step): Problem[] {
    const out: Problem[] = [];
    const add = (field: string, text: string) => out.push({ field, text });
    if (s === "customer" && method === "dine_in") {
      if (!table) add("table", E.table);
    } else if (s === "customer") {
      // Counter sale: the customer is optional (a phone, when typed, must be right). Editing: the customer stays.
      if (!edit) {
        if (counter ? phone.trim() !== "" && !phoneE164 : !phoneE164) add("phone", E.phone);
        if (!counter && !name.trim()) add("name", E.name);
        if (email.trim() && !cleanEmail(email)) add("email", E.email);
        if (!counter && !source) add("source", E.source);
      }
      if (method === "delivery") {
        if (areasMode && !addr.areaId) add("area", E.area);
        if (!areasMode && govMode && !addr.governorate) add("governorate", E.governorate);
        if (!areasMode && govMode && addr.governorate && !addr.district) add("district", E.governorate);
        if (!areasMode && !addr.city.trim()) add("city", E.city);
        if (!addr.street.trim()) add("street", E.street);
        if (quote.covered === false) add("covered", E.covered);
      }
    }
    if (s === "returns" && !Object.values(back).some((b) => b.qty > 0)) add("returns", N.exchange.pickOne);
    if (s === "items" && lines.length === 0) add("items", E.items);
    if (s === "review" && exchange) {
      if (exFeeBad) add("exfee", N.exchange.badFee);
      return out;
    }
    if (s === "review") {
      if (disc.problem === "above" && !raise) add("discount", fill(N.discount.above, { total: formatPrice(disc.total), order: formatPrice(sumMoney([items, fee ?? 0])) }));
      else if (disc.problem && disc.problem !== "above") add("discount", disc.problem === "tooBig" ? N.discount.tooBig : N.discount.number);
      if (feeBad) add("fee", E.fee);
      if (counter && payment === "cod") {
        if (cash.problem) add("cash", cash.problem === "noRate" ? N.counter.noRate : N.counter.number);
        else if (cash.missing > 0) add("cash", fill(N.counter.missing, { amount: formatPrice(cash.missing) }));
      }
    }
    return out;
  }
  const shownProblems = tried === step ? problems(step) : [];
  const err = (f: string) => shownProblems.find((p) => p.field === f)?.text;
  // After a blocked Next / Save: the first red box comes into view (and gets the focus when it can).
  useEffect(() => {
    if (!focusFirst.current) return;
    focusFirst.current = false;
    const el = document.querySelector<HTMLElement>('[data-invalid="true"]');
    if (el) {
      el.scrollIntoView({ block: "center", behavior: "smooth" });
      el.focus({ preventScroll: true });
    }
  });
  const blockedAt = (target: Step) => steps.slice(0, steps.indexOf(target)).find((s) => problems(s).length > 0) ?? null;
  function go(target: Step) {
    const at = steps.indexOf(target) > steps.indexOf(step) ? blockedAt(target) : null;
    if (at) {
      setStep(at);
      setTried(at);
      focusFirst.current = true;
      return;
    }
    setTried(null);
    setStep(target);
    window.scrollTo({ top: 0 });
  }

  function save() {
    const at = steps.find((s) => problems(s).length > 0);
    if (at) {
      setStep(at);
      setTried(at);
      focusFirst.current = true;
      return;
    }
    setResult(null);
    startSave(async () => {
      if (exchange) {
        const r = await exchangeOrderAction({
          orderId: exchange.id,
          returns: exchange.lines.filter((l) => (back[l.lineId]?.qty ?? 0) > 0).map((l) => ({ lineId: l.lineId, quantity: back[l.lineId].qty, damaged: back[l.lineId].damaged })),
          items: JSON.stringify(lines.map((l) => ({ productId: l.productId, variantId: l.variantId, quantity: l.quantity, unitPrice: l.unitPrice, ...(l.choices ? { choices: l.choices } : {}) }))),
          deliveryFee: exchange.method === "delivery" && exFee.trim() !== "" ? Math.round(exFeeNum * 100) / 100 : null,
          noRefund,
          note,
        });
        if (!r.ok) {
          setResult(r);
          return;
        }
        router.push(`/dashboard/live?open=${r.orderId}`);
        return;
      }
      if (edit) {
        const r = await editOrderAction({
          orderId: edit.id,
          address: method === "delivery" ? addr : null,
          notes, note, discount: disc.amount, deliveryFee: feeChanged ? fee : null,
          kept: lines.filter((l) => l.lineId).map((l) => ({ lineId: l.lineId!, quantity: l.quantity })),
          added: JSON.stringify(lines.filter((l) => !l.lineId).map((l) => ({ productId: l.productId, variantId: l.variantId, quantity: l.quantity, unitPrice: l.unitPrice, ...(l.choices ? { choices: l.choices } : {}) }))),
        });
        if (!r.ok) {
          setResult(r);
          return;
        }
        router.push(`/dashboard/live?open=${edit.id}`);
        return;
      }
      if (method === "dine_in") {
        // A staff round on the table's bill (table_add_items: the same checks; opens the bill when the table is free).
        const t = await tableRoundAction(tableId!, JSON.stringify(lines.map((l) => ({ productId: l.productId, variantId: l.variantId, quantity: l.quantity, unitPrice: l.unitPrice, ...(l.choices ? { choices: l.choices } : {}) }))));
        if (!t.ok) {
          setResult(t);
          return;
        }
        router.push("/dashboard/live?tab=tables");
        onSaved(false);
        return;
      }
      const r = await createOrderAction({
        method, source: counter ? "counter" : source!, counter, name, phone, email,
        receivedUsd: counter && payment === "cod" ? recUsd : "", receivedLbp: counter && payment === "cod" ? recLbp : "", areaId: method === "delivery" ? addr.areaId : null,
        governorate: method === "delivery" ? addr.governorate : "", district: method === "delivery" ? addr.district : "",
        city: method === "delivery" ? addr.city : "", neighbourhood: method === "delivery" ? addr.neighbourhood : "",
        street: method === "delivery" ? addr.street : "", building: method === "delivery" ? addr.building : "",
        floor: method === "delivery" ? addr.floor : "", apartment: method === "delivery" ? addr.apartment : "",
        details: method === "delivery" ? addr.details : "", notes, payment,
        discount: disc.amount > 0 ? disc.amount : null, deliveryFee: feeChanged ? fee : null, markup: raise > 0 ? raise : null,
        // The price on screen goes along: the database refuses the order if it isn't the real one.
        items: JSON.stringify(lines.map((l) => ({ productId: l.productId, variantId: l.variantId, quantity: l.quantity, unitPrice: l.unitPrice, ...(l.choices ? { choices: l.choices } : {}) }))),
      });
      if (!r.ok) {
        setResult(r);
        return;
      }
      if (counter) {
        // Restaurants: the kitchen ticket prints by itself; the done screen offers the receipt.
        if (setup.restaurant) printSilently(`/dashboard/kitchen/ticket/${r.orderId}`);
        setDone({ id: r.orderId, number: r.number });
        return;
      }
      router.push(`/dashboard/live?open=${r.orderId}`);
      onSaved(false); // the next "+ New order" starts empty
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

  const stepIndex = steps.indexOf(step);
  // The SHOP's total (what Whish / the panel count): items-only Whish orders leave the delivery fee to the driver.
  const review = edit ? editReview(edit, total, fee ?? 0) : null;
  const shopTotal = review ? review.shopTotal : total;
  const money = review;
  const whishOwed = review && review.owes > 0 ? { amount: review.whish, cashFee: review.cashFee } : null;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="font-bo-heading text-2xl font-semibold">{exchange ? fill(N.exchange.title, { number: exchange.number }) : edit ? fill(N.edit.title, { number: edit.number }) : N.title}</h1>
        <Link href={exchange ? `/dashboard/invoices/${exchange.id}` : edit ? `/dashboard/live?open=${edit.id}` : "/dashboard/live"} className="inline-flex min-h-11 items-center text-sm font-semibold text-bo-accent underline underline-offset-4">{exchange ? fill(t.backoffice.pages.invoice.backToInvoice, { number: exchange.number }) : N.back}</Link>
      </div>

      <nav aria-label={N.stepsLabel}>
        <ol className={`grid gap-2 ${edit || exchange ? "grid-cols-3" : "grid-cols-4"}`}>
          {steps.map((s, i) => (
            <li key={s}>
              <button
                type="button"
                onClick={() => go(s)}
                aria-current={s === step ? "step" : undefined}
                className={`min-h-11 w-full rounded-xl border px-2 text-sm font-semibold ${s === step ? "border-bo-accent bg-bo-accent text-white" : i < stepIndex ? "border-bo-accent text-bo-accent" : "border-bo-border text-bo-muted"}`}
              >
                {i + 1}. {s === "customer" && method === "dine_in" ? N.steps.table : N.steps[s]}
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
      {shownProblems.length > 0 && (
        <p role="alert" className="rounded-xl bg-status-cancelled-bg p-3 text-sm font-semibold text-status-cancelled-fg">{E.fix}</p>
      )}

      {/* ---------- 1. Type ---------- */}
      {step === "type" && (
        <section className="flex flex-col gap-3 rounded-bo-card border border-bo-border bg-bo-card p-4">
          <h2 className="font-semibold">{setup.dineIn ? N.type.titleDineIn : N.type.title}</h2>
          <div className={`grid gap-3 ${setup.dineIn ? "grid-cols-3" : "grid-cols-2"}`}>
            {(setup.dineIn ? (["delivery", "pickup", "dine_in"] as const) : (["delivery", "pickup"] as const)).map((m) => (
              <button key={m} type="button" aria-pressed={method === m} disabled={m === "delivery" && !setup.deliveryOn}
                onClick={() => { chooseMethod(m); if (m !== "pickup") setCounter(false); }} className={`${chip(method === m)} min-h-16 text-base disabled:opacity-40`}>
                {N.type[m]}
              </button>
            ))}
          </div>
          {method === "pickup" && (
            <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border border-bo-border p-3">
              <input type="checkbox" role="switch" className="mt-0.5 h-6 w-6 shrink-0 accent-bo-accent" checked={counter}
                onChange={(e) => { setCounter(e.target.checked); if (e.target.checked && payment !== "whish") setPayment("cod"); }} />
              <span className="flex flex-col">
                <span className="font-semibold">{N.counter.label}</span>
                <span className="text-sm text-bo-muted">{N.counter.hint}</span>
              </span>
            </label>
          )}
        </section>
      )}

      {/* ---------- 2. Customer ---------- */}
      {step === "customer" && method === "dine_in" && (
        <section className="flex flex-col gap-3 rounded-bo-card border border-bo-border bg-bo-card p-4">
          <h2 className="font-semibold">{N.table.title}</h2>
          <p className="text-sm text-bo-muted">{N.table.addsTo}</p>
          {setup.tables.length === 0 ? (
            <p className="text-bo-muted">{N.table.none}</p>
          ) : (
            <ul tabIndex={-1} data-invalid={!!err("table")} className={`grid grid-cols-2 gap-3 rounded-xl outline-none sm:grid-cols-3 lg:grid-cols-5${err("table") ? " p-1 ring-2 ring-status-cancelled-fg" : ""}`}>
              {setup.tables.map((x) => (
                <li key={x.id}>
                  <button
                    type="button"
                    aria-pressed={tableId === x.id}
                    onClick={() => setTableId(x.id)}
                    className={`flex min-h-24 w-full flex-col items-start justify-between gap-1 rounded-xl border p-3 text-start ${tableId === x.id ? "border-bo-accent bg-bo-accent text-white" : x.bill !== null ? "border-bo-attention bg-bo-attention-bg text-bo-attention-text" : "border-bo-border bg-bo-card"}`}
                  >
                    <span className="font-bo-heading text-xl font-semibold">{x.name}</span>
                    <span className="text-sm font-semibold">{x.bill !== null ? fill(N.table.open, { total: formatPrice(x.bill) }) : N.table.free}</span>
                    {(x.seats || x.zone) && (
                      <span className="text-xs opacity-80">{[x.zone, x.seats ? plural(x.seats, N.table.seats) : null].filter(Boolean).join(" · ")}</span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <FieldError text={err("table")} />
        </section>
      )}

      {step === "customer" && method !== "dine_in" && (
        <section className="flex flex-col gap-4 rounded-bo-card border border-bo-border bg-bo-card p-4">
          <h2 className="font-semibold">{N.customer.title}</h2>
          {edit && (
            <p className="text-sm"><strong>{edit.customer || "—"}</strong> <span className="text-bo-muted">· {N.edit.customerFixed}</span></p>
          )}
          {!edit && (
          <div className="grid gap-4 sm:grid-cols-2">
            <label className={label}>
              {N.customer.phone}{counter ? ` ${N.counter.optional}` : ""}
              <input id="no-phone" aria-invalid={!!err("phone")} data-invalid={!!err("phone")} className={`${field}${err("phone") ? " border-status-cancelled-fg ring-1 ring-status-cancelled-fg" : ""}`} type="tel" inputMode="tel" dir="ltr" autoComplete="off" maxLength={20} value={phone} onChange={(e) => setPhone(e.target.value)} />
              <FieldError text={err("phone")} />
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
                <span className="rounded-full bg-status-refused-bg px-3 py-1 font-semibold text-status-refused-fg">{plural(lookup.refused, N.customer.refused)}</span>
              )}
              {!looking && lookup && phoneE164 && lookup.blocked && (
                <a href={lookup.person ? `/dashboard/customers/${lookup.person}` : undefined} target="_blank" rel="noopener"
                  className="rounded-full bg-status-refused-fg px-3 py-1 font-semibold text-white" dir="auto">
                  {fill(t.backoffice.customers.blockedLine, { reason: lookup.blocked })}
                </a>
              )}
            </div>
            <label className={label}>
              {N.customer.name}{counter ? ` ${N.counter.optional}` : ""}
              <input aria-invalid={!!err("name")} data-invalid={!!err("name")} className={`${field}${err("name") ? " border-status-cancelled-fg ring-1 ring-status-cancelled-fg" : ""}`} maxLength={100} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
              <FieldError text={err("name")} />
            </label>
            <label className={label}>
              {N.customer.email}
              <input aria-invalid={!!err("email")} data-invalid={!!err("email")} className={`${field}${err("email") ? " border-status-cancelled-fg ring-1 ring-status-cancelled-fg" : ""}`} type="email" inputMode="email" dir="ltr" autoComplete="off" maxLength={254} value={email} onChange={(e) => setEmail(e.target.value)} />
              <FieldError text={err("email")} />
            </label>
          </div>
          )}

          {!counter && !edit && (
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 text-sm font-semibold">{N.customer.source}</legend>
              <div tabIndex={-1} data-invalid={!!err("source")} className={`flex flex-wrap gap-2 rounded-xl outline-none${err("source") ? " p-1 ring-2 ring-status-cancelled-fg" : ""}`}>
                {PICKABLE_SOURCES.map((s) => (
                  <button key={s} type="button" aria-pressed={source === s} onClick={() => setSource(s)} className={chip(source === s)}>{sourceLabel(s)}</button>
                ))}
              </div>
              <FieldError text={err("source")} />
            </fieldset>
          )}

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
                  <button type="button" className="min-h-11 self-start rounded-xl border border-dashed border-bo-border px-3 font-semibold" onClick={() => setAddr(NO_ADDRESS)}>+ {N.customer.newAddress}</button>
                </div>
              )}
              <div className="grid gap-3 sm:grid-cols-2">
                {areasMode ? (
                  <label className={label}>
                    {N.customer.area}
                    <select aria-invalid={!!err("area")} data-invalid={!!err("area")} className={`${field}${err("area") ? " border-status-cancelled-fg ring-1 ring-status-cancelled-fg" : ""}`} value={addr.areaId ?? ""} onChange={(e) => setAddr({ ...addr, areaId: e.target.value || null })}>
                      <option value="">{N.customer.chooseArea}</option>
                      {setup.prices!.areas.map((a) => (
                        <option key={a.id} value={a.id}>{ownerText(a.name, setup.lang, setup.lang)} · {formatPrice(a.fee)}</option>
                      ))}
                    </select>
                    <FieldError text={err("area")} />
                  </label>
                ) : (
                  <>
                    <label className={label}>
                      {N.customer.governorate}
                      <select aria-invalid={!!err("governorate")} data-invalid={!!err("governorate")} className={`${field}${err("governorate") ? " border-status-cancelled-fg ring-1 ring-status-cancelled-fg" : ""}`} value={addr.governorate} onChange={(e) => setAddr({ ...addr, governorate: e.target.value, district: "" })}>
                        <option value="">{N.customer.chooseGovernorate}</option>
                        {setup.governorates.map((g) => (
                          <option key={g.governorate} value={g.governorate}>{g.governorate} · {g.fee !== null ? formatPrice(g.fee) : N.customer.noDelivery}</option>
                        ))}
                      </select>
                      <FieldError text={err("governorate")} />
                    </label>
                    <label className={label}>
                      {N.customer.district}
                      <select aria-invalid={!!err("district")} data-invalid={!!err("district")} className={`${field}${err("district") ? " border-status-cancelled-fg ring-1 ring-status-cancelled-fg" : ""}`} value={addr.district} onChange={(e) => setAddr({ ...addr, district: e.target.value })} disabled={!addr.governorate}>
                        <option value="">{N.customer.chooseDistrict}</option>
                        {(setup.governorates.find((g) => g.governorate === addr.governorate)?.districts ?? []).map((d) => <option key={d} value={d}>{d}</option>)}
                      </select>
                      <FieldError text={err("district")} />
                    </label>
                    <label className={label}>
                      {N.customer.city}
                      <input aria-invalid={!!err("city")} data-invalid={!!err("city")} className={`${field}${err("city") ? " border-status-cancelled-fg ring-1 ring-status-cancelled-fg" : ""}`} maxLength={100} value={addr.city} onChange={(e) => setAddr({ ...addr, city: e.target.value })} />
                      <FieldError text={err("city")} />
                    </label>
                  </>
                )}
                <label className={label}>
                  {N.customer.neighbourhood}
                  <input className={field} maxLength={100} value={addr.neighbourhood} onChange={(e) => setAddr({ ...addr, neighbourhood: e.target.value })} />
                </label>
                <label className={label}>
                  {N.customer.street}
                  <input aria-invalid={!!err("street")} data-invalid={!!err("street")} className={`${field}${err("street") ? " border-status-cancelled-fg ring-1 ring-status-cancelled-fg" : ""}`} maxLength={200} value={addr.street} onChange={(e) => setAddr({ ...addr, street: e.target.value })} />
                  <FieldError text={err("street")} />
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
                <div role="alert" tabIndex={-1} data-invalid={!!err("covered")} className="flex flex-col gap-1 rounded-xl bg-status-cancelled-bg p-3 outline-none text-sm font-semibold text-status-cancelled-fg">
                  <p>{setup.carrier
                    ? fill(N.customer.notDeliveredCompany, { company: setup.carrier, place: addr.governorate })
                    : fill(N.customer.notDeliveredOwn, { place: addr.governorate })}</p>
                  {othersThere.length > 0 && <p className="font-normal">{fill(N.customer.othersDeliver, { companies: othersThere.join(", ") })}</p>}
                </div>
              )}
              {quote.covered && quote.fee !== null && (
                <p className="text-sm font-semibold">
                  {edit
                    ? fill(placeChanged ? N.edit.feeNew : N.edit.fee, { fee: quote.free ? N.bar.free : formatPrice(quote.fee) })
                    : fill(N.customer.feeLine, { fee: quote.free ? N.bar.free : formatPrice(quote.fee) })}
                </p>
              )}
            </fieldset>
          )}
        </section>
      )}

      {/* ---------- Exchange: what comes back ---------- */}
      {step === "returns" && exchange && (
        <section className="flex flex-col gap-3">
          <div className="flex flex-col gap-1 rounded-bo-card border border-bo-border bg-bo-card p-4 text-sm">
            <h2 className="font-semibold">{N.exchange.backTitle}</h2>
            <p className="text-bo-muted">{N.exchange.backHint}</p>
          </div>
          {err("returns") && <p role="alert" tabIndex={-1} data-invalid="true" className="rounded-xl bg-status-cancelled-bg p-3 text-sm font-semibold text-status-cancelled-fg outline-none">{err("returns")}</p>}
          <ul className="flex flex-col gap-2">
            {exchange.lines.map((l) => {
              const b = back[l.lineId] ?? { qty: 0, damaged: false };
              const set = (x: Partial<typeof b>) => setBack((all) => ({ ...all, [l.lineId]: { ...b, ...x } }));
              return (
                <li key={l.lineId} className={`flex flex-col gap-2 rounded-bo-card border bg-bo-card p-3 text-sm ${b.qty > 0 ? "border-bo-accent ring-2 ring-bo-accent" : "border-bo-border"}`}>
                  <div className="flex items-start gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold">{l.name}{l.option ? ` · ${l.option}` : ""}</p>
                      <p className="text-bo-muted">{formatPrice(l.unitPrice)} · {l.left > 0 ? fill(N.exchange.left, { n: l.left }) : N.exchange.none}</p>
                    </div>
                    <div className="flex items-center gap-1">
                      <button type="button" aria-label={`${N.items.less}: ${l.name}`} disabled={b.qty <= 0} onClick={() => set({ qty: b.qty - 1 })} className="h-11 w-11 rounded-xl border border-bo-border font-bold disabled:opacity-40">−</button>
                      <span className="w-7 text-center font-semibold">{b.qty}</span>
                      <button type="button" aria-label={`${N.items.more}: ${l.name}`} disabled={b.qty >= l.left} onClick={() => set({ qty: b.qty + 1 })} className="h-11 w-11 rounded-xl border border-bo-border font-bold disabled:opacity-40">+</button>
                    </div>
                  </div>
                  {b.qty > 0 && (
                    <label className="flex min-h-11 items-center gap-2">
                      <input type="checkbox" className="h-5 w-5" checked={b.damaged} onChange={(e) => set({ damaged: e.target.checked })} />
                      {N.exchange.damaged}
                    </label>
                  )}
                </li>
              );
            })}
          </ul>
          {credit > 0 && <p className="font-semibold">{fill(N.exchange.credit, { amount: formatPrice(credit) })}</p>}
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
          {err("items") && <p role="alert" tabIndex={-1} data-invalid="true" className="rounded-xl bg-status-cancelled-bg p-3 text-sm font-semibold text-status-cancelled-fg outline-none">{err("items")}</p>}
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
              {!exchange && <button type="button" className="min-h-11 px-2 font-semibold text-bo-accent underline" onClick={() => go("customer")}>{N.review.edit}</button>}
            </div>
            {edit && <p><strong>{edit.customer || "—"}</strong></p>}
            {exchange ? (
              <>
                <p><strong>{exchange.customer || N.exchange.noCustomer}</strong></p>
                <p className="text-bo-muted">{exchange.method === "pickup" ? N.review.noAddress : exchange.address}</p>
              </>
            ) : method === "dine_in" ? (
              <>
                <p className="text-base font-semibold">{fill(N.table.review, { name: table?.name ?? "" })}</p>
                <p className="text-bo-muted">{N.table.pay}</p>
              </>
            ) : (
            <>
            {!edit && <p><strong>{name.trim() || (counter ? N.counter.walkIn : "")}</strong>{phone.trim() ? <> · <span dir="ltr">{phone}</span></> : null}{email ? ` · ${email}` : ""}{source ? ` · ${sourceLabel(source)}` : ""}</p>}
            <p className="text-bo-muted">
              {method === "pickup"
                ? N.review.noAddress
                : [areasMode ? ownerText(setup.prices!.areas.find((a) => a.id === addr.areaId)?.name, setup.lang, setup.lang) : addr.governorate,
                   addr.district, addr.city, addr.neighbourhood, addr.street, addr.building, addr.floor, addr.apartment, addr.details]
                    .filter((x, i, all) => x && all.indexOf(x) === i).join(", ")}
            </p>
            </>
            )}
          </div>

          <div className="flex flex-col gap-2 rounded-bo-card border border-bo-border bg-bo-card p-4 text-sm">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-semibold">{N.review.items}</h2>
              <button type="button" className="min-h-11 px-2 font-semibold text-bo-accent underline" onClick={() => go("items")}>{N.review.edit}</button>
            </div>
            <LineList lines={lines} onQty={(k, q) => setLines(setQuantity(lines, k, q))} />
          </div>

          {exchange && exMoney && (
            <div className="flex flex-col gap-2 rounded-bo-card border border-bo-border bg-bo-card p-4 text-sm">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-semibold">{N.exchange.creditLine}</h2>
                <button type="button" className="min-h-11 px-2 font-semibold text-bo-accent underline" onClick={() => go("returns")}>{N.review.edit}</button>
              </div>
              <ul className="flex flex-col gap-1">
                {exchange.lines.filter((l) => (back[l.lineId]?.qty ?? 0) > 0).map((l) => (
                  <li key={l.lineId}>{back[l.lineId].qty} × {l.name}{l.option ? ` · ${l.option}` : ""}{back[l.lineId].damaged ? ` — ${N.exchange.damaged}` : ""}</li>
                ))}
              </ul>
              <p className="font-semibold">{fill(N.exchange.credit, { amount: formatPrice(credit) })}</p>
              {exchange.method === "delivery" && (
                <label className={label}>
                  {N.exchange.fee}
                  <input aria-invalid={!!err("exfee")} data-invalid={!!err("exfee")} className={`${field}${err("exfee") ? " border-status-cancelled-fg ring-1 ring-status-cancelled-fg" : ""}`} inputMode="decimal" dir="ltr" maxLength={8} value={exFee} onChange={(e) => setExFee(e.target.value)} />
                  <span className="font-normal text-bo-muted">{N.exchange.feeHint}</span>
                  <FieldError text={err("exfee")} />
                </label>
              )}
              <label className="flex min-h-11 items-start gap-2 font-semibold">
                <input type="checkbox" className="mt-1 size-5 accent-bo-accent" checked={noRefund} onChange={(e) => setNoRefund(e.target.checked)} />
                <span>{N.exchange.noRefund}<span className="block font-normal text-bo-muted">{N.exchange.noRefundHint}</span></span>
              </label>
              {exMoney.refund > 0 && noRefund ? (
                <p role="status" className="rounded-xl bg-bo-page p-3 font-semibold">{fill(N.exchange.kept, { amount: formatPrice(exMoney.refund) })}</p>
              ) : exMoney.refund > 0 ? (
                <p role="status" className="rounded-xl bg-bo-attention-bg p-3 font-semibold text-bo-attention-text">{fill(N.exchange.refund, { amount: formatPrice(exMoney.refund) })}</p>
              ) : exMoney.pays > 0 ? (
                <p role="status" className="rounded-xl bg-status-refused-bg p-3 font-semibold text-status-refused-fg">{fill(N.exchange.pays, { amount: formatPrice(exMoney.pays) })}</p>
              ) : (
                <p className="font-semibold">{N.exchange.even}</p>
              )}
              <p className="text-bo-muted">{fill(N.exchange.source, { number: exchange.number })}</p>
              <label className={label}>
                {N.exchange.note}
                <input className={field} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
              </label>
            </div>
          )}

          {method !== "dine_in" && !exchange && (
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
                        <input aria-invalid={!!err("fee")} data-invalid={!!err("fee")} className={`${field}${err("fee") ? " border-status-cancelled-fg ring-1 ring-status-cancelled-fg" : ""}`} inputMode="decimal" dir="ltr" maxLength={8} value={ownFee ?? listFeeText} onChange={(e) => setOwnFee(e.target.value)} />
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
                  <div className="flex flex-wrap gap-2">
                    {(canFee ? DISCOUNT_MODES : DISCOUNT_MODES.filter((m) => m !== "free")).map((m) => (
                      <button key={m} type="button" aria-pressed={discount.mode === m} onClick={() => setDiscount({ mode: m, value: "" })} className={chip(discount.mode === m)}>
                        {N.discount[m]}
                      </button>
                    ))}
                  </div>
                  {discount.mode === "free" && <p className="rounded-xl bg-bo-attention-bg p-3 text-bo-attention-text">{N.discount.freeNote}</p>}
                  {discount.mode !== "none" && discount.mode !== "free" && (
                    <label className={label}>
                      {discount.mode === "total" ? N.discount.totalLabel : discount.mode === "amount" ? N.discount.amountLabel : N.discount.percentLabel}
                      <input aria-invalid={!!err("discount")} data-invalid={!!err("discount")} className={`${field}${err("discount") ? " border-status-cancelled-fg ring-1 ring-status-cancelled-fg" : ""}`} inputMode="decimal" dir="ltr" maxLength={10} value={discount.value} onChange={(e) => setDiscount({ ...discount, value: e.target.value })} />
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
                <p className="text-bo-muted">{edit && edit.shopDiscount > 0 ? fill(N.discount.ownersOnlyKept, { amount: formatPrice(edit.shopDiscount) }) : N.discount.ownersOnly}</p>
              )}
            </div>
            {!edit && !exchange && (
            <fieldset className="flex flex-col gap-2 rounded-bo-card border border-bo-border bg-bo-card p-4 text-sm">
              <legend className="sr-only">{N.payment.title}</legend>
              <p className="font-semibold" aria-hidden>{N.payment.title}</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" aria-pressed={payment === "cod"} onClick={() => setPayment("cod")} className={chip(payment === "cod")}>
                  {counter ? N.payment.cash : method === "pickup" ? N.payment.codPickup : N.payment.cod}
                </button>
                {setup.whishOn && (
                  <button type="button" aria-pressed={payment === "whish"} onClick={() => setPayment("whish")} className={chip(payment === "whish")}>{N.payment.whish}</button>
                )}
              </div>
              {counter && payment === "cod" && (
                <div className="flex flex-col gap-2">
                  <div className="grid grid-cols-2 gap-2">
                    <label className={label}>
                      {N.counter.received}
                      <input aria-invalid={!!err("cash")} data-invalid={!!err("cash")} className={`${field}${err("cash") ? " border-status-cancelled-fg ring-1 ring-status-cancelled-fg" : ""}`} inputMode="decimal" dir="ltr" maxLength={10} value={recUsd} onChange={(e) => setRecUsd(e.target.value)} />
                    </label>
                    {setup.lbpRate && (
                      <label className={label}>
                        {N.counter.receivedLbp}
                        <input className={`${field}${err("cash") ? " border-status-cancelled-fg ring-1 ring-status-cancelled-fg" : ""}`} inputMode="numeric" dir="ltr" maxLength={14} value={recLbp} onChange={(e) => setRecLbp(e.target.value)} />
                      </label>
                    )}
                  </div>
                  <FieldError text={err("cash")} />
                  {cash.change !== null ? (
                    <p className="text-base font-bold">
                      {fill(N.counter.change, { usd: cash.changeLbp !== null
                        ? fill(N.counter.changeLbp, { usd: formatPrice(cash.change), lbp: formatLbp(cash.changeLbp) })
                        : formatPrice(cash.change) })}
                    </p>
                  ) : cash.missing > 0 && !err("cash") ? (
                    <p className="font-semibold text-status-cancelled-fg">{fill(N.counter.missing, { amount: formatPrice(cash.missing) })}</p>
                  ) : (
                    <p className="text-bo-muted">{N.counter.exact}</p>
                  )}
                </div>
              )}
            </fieldset>
            )}
            <label className={`${label} rounded-bo-card border border-bo-border bg-bo-card p-4`}>
              {N.notes}
              <textarea className={`${field} min-h-20 py-2`} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />
            </label>
          </div>
          )}

          {edit && (
            <div className="flex flex-col gap-2 rounded-bo-card border border-bo-border bg-bo-card p-4 text-sm">
              <p className="text-bo-muted">{fill(N.edit.before, { total: formatPrice(edit.total) })} → <strong className="text-bo-ink">{formatPrice(shopTotal)}</strong></p>
              {money && money.owes > 0 && (
                <p role="status" className="rounded-xl bg-status-refused-bg p-3 font-semibold text-status-refused-fg">
                  {fill(N.edit.owes, { amount: formatPrice(whishOwed ? whishOwed.amount : money.owes), paid: formatPrice(sumMoney([shopTotal, -money.owes])) })}
                  {whishOwed && whishOwed.cashFee > 0 && <span className="block font-normal">{fill(t.backoffice.live.money.whishCashFee, { fee: formatPrice(whishOwed.cashFee) })}</span>}
                </p>
              )}
              {money && money.refund > 0 && (
                <p role="status" className="rounded-xl bg-bo-attention-bg p-3 font-semibold text-bo-attention-text">{fill(N.edit.refund, { amount: formatPrice(money.refund) })}</p>
              )}
              {money && money.owes === 0 && money.refund === 0 && <p className="font-semibold">{N.edit.paidSame}</p>}
              {edit.reward && <p className="text-bo-muted">{fill(N.edit.reward, { label: edit.reward })}</p>}
              <label className={label}>
                {N.edit.note}
                <input className={field} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
              </label>
            </div>
          )}

          {!edit && !exchange && method !== "dine_in" && belowMinimum(setup.minOrder, items) && (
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
          {exMoney && credit > 0 && <div className="flex gap-1"><dt className="text-bo-muted">{N.exchange.creditLine}</dt><dd className="font-semibold">−{formatPrice(credit)}</dd></div>}
          {!exchange && disc.amount > 0 && <div className="flex gap-1"><dt className="text-bo-muted">{N.bar.discount}</dt><dd className="font-semibold">−{formatPrice(disc.amount)}</dd></div>}
          {raise > 0 && <div className="flex gap-1"><dt className="text-bo-muted">{N.bar.added}</dt><dd className="font-semibold">+{formatPrice(raise)}</dd></div>}
          {method === "delivery" && !exchange && (
            <div className="flex gap-1"><dt className="text-bo-muted">{N.bar.delivery}</dt><dd className="font-semibold">{fee === null ? N.bar.choosePlace : fee === 0 ? N.bar.free : formatPrice(fee)}</dd></div>
          )}
          <div className="ms-auto flex gap-1 text-base"><dt className="font-semibold">{N.bar.total}</dt><dd className="font-bold">{formatPrice(total)}</dd></div>
        </dl>
        <div className="mt-2 flex gap-2">
          {stepIndex > 0 && (
            <button type="button" onClick={() => go(steps[stepIndex - 1])} className="min-h-12 rounded-xl border border-bo-border px-5 font-semibold">{N.prev}</button>
          )}
          {step === "review" ? (
            <button type="button" onClick={save} disabled={saving} className="min-h-12 flex-1 rounded-xl bg-bo-accent px-5 font-semibold text-white disabled:opacity-50">
              {saving ? N.review.saving : exchange ? N.exchange.save : edit ? N.edit.save : method === "dine_in" ? N.table.save : counter ? N.counter.save : N.review.save}
            </button>
          ) : (
            <button type="button" onClick={() => go(steps[stepIndex + 1])} className="min-h-12 flex-1 rounded-xl bg-bo-accent px-5 font-semibold text-white">{N.next}</button>
          )}
        </div>
      </div>

      {done && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div role="dialog" aria-modal="true" aria-labelledby="counter-done" className="flex w-full max-w-md flex-col gap-4 rounded-2xl bg-bo-card p-6 text-center">
            <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-bo-accent text-2xl text-white" aria-hidden>✓</span>
            <h2 id="counter-done" className="font-bo-heading text-xl font-semibold">{fill(N.counter.doneTitle, { number: done.number })}</h2>
            <p className="text-2xl font-bold">{formatPrice(total)}</p>
            {payment === "cod" && cash.change !== null && cash.change > 0 && (
              <p className="text-lg font-bold">
                {fill(N.counter.change, { usd: cash.changeLbp !== null
                  ? fill(N.counter.changeLbp, { usd: formatPrice(cash.change), lbp: formatLbp(cash.changeLbp) })
                  : formatPrice(cash.change) })}
              </p>
            )}
            {setup.restaurant && <p className="text-sm text-bo-muted">{N.counter.doneKitchen}</p>}
            <PrintButton href={`/dashboard/kitchen/receipt/${done.id}`} label={N.counter.printReceipt}
              className="min-h-12 rounded-xl border border-bo-border px-5 font-semibold" />
            <button type="button" autoFocus onClick={() => onSaved(true)} className="min-h-12 rounded-xl bg-bo-accent px-5 font-semibold text-white">{N.counter.newSale}</button>
            <Link href={`/dashboard/live?open=${done.id}`} onClick={() => onSaved(false)} className="inline-flex min-h-11 items-center justify-center text-sm font-semibold text-bo-accent underline underline-offset-4">
              {N.counter.openLive}
            </Link>
          </div>
        </div>
      )}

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
