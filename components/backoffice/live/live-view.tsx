"use client";

import { usePoll } from "@/lib/backoffice/use-poll";
import { useRef, useState } from "react";
import { t } from "@/lib/i18n";
import type { LiveBoard, LiveNeeds } from "@/lib/orders/live";
import type { KitchenOrder } from "@/lib/restaurant/kitchen";
import type { Picker, TablesBoard } from "@/lib/backoffice/tables-types";
import { getLiveNeedsAction } from "@/app/dashboard/live/actions";
import { TablesBoardView, type QrCard } from "@/components/backoffice/tables/tables-board";
import { LiveSoundProvider, SoundBar, useLiveSound } from "./live-sound";
import { OrdersBoard, type BoardSetup } from "./orders-board";
import { KitchenTab } from "./kitchen-tab";

export type LiveTab = "orders" | "kitchen" | "tables";
const L = t.backoffice.live;
const POLL_MS = 8000;

export type LiveViewProps = {
  tab: LiveTab;
  tabs: LiveTab[];
  needs: LiveNeeds;
  orders: { board: LiveBoard; setup: BoardSetup };
  kitchen?: { orders: KitchenOrder[]; soundOn: boolean };
  tables?: { board: TablesBoard; picker: Picker; qrs: QrCard[] };
};

/** Live: Orders · Kitchen · Tables (tabs only for what the shop uses) + one sound switch. */
export function LiveView(props: LiveViewProps) {
  return (
    <LiveSoundProvider>
      <LiveInner {...props} />
    </LiveSoundProvider>
  );
}

function LiveInner({ tab: first, tabs, needs: firstNeeds, orders, kitchen, tables }: LiveViewProps) {
  const [tab, setTab] = useState<LiveTab>(tabs.includes(first) ? first : "orders");
  const [needs, setNeeds] = useState(firstNeeds);
  const last = useRef(firstNeeds);
  const sound = useLiveSound();

  // "Needs you": refresh, and a different sound for each kind of news.
  usePoll(async () => {
    try {
      const n = await getLiveNeedsAction();
      const was = last.current;
      // A NEWER order / screenshot (not just a bigger count: one confirmed + one new = same count).
      if (n.latest > was.latest || n.orders > was.orders || n.whish > was.whish) sound.play("order");
      else if (n.rounds > was.rounds) sound.play("round");
      else if (n.bills + n.waiters > was.bills + was.waiters) sound.play("bill");
      last.current = n;
      setNeeds(n);
    } catch {
      // offline: the boards say so
    }
  }, POLL_MS);

  const choose = (x: LiveTab) => {
    setTab(x);
    try {
      const url = new URL(window.location.href);
      url.searchParams.set("tab", x);
      window.history.replaceState(window.history.state, "", url);
    } catch {
      // the address just doesn't change
    }
  };

  const dot = (x: LiveTab) => (x === "orders" ? needs.orders + needs.whish : x === "tables" ? needs.rounds + needs.bills + needs.waiters : 0);

  return (
    <div className="flex flex-col gap-4">
      <SoundBar />
      {tabs.length > 1 && (
        <div role="tablist" aria-label={L.tabs.label} className="flex flex-wrap gap-1 self-start rounded-xl border border-bo-border bg-bo-card p-1">
          {tabs.map((x) => (
            <button
              key={x}
              type="button"
              role="tab"
              id={`live-tab-${x}`}
              aria-selected={tab === x}
              aria-controls={`live-panel-${x}`}
              onClick={() => choose(x)}
              className={`relative min-h-11 rounded-lg px-4 text-sm font-semibold ${tab === x ? "bg-bo-ink text-white" : ""}`}
            >
              {L.tabs[x]}
              {dot(x) > 0 && (
                <span className="ms-2 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-bo-attention px-1 text-xs font-bold text-bo-ink">{dot(x)}</span>
              )}
            </button>
          ))}
        </div>
      )}
      {/* Every tab stays loaded (only hidden), so a tab never falls back to the data the page first opened with;
          the shown tab refreshes at once. */}
      {tabs.map((x) => (
        <div
          key={x}
          hidden={tab !== x}
          role={tabs.length > 1 ? "tabpanel" : undefined}
          id={`live-panel-${x}`}
          aria-labelledby={tabs.length > 1 ? `live-tab-${x}` : undefined}
        >
          {x === "orders" && <OrdersBoard initial={orders.board} setup={orders.setup} active={tab === "orders"} />}
          {x === "kitchen" && kitchen && <KitchenTab initial={kitchen.orders} soundOn={kitchen.soundOn} active={tab === "kitchen"} />}
          {x === "tables" && tables && <TablesBoardView initial={tables.board} picker={tables.picker} qrs={tables.qrs} active={tab === "tables"} />}
        </div>
      ))}
    </div>
  );
}
