import "server-only";
import { headers } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin";
import { clientIp } from "@/lib/net/client-ip";
import type { GameKind, GameResult, GameSlice, GameState, PrizeKind } from "./game";

/*
 * The game after an order, customer side (Loyalty Part 4). SERVER ONLY: the admin client calls
 * game_state / game_play with the order's private tracking token (the link is the proof, like the
 * tracking page). The server picks the prize; the browser only animates it.
 */
type Row = Record<string, unknown>;
const en = (x: unknown) => (x && typeof x === "object" ? ((x as Record<string, string>).en ?? "") : typeof x === "string" ? x : "");

export function toGameState(raw: unknown): GameState | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Row;
  const res = r.result as Row | null;
  return {
    kind: (r.kind as GameKind) ?? "wheel",
    playUntil: String(r.play_until ?? ""),
    played: r.played === true,
    expired: r.expired === true,
    result: res
      ? {
          kind: (res.kind as PrizeKind) ?? "nothing",
          label: en(res.label) || null,
          value: res.value === null || res.value === undefined ? null : Number(res.value),
          item: (res.item as string | null) ?? null,
          option: (res.option as string | null) ?? null,
          unit: (res.unit as GameResult["unit"]) ?? null,
          slice: Number(res.slice ?? 0),
          expiresAt: (res.expires_at as string | null) ?? null,
        }
      : null,
    slices: ((r.slices as Row[] | null) ?? []).map((x): GameSlice => ({ id: String(x.id), label: en(x.label), kind: x.kind as PrizeKind })),
  };
}

/** The play for this order (null = none: not done yet, no email, not ticked, game off…). */
export async function readGame(shopId: string, trackToken: string): Promise<GameState | null> {
  if (!/^[0-9a-f]{48}$/.test(trackToken)) return null;
  const admin = createAdminClient();
  if (!admin) return null;
  const { data, error } = await admin.rpc("game_state", { p_shop_id: shopId, p_track_token: trackToken });
  if (error) {
    console.error("[game] state", error.code, error.message);
    return null;
  }
  return toGameState(data);
}

export type PlayResult = { ok: true; state: GameState } | { ok: false; error: "game_expired" | "game_none" | "rate" | "generic" };

/** Presses Spin / Scratch: the server picks (once; pressing again returns the same result). */
export async function playGame(shopId: string, trackToken: string): Promise<PlayResult> {
  if (!/^[0-9a-f]{48}$/.test(trackToken)) return { ok: false, error: "game_none" };
  const admin = createAdminClient();
  if (!admin) return { ok: false, error: "generic" };
  const ip = clientIp(await headers()) ?? "";
  const { data, error } = await admin.rpc("game_play", { p_shop_id: shopId, p_track_token: trackToken, p_ip: ip });
  if (error) {
    if (error.message.startsWith("rate_limited")) return { ok: false, error: "rate" };
    if (error.message === "game_expired" || error.message === "game_none") return { ok: false, error: error.message };
    console.error("[game] play", error.code, error.message);
    return { ok: false, error: "generic" };
  }
  const state = toGameState(data);
  return state ? { ok: true, state } : { ok: false, error: "generic" };
}

/** My account: orders of the signed-in email with a play still to use. */
export async function readMyPlays(shopId: string, accountToken: string): Promise<{ order: string; trackToken: string; playUntil: string }[]> {
  const admin = createAdminClient();
  if (!admin) return [];
  const { data, error } = await admin.rpc("game_mine", { p_shop_id: shopId, p_token: accountToken });
  if (error) {
    console.error("[game] mine", error.code, error.message);
    return [];
  }
  return ((data as Row[] | null) ?? []).map((x) => ({ order: String(x.order ?? ""), trackToken: String(x.track_token ?? ""), playUntil: String(x.play_until ?? "") }));
}
