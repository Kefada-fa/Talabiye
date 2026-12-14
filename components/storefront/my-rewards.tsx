import { fill, plural, t } from "@/lib/i18n";
import type { MyHistoryRow, MyLoyalty } from "@/lib/loyalty/my";
import { rewardTitle } from "@/lib/loyalty/reward";
import { loyaltyDate, money, programText, rewardText } from "@/lib/loyalty/rules";

/**
 * My orders → Rewards (Step 10b++ Part 2, D6·1 stamp card / D6·2 points): the card or the points,
 * what's ready (with expiry), what points can buy, "coming soon" for delivered-but-unpaid orders,
 * and the history. Only for the phone opened from the My orders link (the page checks).
 */
const R = t.loyalty.my;
const fmt = (iso: string) => loyaltyDate(iso);

function historyText(h: MyHistoryRow, stampMin: number): string {
  const x = R.rows;
  switch (h.kind) {
    case "earn": return h.unit === "stamp" ? x.earnStamp : fill(x.earnPoints, { n: h.qty });
    case "skip": return h.reason === "below_min" ? fill(x.skip.below_min, { min: money(stampMin) }) : h.reason === "type_off" ? x.skip.type_off : x.skip.zero;
    case "take_back": return x.take_back;
    case "card_full": return x.card_full;
    case "card_undone": return x.card_undone;
    case "expire": return x.expire;
    case "spend": return fill(x.spend, { n: -h.qty });
    case "refund": return fill(x.refund, { n: h.qty });
    default: return fill(x.adjust, { qty: h.qty > 0 ? `+${h.qty}` : String(h.qty) });
  }
}

export function MyRewards({ data }: { data: MyLoyalty }) {
  const s = data.settings;
  const cardReward = rewardText({ kind: s.cardRewardKind, value: s.cardRewardValue, itemName: s.cardItem, option: s.cardOption });
  const left = Math.max(s.stampsPerCard - data.stamps, 0);
  const program = programText(s, s.cardItem, s.cardOption);
  const unit = data.kind === "stamps" ? "stamp" : "point";

  return (
    <section aria-labelledby="my-rewards" className="flex flex-col gap-3">
      <h2 id="my-rewards" className="text-lg font-semibold">{R.title}</h2>

      {data.kind === "off" && <p className="text-sm text-sf-muted">{R.off}</p>}

      {data.kind === "stamps" && (
        <div className="flex flex-col gap-3 rounded-3xl border border-sf-border bg-sf-surface p-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="font-sf-heading text-xl font-semibold">{R.cardTitle}</h3>
            <span className="text-sm font-semibold text-sf-accent-text">{fill(R.stampsOf, { n: Math.min(data.stamps, s.stampsPerCard), of: s.stampsPerCard })}</span>
          </div>
          <ol className="grid grid-cols-5 gap-2 sm:grid-cols-8" aria-hidden>
            {Array.from({ length: s.stampsPerCard }, (_, i) => (
              <li
                key={i}
                className={`flex aspect-square items-center justify-center rounded-full border-2 text-lg font-bold ${i < data.stamps ? "border-sf-accent bg-sf-accent text-sf-on-accent" : "border-dashed border-sf-border text-sf-muted"}`}
              >
                {i < data.stamps ? "✓" : i + 1 === s.stampsPerCard ? "★" : ""}
              </li>
            ))}
          </ol>
          <p className="text-sm">{plural(left, R.toGo, { reward: cardReward })}</p>
          <p className="text-xs text-sf-muted">{program}</p>
        </div>
      )}

      {data.kind === "points" && (
        <div className="flex flex-col gap-1 rounded-3xl border border-sf-border bg-sf-surface p-5">
          <h3 className="text-sm font-semibold text-sf-muted">{R.pointsTitle}</h3>
          <p className="font-sf-heading text-3xl font-semibold tabular-nums">{plural(data.points, R.pointsValue)}</p>
          <p className="text-xs text-sf-muted">{program}</p>
        </div>
      )}

      {data.kind !== "off" && data.expiresAt && (data.stamps > 0 || data.points > 0) && (
        <p className="text-xs text-sf-muted">{fill(R.expiresOn, { what: data.kind === "stamps" ? R.stampsWord : R.pointsWord, date: fmt(data.expiresAt) })}</p>
      )}

      {data.coming.map((n) => (
        <p key={n} className="sf-notice rounded-xl p-3 text-sm">{fill(unit === "stamp" ? R.coming.stamp : R.coming.point, { order: n })}</p>
      ))}

      <div className="flex flex-col gap-2">
        <h3 className="font-semibold">{R.ready}</h3>
        {data.ready.length === 0 && data.held.length === 0 ? (
          <p className="text-sm text-sf-muted">{R.readyEmpty}</p>
        ) : (
          <>
            <ul className="flex flex-col gap-2">
              {data.ready.map((r) => (
                <li key={r.key} className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border-2 border-sf-accent bg-sf-surface p-4">
                  <span className="font-semibold">🎁 {rewardTitle(r)}</span>
                  {r.expiresAt && <span className="text-sm text-sf-muted">{fill(R.until, { date: fmt(r.expiresAt) })}</span>}
                </li>
              ))}
              {/* Held on an order on its way: used when it arrives, back here if it doesn't. */}
              {data.held.map((r) => (
                <li key={r.key} className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-sf-border bg-sf-surface p-4">
                  <span className="font-semibold">🎁 {rewardTitle(r)}</span>
                  {r.order && <span className="text-sm font-semibold text-sf-accent-text">{fill(R.onOrder, { n: r.order })}</span>}
                </li>
              ))}
            </ul>
            <p className="text-xs text-sf-muted">{R.readyHow}</p>
          </>
        )}
      </div>

      {data.kind === "points" && data.pointsRewards.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 className="font-semibold">{R.pointsRewards}</h3>
          <ul className="flex flex-col gap-2">
            {data.pointsRewards.map((r) => (
              <li key={r.key} className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-sf-border bg-sf-surface p-4">
                <span className="min-w-0">
                  <span className="block font-semibold">{rewardTitle(r)}</span>
                  <span className="text-sm text-sf-muted">{plural(r.cost ?? 0, R.pointsValue)}</span>
                </span>
                <span className={`text-sm font-semibold ${data.points >= (r.cost ?? 0) ? "text-sf-accent-text" : "text-sf-muted"}`}>
                  {data.points >= (r.cost ?? 0) ? R.canGet : fill(R.needMore, { n: (r.cost ?? 0) - data.points })}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {data.history.length > 0 && (
        <details className="rounded-2xl border border-sf-border bg-sf-surface px-4">
          <summary className="min-h-11 cursor-pointer content-center font-semibold">{R.history}</summary>
          <ul className="flex flex-col divide-y divide-sf-border pb-2 text-sm">
            {data.history.map((h, i) => (
              <li key={i} className="flex flex-wrap justify-between gap-2 py-2">
                <span>{historyText(h, s.stampMin)}</span>
                <span className="text-sf-muted">
                  {h.order ? fill(R.order, { order: h.order }) : h.table ? R.tableBill : null}
                  {(h.order || h.table) && " · "}
                  {fmt(h.at)}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
