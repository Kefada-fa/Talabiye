import { fill, plural, t } from "@/lib/i18n";
import { money, type OrderType } from "./rules";

/*
 * The game after an order (Loyalty Part 4). Owner form + checks (same rules as loyalty_save_game),
 * the chance total ("✓ 100%" / "Missing 15%"), and the customer's result text. Pure: unit-tested.
 * The SERVER picks the prize (game_play); the page only animates it.
 */
export type GameKind = "off" | "wheel" | "scratch";
export type PrizeKind = "amount" | "percent" | "free_item" | "bonus" | "nothing";
export const PRIZE_KINDS: PrizeKind[] = ["amount", "percent", "free_item", "bonus", "nothing"];
export const MAX_PRIZES = 12;

export type PrizeRow = {
  key: string; id: string | null; label: string; kind: PrizeKind; value: string; productId: string; variantId: string;
  chance: string; monthMax: string; active: boolean;
};
export type GameForm = {
  kind: GameKind; types: OrderType[]; min: string; days: string; budget: string; prizeDays: string; prizeMin: string; prizes: PrizeRow[];
};

const G = () => t.backoffice.loyalty.game;
const dec = (s: string) => Number(s.trim().replace(",", "."));
const isNum = (s: string) => s.trim() !== "" && Number.isFinite(dec(s));
const isInt = (s: string) => /^\d+$/.test(s.trim());

/** Sum of the chances of the prizes that are on, in hundredths (so 33.33 + 33.33 + 33.34 = 100 exactly). */
export function chanceTotal(prizes: Pick<PrizeRow, "chance" | "active">[]): number {
  return prizes.filter((p) => p.active).reduce((s, p) => s + (isNum(p.chance) ? Math.round(dec(p.chance) * 100) : 0), 0) / 100;
}

/** "✓ 100%", "Missing 15%", "15% too much". */
export function chanceText(total: number): { ok: boolean; text: string } {
  const g = G().chances;
  const diff = Math.round((100 - total) * 100) / 100;
  if (diff === 0) return { ok: true, text: g.ok };
  return diff > 0 ? { ok: false, text: fill(g.missing, { n: diff }) } : { ok: false, text: fill(g.over, { n: -diff }) };
}

/** Checks (the database checks the same again). Keys: kind, types, min, days, budget, prizeDays, prizeMin, prizes, prizes.N */
export function validateGame(f: GameForm, ctx: { productIds: Set<string>; types: OrderType[]; loyaltyOn: boolean }):
  { value: { game: Record<string, unknown>; prizes: Record<string, unknown>[] } | null; errors: Record<string, string> } {
  const g = G().errors;
  const errors: Record<string, string> = {};
  if (f.types.length === 0 || f.types.some((x) => !ctx.types.includes(x))) errors.types = g.types;
  if (!isNum(f.min) || dec(f.min) < 0) errors.min = g.money;
  if (!isInt(f.days) || +f.days < 1 || +f.days > 30) errors.days = g.days;
  if (f.budget.trim() !== "" && (!isNum(f.budget) || dec(f.budget) < 0)) errors.budget = g.money;
  if (f.prizeDays.trim() !== "" && (!isInt(f.prizeDays) || +f.prizeDays < 1 || +f.prizeDays > 365)) errors.prizeDays = g.prizeDays;
  if (!isNum(f.prizeMin) || dec(f.prizeMin) < 0) errors.prizeMin = g.money;
  if (f.prizes.length > MAX_PRIZES) errors.prizes = fill(g.tooMany, { n: MAX_PRIZES });
  f.prizes.forEach((p, i) => {
    const bad = (m: string) => (errors[`prizes.${i}`] ??= m);
    const label = p.label.trim();
    if (!label || label.length > 40 || /<\/?[a-z!]/i.test(label)) bad(g.label);
    if (p.kind === "amount" && (!isNum(p.value) || dec(p.value) <= 0 || dec(p.value) > 10000)) bad(g.amount);
    if (p.kind === "percent" && (!isNum(p.value) || dec(p.value) <= 0 || dec(p.value) > 100)) bad(g.percent);
    if (p.kind === "bonus" && (!isInt(p.value) || +p.value < 1 || +p.value > 10000)) bad(g.bonus);
    if (p.kind === "bonus" && !ctx.loyaltyOn) bad(g.bonusOff);
    if (p.kind === "free_item" && !ctx.productIds.has(p.productId)) bad(g.item);
    if (!isNum(p.chance) || dec(p.chance) < 0 || dec(p.chance) > 100) bad(g.chance);
    if (p.monthMax.trim() !== "" && (!isInt(p.monthMax) || +p.monthMax < 1)) bad(g.monthMax);
  });
  if (f.kind !== "off") {
    if (!f.prizes.some((p) => p.active)) errors.prizes ??= g.noPrize;
    else if (chanceTotal(f.prizes) !== 100) errors.prizes ??= fill(g.chances, { n: chanceTotal(f.prizes) });
  }
  if (Object.keys(errors).length > 0) return { value: null, errors };
  return {
    errors,
    value: {
      game: {
        kind: f.kind, types: f.types, min: dec(f.min), days: +f.days,
        budget: f.budget.trim() === "" ? null : dec(f.budget),
        prize_days: f.prizeDays.trim() === "" ? null : +f.prizeDays, prize_min: dec(f.prizeMin),
      },
      prizes: f.prizes.map((p) => ({
        id: p.id, label: { en: p.label.trim() }, kind: p.kind,
        value: p.kind === "free_item" || p.kind === "nothing" ? null : dec(p.value),
        product_id: p.kind === "free_item" ? p.productId : null,
        variant_id: p.kind === "free_item" && p.variantId ? p.variantId : null,
        chance: Math.round(dec(p.chance) * 100) / 100, month_max: p.monthMax.trim() === "" ? null : +p.monthMax, active: p.active,
      })),
    },
  };
}

/** A starter list for a shop turning the game on for the first time (the owner changes everything). */
export function starterPrizes(newKey: () => string): PrizeRow[] {
  const s = G().starter;
  const row = (label: string, kind: PrizeKind, value: string, chance: string): PrizeRow =>
    ({ key: newKey(), id: null, label, kind, value, productId: "", variantId: "", chance, monthMax: "", active: true });
  return [row(s.two, "amount", "2", "15"), row(s.ten, "percent", "10", "10"), row(s.next, "nothing", "", "75")];
}

// ---------------------------------------------------------------------
// Customer side
// ---------------------------------------------------------------------
export type GameResult = { kind: PrizeKind; label: string | null; value: number | null; item: string | null; option: string | null; unit: "stamp" | "point" | null; slice: number; expiresAt: string | null };
export type GameSlice = { id: string; label: string; kind: PrizeKind };
export type GameState = { kind: GameKind; playUntil: string; played: boolean; expired: boolean; result: GameResult | null; slices: GameSlice[] };

/** What the customer won, in words: "$3 off your next order!", "+2 stamps!", "Next time!". */
export function resultText(r: GameResult): string {
  const c = t.game.won;
  if (r.kind === "nothing") return c.nothing;
  if (r.kind === "amount") return fill(c.amount, { amount: money(r.value ?? 0) });
  if (r.kind === "percent") return fill(c.percent, { n: r.value ?? 0 });
  if (r.kind === "free_item") return fill(c.item, { item: r.option ? `${r.item ?? ""} (${r.option})` : r.item ?? r.label ?? "" });
  return plural(r.value ?? 0, r.unit === "point" ? c.points : c.stamps);
}

/** Where the wheel stops (degrees, clockwise): the middle of the winning slice under the top pointer, after N turns. */
export function wheelAngle(slice: number, slices: number, turns = 5): number {
  const n = Math.max(slices, 1);
  const each = 360 / n;
  return turns * 360 + (360 - (slice * each + each / 2));
}

/** "12 Jan" in Lebanon time (play until / prize valid until). */
export function gameDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat(t.locale, { day: "numeric", month: "short", timeZone: "Asia/Beirut" }).format(d);
}

/**
 * The pick, same rule as game_play (SQL): roll = 0…9999 (secure random there; fixed here for tests). Walk the
 * prizes that are on in the owner's order; a prize that can't come out now (monthly max / budget) keeps its
 * slice but gives "Next time" and the wheel stops on the first "Next time" slice — the other odds never go up.
 */
export function pickPrize<P extends { kind: PrizeKind; chance: number; active: boolean }>(
  prizes: P[], roll: number, open: (p: P) => boolean,
): { prize: P | null; slice: number } {
  const on = prizes.filter((p) => p.active);
  let acc = 0;
  let hit = -1;
  on.forEach((p, i) => {
    const w = Math.round(p.chance * 100);
    if (hit < 0 && roll < acc + w) hit = i;
    acc += w;
  });
  const none = on.findIndex((p) => p.kind === "nothing");
  const p = hit >= 0 ? on[hit] : null;
  if (p && p.kind !== "nothing" && open(p)) return { prize: p, slice: hit };
  return { prize: null, slice: none >= 0 ? none : Math.max(hit, 0) };
}
