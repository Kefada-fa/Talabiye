import Link from "next/link";
import { plural, t } from "@/lib/i18n";
import { getBackCount } from "@/lib/stock/waits-data";

const B = t.backoffice.backInStock;

/** Home + Live: "3 customers are waiting for items that are back in stock" → the Back in stock page. Nothing when 0. */
export async function BackInStockNotice({ shopId }: { shopId: string }) {
  const n = await getBackCount(shopId);
  if (n <= 0) return null;
  return (
    <Link href="/dashboard/back-in-stock"
      className="flex min-h-14 flex-wrap items-center justify-between gap-3 rounded-bo-card border border-bo-attention/60 bg-bo-attention-bg px-5 py-4 text-bo-attention-text hover:border-bo-attention">
      <span className="flex items-center gap-3 font-semibold">
        <span aria-hidden>🔔</span>
        {plural(n, B.notice)}
      </span>
      <span className="font-semibold underline underline-offset-4">{B.open} →</span>
    </Link>
  );
}
