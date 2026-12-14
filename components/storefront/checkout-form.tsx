"use client";

import { formatLebanesePhone } from "@/lib/phone";
import { waLink } from "@/lib/whatsapp";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { startTransition, useActionState, useEffect, useState } from "react";
import { placeOrderAction, type CheckoutState } from "@/app/[slug]/checkout/actions";
import { keyOf, useCart } from "@/lib/cart/cart";
import { readOrderType, saveOrderType, type OrderType } from "@/lib/restaurant/order-type";
import { etaText, type PrepRange, type SlotDay } from "@/lib/restaurant/slots";
import { areaDelivery, freeDeliveryHint, orderMinimum, readArea, saveArea, type ShopArea } from "@/lib/storefront/areas";
import type { Pin } from "@/lib/maps/config";
import { MapPin } from "./map-pin";
import { paymentHint, paymentText } from "@/lib/checkout/payment";
import { formatPrice, sumMoney } from "@/lib/format";
import { customerSplit, taxedDelivery } from "@/lib/orders/whish-split";
import { fill, t } from "@/lib/i18n";
import { normalizeLebanesePhone } from "@/lib/phone";
import { checkoutBlock } from "@/lib/storefront/ordering";
import { dayChoices } from "@/lib/checkout/days";
import { ownerText, type Lang } from "@/lib/i18n/owner-text";
import type { DeliveryArea, StoreShop } from "@/lib/storefront/types";
import { cartTva, OrderTotals } from "./cart-view";
import { TypeNotice, useOrderTypeGuard } from "./order-type-guard";
import { shopHref } from "@/lib/storefront/shop-url";
import { Honeypot } from "./honeypot";
import { PageLoading } from "@/components/storefront/page-loading";
import { CheckoutRewards, type CheckoutLoyalty } from "./checkout-rewards";
import { allocateDiscount, freeLineIn, rewardAmount, rewardBlock, rewardTitle } from "@/lib/loyalty/reward";
import type { MyAddress } from "@/lib/storefront/my-orders";
import { addressLines } from "@/lib/orders/address";
import { SignOutButton } from "./my-bits";
import { DishSheet } from "./menu/dish-sheet";
import type { StoreMenu } from "@/lib/restaurant/choices";
import type { StoreProduct } from "@/lib/storefront/types";
import type { RewardOption } from "@/lib/loyalty/reward";

const initialState: CheckoutState = { error: null };

type Field = "area" | "name" | "phone" | "governorate" | "district" | "city" | "street" | "policy" | "day" | "giftMessage" | "table" | "slot";

/** Restaurant mode at checkout (null for other shops). Worked out on the server. */
export type CheckoutRestaurant = {
  types: OrderType[]; // delivery / pickup / dine-in the shop offers
  timing: boolean; // "As soon as possible" / time slots instead of "delivery day"
  asap: boolean; // ASAP possible now (open)
  slots: SlotDay[]; // "order for later" (empty = not offered)
  prep: PrepRange | null; // prep min–max + busy (etaText adds the area's minutes)
  address: string | null; // pickup card
  mapsUrl: string | null;
  closedText: string | null; // closed and nothing can be ordered
};
type FieldErrors = Partial<Record<Field, string>>;

const inputClass =
  "w-full rounded-xl border border-sf-border bg-sf-surface px-4 py-3 text-base outline-none focus:border-sf-accent focus:ring-2 focus:ring-sf-accent/25";

export function CheckoutForm({
  shop,
  areas,
  formToken,
  language,
  restaurant = null,
  shopAreas = [],
  exemptIds = [],
  loyalty = null,
  account = null,
  rewardDishes = null,
}: {
  shop: StoreShop;
  areas: DeliveryArea[];
  formToken: string;
  language: Lang;
  restaurant?: CheckoutRestaurant | null;
  shopAreas?: ShopArea[]; // own delivery areas (Settings → Delivery → My own areas)
  exemptIds?: string[]; // TVA-exempt items (for the TVA line; place_order decides)
  /** Loyalty (Step 10b++): this phone's rewards (My orders link) or the "open your link" box. */
  loyalty?: CheckoutLoyalty | null;
  /** Signed in to My account on this device: its email (sent with the order) + saved addresses. */
  account?: { email: string; addresses: MyAddress[]; contact?: { name: string; phone: string } | null } | null;
  /** Free item rewards: the items (+ what their popup needs), so "Add free <item>" opens a popup here. */
  rewardDishes?: { products: StoreProduct[]; menu: StoreMenu } | null;
}) {
  const slug = shop.slug;
  const { items, hydrated, subtotal, applyStockProblems, applyPriceChanges, setQuantity, remove, clear } = useCart(slug);
  const [state, formAction, pending] = useActionState(placeOrderAction, initialState);
  const router = useRouter();
  // Order saved: empty this shop's cart, then the order page (no second order with the same items).
  const placed = state.placed ?? null;
  useEffect(() => {
    if (!placed) return;
    clear();
    router.replace(placed);
  }, [placed, clear, router]);

  // Controlled fields, so nothing is lost if the server returns an error.
  // Signed in: the name + phone of this email's latest order (still editable).
  const [name, setName] = useState(account?.contact?.name ?? "");
  const [phone, setPhone] = useState(account?.contact?.phone ?? "");
  const [email, setEmail] = useState("");
  // Restaurant: starts from the Delivery / Pickup / Dine-in switch on the menu (this browser).
  const [method, setMethodState] = useState<OrderType>(() =>
    restaurant ? readOrderType(slug, restaurant.types) ?? "delivery" : shop.deliveryOn ? "delivery" : "pickup",
  );
  // "Available for": lines the chosen type can't have leave the cart (with a note).
  const guard = useOrderTypeGuard(slug);
  const setMethod = (m: OrderType) => {
    setMethodState(m);
    if (restaurant) saveOrderType(slug, m);
    void guard.check(m);
  };
  const guardCheck = guard.check;
  useEffect(() => {
    // The remembered type, once the cart is read.
    if (hydrated) void guardCheck(method);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the cart is ready
  }, [hydrated]);
  const [table, setTable] = useState("");
  // Whish (Step 11 A2): only when the shop turned it on, never for dine-in.
  const [payChoice, setPayChoice] = useState<"cod" | "whish">("cod");
  const whishHere = shop.whish !== null && method !== "dine_in";
  const payment = whishHere ? payChoice : "cod";
  // Own delivery areas + building / floor / apartment + optional map pin.
  const ownAreas = shop.deliveryMode === "areas";
  const [areaId, setAreaIdState] = useState<string | null>(() => (ownAreas ? readArea(slug, shopAreas) : null));
  const setAreaId = (id: string) => {
    setAreaIdState(id);
    saveArea(slug, shopAreas.find((a) => a.id === id) ?? { id });
  };
  const [building, setBuilding] = useState("");
  // My account: a saved address fills the form (the customer can still change anything).
  const fillAddress = (a: MyAddress) => {
    if (ownAreas) {
      const hit = shopAreas.find((x) => x.id === a.area_id);
      if (hit) setAreaId(hit.id);
    } else {
      if (a.governorate && areas.some((x) => x.governorate === a.governorate && x.fee !== null)) {
        setGovernorate(a.governorate);
        setDistrict(a.district ?? "");
      }
      setCity(a.city ?? "");
      setNeighbourhood(a.neighbourhood ?? "");
      setLandmark(a.landmark ?? "");
    }
    setStreet(a.street ?? "");
    setBuilding(a.building ?? "");
    setFloor(a.floor ?? "");
    setApartment(a.apartment ?? "");
    setDetails(a.details ?? "");
  };
  const [floor, setFloor] = useState("");
  const [apartment, setApartment] = useState("");
  const [pin, setPin] = useState<Pin | null>(null);
  const [later, setLater] = useState(() => !!restaurant && !restaurant.asap);
  const [slotDay, setSlotDay] = useState(() => restaurant?.slots[0]?.day ?? "");
  const [slotTime, setSlotTime] = useState("");
  const [governorate, setGovernorate] = useState("");
  const [district, setDistrict] = useState("");
  const [city, setCity] = useState("");
  const [neighbourhood, setNeighbourhood] = useState("");
  const [street, setStreet] = useState("");
  const [details, setDetails] = useState("");
  const [notes, setNotes] = useState("");
  const [policy, setPolicy] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [cartFixed, setCartFixed] = useState(false);
  // Step 10.1: gift + day options (each only when the shop turned it on)
  const [giftWrap, setGiftWrap] = useState(false);
  const [giftMessage, setGiftMessage] = useState("");
  const [landmark, setLandmark] = useState("");
  const [days] = useState(() => (shop.dayChoiceOn ? dayChoices({ maxAhead: shop.dayMaxAhead, todayUntil: shop.dayTodayUntil }) : []));
  const [day, setDay] = useState("");
  // One reward per order (null = keep my rewards for later).
  const [rewardKey, setRewardKey] = useState<string | null>(null);
  const [addingFree, setAddingFree] = useState<RewardOption | null>(null);
  // The piece "Add free <item>" put in the cart: it leaves again when the customer keeps the reward for
  // later (or picks another one), so it is never charged by mistake.
  const [freeAdded, setFreeAdded] = useState<{ reward: string; line: string } | null>(null);
  const chooseReward = (key: string | null) => {
    if (freeAdded && key !== freeAdded.reward) {
      const line = items.find((i) => keyOf(i) === freeAdded.line);
      if (line) {
        if (line.quantity > 1) setQuantity(freeAdded.line, line.quantity - 1);
        else remove(freeAdded.line);
      }
      setFreeAdded(null);
    }
    setRewardKey(key);
  };
  const [now] = useState(() => Date.now());

  // Restaurant timing replaces the "delivery day" choice.
  const useSlots = !!restaurant && restaurant.timing && restaurant.slots.length > 0;
  const showDay = shop.dayChoiceOn && !restaurant?.timing;
  const slotsOfDay = restaurant?.slots.find((d) => d.day === slotDay)?.times ?? [];

  if (!hydrated) {
    return <PageLoading />;
  }
  if (placed) {
    return <PageLoading />;
  }

  if (items.length === 0) {
    return (
      <div className="flex flex-col items-center gap-4 py-16 text-center">
        <p className="text-sf-muted">{cartFixed ? t.checkout.cartFixed : t.cart.empty}</p>
        <Link href={shopHref(shop.base)} className="rounded-full bg-sf-accent px-6 py-3 font-semibold text-sf-on-accent">
          {t.cart.continueShopping}
        </Link>
      </div>
    );
  }

  // The chosen reward (an estimate; place_order decides). The minimum stays BEFORE it; free delivery counts the items AFTER it (= place_order).
  const rewardLines = items.map((i) => ({ productId: i.productId, variantId: i.variantId, unitPrice: i.unitPrice, hasAddons: (i.choices?.addons?.length ?? 0) > 0 }));
  const chosen = loyalty?.linked ? [...loyalty.ready, ...loyalty.pointsRewards].find((o) => o.key === rewardKey) ?? null : null;
  const chosenLine = chosen?.kind === "free_item" ? freeLineIn(chosen, rewardLines) : null;
  const chosenFree = chosenLine?.amount ?? null;
  const usable = chosen && loyalty?.linked && !rewardBlock(chosen, { method, useTypes: loyalty.useTypes, base: subtotal, points: loyalty.points, freeUnit: chosenFree }) ? chosen : null;
  const rewardOff = usable ? rewardAmount(usable.kind, usable.value, subtotal, chosenFree) : 0;
  const reward = usable ? { label: rewardTitle(usable), amount: rewardOff } : null;
  // Each line after its share of the reward (TVA is worked out after it, like the database).
  const freeIndex = usable?.kind === "free_item" && chosenLine ? chosenLine.index : -1;
  const shares = rewardOff > 0 ? allocateDiscount(items.map((i) => i.unitPrice * i.quantity), rewardOff, freeIndex >= 0 ? { index: freeIndex, share: rewardOff } : null) : null;
  const taxLines = shares ? items.map((i, n) => ({ ...i, unitPrice: i.unitPrice * i.quantity - shares[n], quantity: 1 })) : items;
  const afterReward = sumMoney([subtotal, -rewardOff]);
  // A free item shows as FREE on its own line (the summary's subtotal is then after it, no minus line).
  const freeLine = usable?.kind === "free_item" && freeIndex >= 0 ? { index: freeIndex, off: rewardOff } : null;

  // Delivery fee estimate (the database decides the real one).
  const area = areas.find((a) => a.governorate === governorate);
  const ownArea = ownAreas ? shopAreas.find((a) => a.id === areaId) ?? null : null;
  const shopFreeOver = shop.freeDeliveryOn ? shop.freeDeliveryAbove : null;
  const freeDelivery = method === "delivery" && (ownArea ? areaDelivery(shop, ownArea, afterReward).free : !ownAreas && shopFreeOver !== null && afterReward >= shopFreeOver);
  const freeHint = freeDeliveryHint(shop, { method, ownAreas, area: ownArea, subtotal: afterReward });
  // Before an area / governorate is chosen: say what to do, not "Calculated at checkout".
  const deliveryPending = ownAreas ? t.cart.chooseArea : t.cart.chooseGovernorate;
  // ONE wait-time text (etaText): prep + busy (+ the chosen area's minutes for delivery).
  const eta = restaurant ? etaText(restaurant.prep, method, ownArea?.extraMinutes ?? 0) : null;
  // Shown once: in "As soon as possible" when there's a When choice, otherwise under the order type.
  const etaHere = !useSlots;
  const deliveryFee =
    method !== "delivery" ? 0 : freeDelivery ? 0 : ownAreas ? (ownArea ? ownArea.fee : null) : area && area.fee !== null ? area.fee : null;
  const minimum = method === "delivery" ? orderMinimum(shop.minOrder, ownArea) : shop.minOrder;

  // Ids + quantities + the price the customer SEES. The database looks up
  // the real prices and refuses the order if one of them changed.
  const cartPayload = JSON.stringify(
    items.map((i) => ({ productId: i.productId, variantId: i.variantId, quantity: i.quantity, unitPrice: i.unitPrice, ...(i.choices ? { choices: i.choices, key: keyOf(i) } : {}) })),
  );

  function validate(e: React.FormEvent<HTMLFormElement>) {
    const errors: FieldErrors = {};
    if (!name.trim()) errors.name = t.checkout.errors.name;
    if (!normalizeLebanesePhone(phone)) errors.phone = t.checkout.errors.phone;
    if (method === "delivery" && ownAreas) {
      if (!ownArea) errors.area = t.checkout.errors.area;
      if (!street.trim()) errors.street = t.checkout.errors.street;
    } else if (method === "delivery") {
      if (!governorate) errors.governorate = t.checkout.errors.governorate;
      if (!district) errors.district = t.checkout.errors.district;
      if (!city.trim()) errors.city = t.checkout.errors.city;
      if (!street.trim()) errors.street = t.checkout.errors.street;
    }
    if (shop.policyOn && !policy) errors.policy = t.checkout.errors.policy;
    if (method === "dine_in" && !/^[A-Za-z0-9]{1,20}$/.test(table.trim())) errors.table = t.checkout.orderErrors.table_number;
    if (useSlots && later && !slotTime) errors.slot = t.checkout.errors.slot;
    if (showDay && !day) errors.day = method === "pickup" ? t.checkout.errors.pickupDay : t.checkout.errors.deliveryDay;
    if (giftMessage.trim().length > 140) errors.giftMessage = t.checkout.errors.giftMessage;
    setFieldErrors(errors);
    // We send the form ourselves (not <form action>): React then does NOT
    // reset the tick boxes / day choice when the server answers with an
    // error, so what the customer sees is what gets sent next time.
    e.preventDefault();
    if (Object.keys(errors).length > 0) return; // stop before sending
    setCartFixed(false);
    const data = new FormData(e.currentTarget);
    startTransition(() => formAction(data));
  }

  const stockProblems = state.stockProblems ?? [];
  const priceChanges = state.priceChanges ?? [];
  // Closed shop or below the minimum: no "Place order" (the database checks too).
  // Restaurant picks are ordered from Part C on (place_order checks them).
  const blocked = restaurant?.closedText ?? checkoutBlock(shop, subtotal, minimum);
  const giftLabel = ownerText(shop.giftWrapLabel, "en", shop.defaultLanguage) || t.checkout.giftWrapDefault;
  const extras = shop.giftWrapOn && giftWrap ? [{ label: giftLabel, amount: shop.giftWrapPrice }] : [];
  // Whish = items only (delivery company shops): the delivery fee goes to the driver in cash.
  const courierKeeps = payment === "whish" && method === "delivery" && !!shop.whish?.itemsOnly;
  // TVA estimate: lines + delivery (if taxed — never the courier's fee) + gift wrap — place_order decides.
  const tva = cartTva(shop, taxLines, { exemptIds, delivery: taxedDelivery(deliveryFee ?? 0, courierKeeps), fees: extras.map((x) => x.amount) });
  // "On Whish $14" + "Cash to the driver $4": never one total that mixes the two.
  const split = courierKeeps && deliveryFee !== null
    ? customerSplit(sumMoney([afterReward, deliveryFee, ...extras.map((x) => x.amount), tva?.added ?? 0]), deliveryFee)
    : null;
  const whishItems = sumMoney([afterReward, ...extras.map((x) => x.amount), tva?.added ?? 0]);

  return (
    <>
    <form onSubmit={validate} noValidate className="flex flex-col gap-6">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="cart" value={cartPayload} />
      <input type="hidden" name="form_token" value={formToken} />
      {/* The language the customer is reading the shop in (saved on the order). */}
      <input type="hidden" name="language" value={language} />
      {usable && <input type="hidden" name="reward" value={JSON.stringify(usable.pick)} />}

      {/* Honeypot: hidden from people, tempting for bots. Must stay empty. */}
      <Honeypot />

      {/* ---- Your details ---- */}
      <section className="flex flex-col gap-4">
        <h2 className="text-lg font-semibold">{t.checkout.yourDetails}</h2>
        <Field id="name" label={t.checkout.name} error={fieldErrors.name}>
          <input id="name" name="name" autoComplete="name" required maxLength={100}
            value={name} onChange={(e) => setName(e.target.value)}
            className={inputClass} aria-invalid={!!fieldErrors.name} />
        </Field>
        <Field id="phone" label={t.checkout.phone} hint={t.checkout.phoneHint} error={fieldErrors.phone}>
          <input id="phone" name="phone" type="tel" inputMode="tel" autoComplete="tel" required maxLength={20}
            value={phone} onChange={(e) => setPhone(e.target.value)}
            onBlur={() => {
              const n = normalizeLebanesePhone(phone);
              if (n) setPhone(n); // show the cleaned-up +961 number
            }}
            className={inputClass} aria-invalid={!!fieldErrors.phone} />
        </Field>
        {account ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sf-border bg-sf-surface px-4 py-3 text-sm">
            <span dir="ltr" className="min-w-0 font-semibold">{fill(t.account.signedInAs, { email: account.email })}</span>
            <SignOutButton slug={slug} label={t.account.notYou} className="min-h-11 text-sm font-medium text-sf-accent-text underline underline-offset-4" />
            <input type="hidden" name="email" value={account.email} />
          </div>
        ) : (
          <Field id="email" label={t.checkout.email} hint={t.checkout.emailHint}>
            <input id="email" name="email" type="email" inputMode="email" autoComplete="email" maxLength={254} dir="ltr"
              value={email} onChange={(e) => setEmail(e.target.value)} className={inputClass} />
          </Field>
        )}
      </section>

      {/* ---- Pickup, delivery or dine-in ---- */}
      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">{t.checkout.howToGet}</h2>
        <div className={`grid gap-2 ${restaurant && restaurant.types.length > 2 ? "sm:grid-cols-3" : "sm:grid-cols-2"}`}>
          {restaurant?.types.includes("dine_in") && (
            <Choice name="method" value="dine_in" checked={method === "dine_in"}
              onChange={() => setMethod("dine_in")} title={t.checkout.dineIn} hint={t.checkout.dineInHint} />
          )}
          {shop.deliveryOn && (
            <Choice name="method" value="delivery" checked={method === "delivery"}
              onChange={() => setMethod("delivery")} title={t.checkout.delivery} hint={t.checkout.deliveryHint} />
          )}
          {shop.pickupOn && (
            <Choice name="method" value="pickup" checked={method === "pickup"}
              onChange={() => setMethod("pickup")} title={t.checkout.pickup} hint={t.checkout.pickupHint} />
          )}
        </div>
        <TypeNotice text={guard.notice} onClose={guard.clearNotice} />
        {!shop.deliveryOn && <p className="text-sm text-sf-muted">{t.checkout.deliveryNotAvailable}</p>}
        {/* The shop's general delivery text ("2–3 working days") doesn't fit own areas / restaurants: they show the wait time. */}
        {method === "delivery" && shop.deliveryNote && !ownAreas && !restaurant && <p className="text-sm text-sf-muted">{shop.deliveryNote}</p>}
        {method === "delivery" && restaurant && eta && etaHere && <p role="status" className="text-sm font-semibold text-sf-text">{eta}</p>}
        {method === "pickup" && shop.pickupNote && <p className="text-sm text-sf-muted">{shop.pickupNote}</p>}
        {method === "pickup" && restaurant && (restaurant.address || eta || restaurant.mapsUrl) && (
          <div className="flex flex-col gap-1 rounded-2xl border border-sf-border bg-sf-surface p-4 text-sm">
            <p className="font-semibold">{t.checkout.pickupFrom}</p>
            {restaurant.address && <p className="whitespace-pre-line">{restaurant.address}</p>}
            {eta && etaHere && <p className="text-sf-muted">{eta}</p>}
            {restaurant.mapsUrl && (
              <a href={restaurant.mapsUrl} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center font-semibold text-sf-accent-text underline underline-offset-4">
                {t.checkout.directions}
              </a>
            )}
          </div>
        )}
        {method === "dine_in" && (
          <Field id="table" label={t.checkout.table} hint={t.checkout.tableHint} error={fieldErrors.table}>
            <input id="table" name="table" maxLength={20} autoComplete="off" inputMode="text"
              value={table} onChange={(e) => setTable(e.target.value.replace(/[^A-Za-z0-9]/g, ""))}
              className={`${inputClass} max-w-40 uppercase`} aria-invalid={!!fieldErrors.table} />
          </Field>
        )}
      </section>

      {/* ---- When (Restaurant: as soon as possible / order for later) ---- */}
      {useSlots && restaurant && (
        <section className="flex flex-col gap-3">
          <h2 className="text-lg font-semibold">{t.checkout.whenTitle}</h2>
          <div className="grid gap-2 sm:grid-cols-2">
            {restaurant.asap && (
              <Choice name="when" value="asap" checked={!later} onChange={() => setLater(false)} title={t.checkout.asap} hint={eta ?? ""} />
            )}
            <Choice name="when" value="later" checked={later} onChange={() => setLater(true)} title={t.checkout.schedule} hint={t.checkout.scheduleHint} />
          </div>
          {later && (
            <fieldset className="flex flex-col gap-3">
              <legend className="sr-only">{t.checkout.schedule}</legend>
              <div role="group" aria-label={t.checkout.chooseDay} className="sf-scroller -mx-4 flex gap-2 overflow-x-auto px-4">
                {restaurant.slots.map((d) => (
                  <button key={d.day} type="button" aria-pressed={slotDay === d.day} onClick={() => { setSlotDay(d.day); setSlotTime(""); }}
                    className={`inline-flex min-h-11 shrink-0 items-center rounded-full border px-4 text-sm font-semibold ${slotDay === d.day ? "border-sf-accent bg-sf-accent text-sf-on-accent" : "border-sf-border bg-sf-surface"}`}>
                    {d.label}
                  </button>
                ))}
              </div>
              <div role="radiogroup" aria-label={t.checkout.chooseTime} className="grid grid-cols-3 gap-2 sm:grid-cols-5">
                {slotsOfDay.map((x) => (
                  <label key={x.value}
                    className={`flex min-h-11 items-center justify-center rounded-xl border text-sm font-semibold ${x.full ? "cursor-not-allowed border-sf-border bg-sf-bg text-sf-muted line-through" : slotTime === x.value ? "cursor-pointer border-sf-accent bg-sf-accent text-sf-on-accent" : "cursor-pointer border-sf-border bg-sf-surface"}`}>
                    <input type="radio" name="slot_pick" value={x.value} checked={slotTime === x.value} disabled={x.full}
                      onChange={() => setSlotTime(x.value)} className="sr-only" />
                    {x.label}
                    {x.full && <span className="sr-only"> {t.checkout.slotFull}</span>}
                  </label>
                ))}
              </div>
              {fieldErrors.slot && <p className="text-sm w-fit rounded-md bg-red-50 px-2 py-0.5 text-red-800">{fieldErrors.slot}</p>}
              <input type="hidden" name="slot_day" value={slotTime ? slotDay : ""} />
              <input type="hidden" name="slot_time" value={slotTime} />
            </fieldset>
          )}
        </section>
      )}

      {method === "delivery" && account && account.addresses.length > 0 && (
        <section className="flex flex-col gap-2">
          <h2 className="text-lg font-semibold">{t.checkout.savedAddresses}</h2>
          <p className="text-sm text-sf-muted">{t.checkout.savedAddressesHint}</p>
          <div className="grid gap-2 sm:grid-cols-2">
            {account.addresses.map((a) => (
              <button key={a.id} type="button" onClick={() => fillAddress(a)}
                className="flex min-h-11 flex-col items-start rounded-xl border border-sf-border bg-sf-surface px-4 py-3 text-start text-sm">
                <span className="font-semibold">{a.label ?? addressLines(a, t.backoffice.restaurant.kitchen.floor)[0]}</span>
                <span className="text-sf-muted">{addressLines(a, t.backoffice.restaurant.kitchen.floor).slice(a.label ? 0 : 1).join(" · ")}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      {method === "delivery" && ownAreas && (
        <section className="flex flex-col gap-4">
          <fieldset className="flex min-w-0 flex-col gap-2">
            <legend className="mb-1 text-lg font-semibold">{t.checkout.areas.title}</legend>
            {shopAreas.length === 0 ? (
              <p className="sf-notice">{t.checkout.areas.none}</p>
            ) : (
              <div className="grid gap-2 sm:grid-cols-2">
                {shopAreas.map((a) => {
                  const facts = [
                    a.fee === 0 ? t.cart.free : formatPrice(a.fee),
                    a.freeOver !== null ? fill(t.checkout.areas.freeOver, { amount: formatPrice(a.freeOver) }) : null,
                    a.minOrder !== null ? fill(t.checkout.areas.min, { amount: formatPrice(a.minOrder) }) : null,
                    a.extraMinutes > 0 ? fill(t.checkout.areas.extra, { n: a.extraMinutes }) : null,
                  ].filter(Boolean).join(" · ");
                  return (
                    <Choice key={a.id} name="area_id" value={a.id} checked={areaId === a.id} onChange={() => setAreaId(a.id)}
                      title={ownerText(a.name, language, shop.defaultLanguage)} hint={facts} />
                  );
                })}
              </div>
            )}
            {fieldErrors.area && <p className="text-sm w-fit rounded-md bg-red-50 px-2 py-0.5 text-red-800">{fieldErrors.area}</p>}
            {shop.areasWhatsappOn && shop.whatsappNumber && (
              <a href={waLink(shop.whatsappNumber, t.checkout.areas.askText)}
                target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center text-sm font-semibold text-sf-accent-text underline underline-offset-4">
                {t.checkout.areas.notListed}
              </a>
            )}
          </fieldset>
          <h2 className="text-lg font-semibold">{t.checkout.address}</h2>
          <Field id="street" label={t.checkout.areas.street} error={fieldErrors.street}>
            <input id="street" name="street" autoComplete="address-line1" maxLength={200}
              value={street} onChange={(e) => setStreet(e.target.value)}
              className={inputClass} aria-invalid={!!fieldErrors.street} />
          </Field>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
            <Field id="building" label={t.checkout.areas.building}>
              <input id="building" name="building" maxLength={60} value={building} onChange={(e) => setBuilding(e.target.value)} className={inputClass} />
            </Field>
            <Field id="floor" label={t.checkout.areas.floor}>
              <input id="floor" name="floor" maxLength={30} value={floor} onChange={(e) => setFloor(e.target.value)} className={inputClass} />
            </Field>
            <Field id="apartment" label={t.checkout.areas.apartment}>
              <input id="apartment" name="apartment" maxLength={30} value={apartment} onChange={(e) => setApartment(e.target.value)} className={inputClass} />
            </Field>
          </div>
          <Field id="details" label={t.checkout.areas.landmark} hint={t.checkout.landmarkHint}>
            <textarea id="details" name="details" maxLength={500} rows={2}
              value={details} onChange={(e) => setDetails(e.target.value)} className={inputClass} />
          </Field>
          <input type="hidden" name="area_id" value={areaId ?? ""} />
        </section>
      )}

      {method === "delivery" && (
        <section className="flex flex-col gap-2">
          <h2 className="text-base font-semibold">{t.checkout.map.title}</h2>
          <p className="text-sm text-sf-muted">{t.checkout.map.optional}</p>
          <MapPin value={pin} onChange={setPin} />
          <input type="hidden" name="lat" value={pin ? String(pin.lat) : ""} />
          <input type="hidden" name="lng" value={pin ? String(pin.lng) : ""} />
        </section>
      )}

      {method === "delivery" && !ownAreas && (
        <section className="flex flex-col gap-4">
          <h2 className="text-lg font-semibold">{t.checkout.address}</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="governorate" label={t.checkout.governorate} error={fieldErrors.governorate}>
              <select id="governorate" name="governorate" value={governorate}
                onChange={(e) => { setGovernorate(e.target.value); setDistrict(""); }}
                className={inputClass} aria-invalid={!!fieldErrors.governorate}>
                <option value="">{t.checkout.chooseGovernorate}</option>
                {areas.map((a) => (
                  <option key={a.governorate} value={a.governorate} disabled={a.fee === null}>
                    {a.fee === null ? fill(t.checkout.notDelivered, { name: a.governorate }) : a.governorate}
                  </option>
                ))}
              </select>
            </Field>
            <Field id="district" label={t.checkout.district} error={fieldErrors.district}>
              <select id="district" name="district" value={district} disabled={!area}
                onChange={(e) => setDistrict(e.target.value)}
                className={inputClass} aria-invalid={!!fieldErrors.district}>
                <option value="">{t.checkout.chooseDistrict}</option>
                {(area?.districts ?? []).map((d) => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </select>
            </Field>
          </div>
          <Field id="city" label={t.checkout.city} hint={t.checkout.cityHint} error={fieldErrors.city}>
            <input id="city" name="city" autoComplete="address-level2" maxLength={100}
              value={city} onChange={(e) => setCity(e.target.value)}
              className={inputClass} aria-invalid={!!fieldErrors.city} />
          </Field>
          <Field id="neighbourhood" label={t.checkout.neighbourhood}>
            <input id="neighbourhood" name="neighbourhood" maxLength={100}
              value={neighbourhood} onChange={(e) => setNeighbourhood(e.target.value)} className={inputClass} />
          </Field>
          <Field id="street" label={t.checkout.street} error={fieldErrors.street}>
            <input id="street" name="street" autoComplete="address-line1" maxLength={200}
              value={street} onChange={(e) => setStreet(e.target.value)}
              className={inputClass} aria-invalid={!!fieldErrors.street} />
          </Field>
          <Field id="details" label={t.checkout.details}>
            <textarea id="details" name="details" maxLength={500} rows={2}
              value={details} onChange={(e) => setDetails(e.target.value)} className={inputClass} />
          </Field>
          {shop.landmarkOn && (
            <Field id="landmark" label={t.checkout.landmark} hint={t.checkout.landmarkHint}>
              <input id="landmark" name="landmark" maxLength={120}
                value={landmark} onChange={(e) => setLandmark(e.target.value)} className={inputClass} />
            </Field>
          )}
        </section>
      )}

      {/* ---- Gift + delivery / pickup day ---- */}
      {(shop.giftWrapOn || shop.giftMessageOn || showDay) && (
        <section className="flex flex-col gap-4">
          <h2 className="text-lg font-semibold">{t.checkout.extrasTitle}</h2>
          {showDay && (
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 text-sm font-medium">{method === "pickup" ? t.checkout.pickupDay : t.checkout.deliveryDay}</legend>
              <div className="flex flex-wrap gap-2">
                {days.map((d) => (
                  <label key={d.value}
                    className={`flex min-h-11 cursor-pointer items-center rounded-full border px-4 text-sm ${day === d.value ? "border-sf-accent bg-sf-accent text-sf-on-accent" : "border-sf-border bg-sf-surface"}`}>
                    <input type="radio" name="fulfil_day" value={d.value} checked={day === d.value}
                      onChange={() => setDay(d.value)} className="sr-only" />
                    {d.label}
                  </label>
                ))}
              </div>
              {fieldErrors.day && <p className="text-sm w-fit rounded-md bg-red-50 px-2 py-0.5 text-red-800">{fieldErrors.day}</p>}
            </fieldset>
          )}
          {shop.giftWrapOn && (
            <label className="flex min-h-11 items-center gap-3 text-sm">
              <input type="checkbox" name="gift_wrap" checked={giftWrap} onChange={(e) => setGiftWrap(e.target.checked)}
                className="h-5 w-5 accent-sf-accent" />
              <span>
                {shop.giftWrapPrice > 0
                  ? fill(t.checkout.giftWrapPrice, { label: giftLabel, price: formatPrice(shop.giftWrapPrice) })
                  : fill(t.checkout.giftWrapFree, { label: giftLabel })}
              </span>
            </label>
          )}
          {shop.giftMessageOn && (
            <Field id="gift_message" label={t.checkout.giftMessage} hint={t.checkout.giftMessageHint} error={fieldErrors.giftMessage}>
              <textarea id="gift_message" name="gift_message" maxLength={140} rows={2}
                value={giftMessage} onChange={(e) => setGiftMessage(e.target.value)} className={inputClass}
                aria-invalid={!!fieldErrors.giftMessage} />
            </Field>
          )}
        </section>
      )}

      <Field id="notes" label={t.checkout.notes} hint={t.checkout.notesHint}>
        <textarea id="notes" name="notes" maxLength={2000} rows={2}
          value={notes} onChange={(e) => setNotes(e.target.value)} className={inputClass} />
      </Field>

      {/* ---- Payment ---- */}
      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">{t.checkout.payment}</h2>
        <input type="hidden" name="payment" value={payment} />
        {whishHere && shop.whish ? (
          <>
            <div role="radiogroup" aria-label={t.checkout.payment} className="grid gap-2 sm:grid-cols-2">
              <Choice name="payment_choice" value="cod" checked={payment === "cod"} onChange={() => setPayChoice("cod")}
                title={paymentText(method)} hint={paymentHint(method)} />
              <Choice name="payment_choice" value="whish" checked={payment === "whish"} onChange={() => setPayChoice("whish")}
                title={t.checkout.whish.title} hint={t.checkout.whish.hint} />
            </div>
            {/* Whish = items only: the delivery fee is paid in cash to the driver. */}
            {payment === "whish" && method === "delivery" && shop.whish.itemsOnly && (deliveryFee ?? 0) > 0 && (
              <p role="status" className="sf-notice rounded-xl p-3 text-sm font-semibold">{fill(t.checkout.whish.split, { fee: formatPrice(deliveryFee ?? 0) })}</p>
            )}
            <details className="rounded-xl border border-sf-border bg-sf-surface px-4 text-sm" open={payment === "whish"}>
              <summary className="min-h-11 cursor-pointer content-center font-semibold">{t.checkout.whish.how}</summary>
              <p className="whitespace-pre-line pb-4 text-sf-muted">
                {courierKeeps && (deliveryFee ?? 0) > 0
                  ? fill(t.checkout.whish.stepsItems, { amount: formatPrice(whishItems), fee: formatPrice(deliveryFee ?? 0), name: shop.whish.name, number: formatLebanesePhone(shop.whish.number), n: shop.whish.minutes })
                  : fill(t.checkout.whish.steps, { name: shop.whish.name, number: formatLebanesePhone(shop.whish.number), n: shop.whish.minutes })}
              </p>
            </details>
          </>
        ) : (
          <div className="rounded-xl border-2 border-sf-accent bg-sf-surface p-4">
            <span className="block font-medium">{paymentText(method)}</span>
            <span className="block text-sm text-sf-muted">{paymentHint(method)}</span>
          </div>
        )}
      </section>

      {/* ---- Your rewards (loyalty) ---- */}
      {loyalty && (
        <CheckoutRewards data={loyalty} method={method} base={subtotal} lines={rewardLines} value={rewardKey} onChange={chooseReward} shopBase={shop.base}
          onAddItem={setAddingFree} addable={rewardDishes?.products.map((p) => p.id) ?? []} />
      )}

      {/* ---- Summary ---- */}
      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">{t.checkout.summary}</h2>
        <ul className="flex flex-col gap-2 rounded-2xl border border-sf-border bg-sf-surface p-4 text-sm">
          {items.map((i, n) => {
            const full = i.unitPrice * i.quantity;
            const free = freeLine?.index === n ? freeLine.off : 0;
            return (
              <li key={keyOf(i)} className="flex justify-between gap-3">
                <span className="min-w-0">
                  {i.quantity} × {i.name}
                  {i.optionText && <span className="text-sf-muted"> — {i.optionText}</span>}
                  {i.choiceLines && i.choiceLines.length > 0 && (
                    <span className="block text-xs text-sf-muted">{i.choiceLines.join(" · ")}</span>
                  )}
                  {free > 0 && i.quantity > 1 && <span className="block text-xs font-semibold text-sf-accent-text">{t.loyalty.checkout.oneFree}</span>}
                  {free > 0 && free < i.unitPrice && usable?.option && (
                    <span className="block text-xs font-semibold text-sf-accent-text">{fill(t.loyalty.checkout.payDiff, { amount: formatPrice(free), option: usable.option })}</span>
                  )}
                </span>
                {free > 0 ? (
                  <span className="shrink-0 text-end tabular-nums">
                    <s className="me-1.5 text-sf-muted">{formatPrice(full)}</s>
                    <span className="font-semibold text-sf-accent-text">{sumMoney([full, -free]) > 0 ? formatPrice(sumMoney([full, -free])) : t.loyalty.checkout.free}</span>
                  </span>
                ) : (
                  <span className="shrink-0 tabular-nums">{formatPrice(full)}</span>
                )}
              </li>
            );
          })}
        </ul>
        <OrderTotals subtotal={freeLine ? afterReward : subtotal} deliveryFee={deliveryFee} free={freeDelivery} hideDelivery={method !== "delivery"} pendingText={deliveryPending} extras={extras} tva={tva} split={split} reward={freeLine ? null : reward} />
        {freeHint !== null && (
          <p className="text-sm text-sf-muted">
            {fill(t.checkout.freeDeliveryHint, { amount: formatPrice(freeHint) })}
          </p>
        )}
      </section>

      {/* ---- Policy ---- */}
      {shop.policyOn && (
        <section className="flex flex-col gap-2 rounded-2xl border border-sf-border bg-sf-surface p-4">
          <h2 className="font-semibold">{t.checkout.policyTitle}</h2>
          {shop.policyText && <p className="whitespace-pre-line text-sm text-sf-muted">{shop.policyText}</p>}
          <label className="mt-1 flex items-start gap-3 text-sm">
            <input type="checkbox" name="policy" checked={policy} onChange={(e) => setPolicy(e.target.checked)}
              className="mt-0.5 h-5 w-5 accent-sf-accent" aria-invalid={!!fieldErrors.policy} />
            <span>{t.checkout.policyAgree}</span>
          </label>
          {fieldErrors.policy && <p className="text-sm w-fit rounded-md bg-red-50 px-2 py-0.5 text-red-800">{fieldErrors.policy}</p>}
        </section>
      )}

      {/* ---- Errors from the server ---- */}
      <div aria-live="assertive">
        {cartFixed ? (
          <p className="rounded-xl border border-sf-border bg-sf-surface p-3 text-sm text-sf-text">{t.checkout.cartFixed}</p>
        ) : stockProblems.length > 0 || priceChanges.length > 0 ? (
          <div className="flex flex-col gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
            {stockProblems.length > 0 && (
              <>
                <p className="font-medium">{t.checkout.stockTitle}</p>
                <ul className="list-disc ps-5">
                  {stockProblems.map((p) => {
                    const label = p.option ? `${p.product} (${p.option})` : p.product;
                    return (
                      <li key={`${p.productId}:${p.variantId ?? ""}`}>
                        {p.available > 0
                          ? fill(t.checkout.stockLine, { name: label, requested: p.requested, available: p.available })
                          : fill(t.checkout.stockLineSoldOut, { name: label })}
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
            {priceChanges.length > 0 && (
              <>
                <p className="font-medium">{t.checkout.pricesChangedTitle}</p>
                <ul className="list-disc ps-5">
                  {priceChanges.map((p) => (
                    <li key={`price:${p.productId}:${p.variantId ?? ""}`}>
                      {fill(t.checkout.priceLine, {
                        name: p.option ? `${p.product} (${p.option})` : p.product,
                        old: formatPrice(p.oldPrice),
                        new: formatPrice(p.newPrice),
                      })}
                    </li>
                  ))}
                </ul>
              </>
            )}
            <button type="button"
              onClick={() => { applyStockProblems(stockProblems); applyPriceChanges(priceChanges); setCartFixed(true); }}
              className="self-start rounded-full bg-sf-accent px-4 py-2 font-semibold text-sf-on-accent">
              {t.checkout.fixCart}
            </button>
          </div>
        ) : (
          state.error && (
            <p className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">{state.error}</p>
          )
        )}
      </div>

      {blocked && (
        <p role="status" className="sf-notice">{blocked}</p>
      )}
      <button type="submit" disabled={pending || !!blocked}
        className="h-12 w-full rounded-full bg-sf-accent text-base font-semibold text-sf-on-accent disabled:opacity-60">
        {pending ? t.checkout.placing : t.checkout.placeOrder}
      </button>
    </form>
    {/* "Add free <item>" (a free item reward): outside the form, so the popup's fields aren't sent. */}
    {addingFree?.productId && rewardDishes && (() => {
      const product = rewardDishes.products.find((p) => p.id === addingFree.productId);
      if (!product) return null;
      const key = addingFree.key;
      return (
        <DishSheet slug={slug} base={shop.base} product={product} all={rewardDishes.products} menu={rewardDishes.menu}
          reader={{ lang: language, def: shop.defaultLanguage }} maxPieces={shop.maxPieces} now={now} showDescription={false}
          onClose={() => setAddingFree(null)}
          reward={{ variantId: addingFree.variantId, onAdded: (line) => { chooseReward(key); setFreeAdded({ reward: key, line }); } }} />
      );
    })()}
    </>
  );
}

function Choice({
  name, value, checked, onChange, title, hint,
}: {
  name: string; value: string; checked: boolean; onChange: () => void; title: string; hint: string;
}) {
  return (
    <label className={`flex cursor-pointer items-start gap-3 rounded-xl border-2 bg-sf-surface p-4 ${checked ? "border-sf-accent" : "border-sf-border"}`}>
      <input type="radio" name={name} value={value} checked={checked} onChange={onChange} className="mt-1 accent-sf-accent" />
      <span>
        <span className="block font-medium">{title}</span>
        <span className="block text-sm text-sf-muted">{hint}</span>
      </span>
    </label>
  );
}

function Field({
  id, label, hint, error, children,
}: {
  id: string; label: string; hint?: string; error?: string; children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium text-sf-text">{label}</label>
      {children}
      {error ? <p className="text-sm w-fit rounded-md bg-red-50 px-2 py-0.5 text-red-800">{error}</p> : hint && <p className="text-xs text-sf-muted">{hint}</p>}
    </div>
  );
}
