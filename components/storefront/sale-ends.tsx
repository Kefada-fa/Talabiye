import { fill, t } from "@/lib/i18n";
import { UntilEnd } from "./countdown";

const SOON_MS = 3 * 24 * 3600 * 1000;
const isSoon = (endsAt: string) => new Date(endsAt).getTime() - Date.now() < SOON_MS;

/** "Sale ends 12 Dec, 18:00" on an item page (Beirut time); "Hurry…" in the last 3 days. Gone when it ends. */
export function SaleEndsNotice({ endsAt }: { endsAt: string }) {
  const d = new Date(endsAt);
  if (Number.isNaN(d.getTime())) return null;
  const date = d.toLocaleString(t.locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Beirut" });
  return (
    <UntilEnd endsAt={endsAt}>
      <p role="status" className="sf-notice">{fill(isSoon(endsAt) ? t.shop.notices.saleEndsSoon : t.shop.notices.saleEnds, { date })}</p>
    </UntilEnd>
  );
}
