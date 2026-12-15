import { t } from "@/lib/i18n";
import type { InvoiceState } from "@/lib/orders/invoices";

// Back-office status colours (app/globals.css); "Not paid yet" = pending, "Returned" = refused.
const STYLES: Record<InvoiceState, string> = {
  paid: "bg-status-paid-bg text-status-paid-fg",
  unpaid: "bg-status-pending-bg text-status-pending-fg",
  cancelled: "bg-status-cancelled-bg text-status-cancelled-fg",
  refused: "bg-status-refused-bg text-status-refused-fg",
  returned: "bg-status-refused-bg text-status-refused-fg",
};

/** A finished order's one state: Paid / Not paid yet / Cancelled / Refused / Returned. */
export function InvoiceChip({ state }: { state: InvoiceState }) {
  return (
    <span className={`inline-flex items-center rounded-full px-2.5 py-1 text-xs font-semibold ${STYLES[state]}`}>
      {t.backoffice.pages.invoices.states[state]}
    </span>
  );
}
