import { fill, t } from "@/lib/i18n";
import { INVOICE_ARABIC_FAMILY, INVOICE_ARABIC_VAR } from "@/lib/invoices/fonts";
import { feeLabel, invoicePayment, invoiceTvaLabel, invoiceWords } from "@/lib/invoices/words";
import { totalsView } from "@/lib/orders/exchange";
import { formatPrice } from "@/lib/format";
import { tvaValue } from "@/lib/checkout/tva";
import { lbpAmount } from "@/lib/storefront/view";
import { formatLbp } from "@/lib/orders/counter";
import type { ReceiptOrder } from "@/lib/restaurant/kitchen";

const whenFmt = (lang: string) =>
  new Intl.DateTimeFormat(lang === "ar" ? "ar-LB-u-nu-latn" : t.locale, { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Beirut" });

function Row({ label, value, bold = false }: { label: string; value: string; bold?: boolean }) {
  return (
    <div className={`flex justify-between gap-2 ${bold ? "text-base font-bold" : ""}`}>
      <span>{label}</span>
      <span className="shrink-0 tabular-nums">{value}</span>
    </div>
  );
}

/** The 80 mm customer receipt (= a restaurant's invoice) in the ORDER's language: back-office print page + its PDF. */
export function ReceiptSheet({ o }: { o: ReceiptOrder }) {
  const W = invoiceWords(o.lang);
  const r = W.receipt;
  const type = o.method === "dine_in" && o.table ? fill(r.table, { table: o.table }) : r.types[o.method];
  const customer = o.customer === t.backoffice.newOrder.counter.walkIn ? r.walkIn : o.customer;
  const payment = invoicePayment(W, { method: o.method, payment: o.paymentMethod, source: o.source, total: o.total });
  const tv = totalsView(o);
  const lbp = lbpAmount(o.total, o.shop.lbpRate);
  // 80 mm roll: about 72 mm printable.
  return (
    <article dir={o.lang === "ar" ? "rtl" : "ltr"} lang={o.lang} style={o.lang === "ar" ? { fontFamily: `ui-monospace, SFMono-Regular, Menlo, Consolas, ${INVOICE_ARABIC_FAMILY}, monospace` } : undefined} className={`${INVOICE_ARABIC_VAR} kitchen-ticket w-[72mm] bg-white p-2 font-mono text-[12px] leading-snug text-black`}>
      <h1 className="text-center text-lg font-bold">{o.shop.name}</h1>
      {o.shop.address && <p className="whitespace-pre-line text-center">{o.shop.address}</p>}
      {o.shop.phone && <p className="text-center">{fill(r.phone, { phone: o.shop.phone })}</p>}
      <hr className="my-2 border-dashed border-black" />
      <p className="text-center text-base font-bold">{fill(r.order, { number: o.number })}</p>
      <p className="text-center font-bold uppercase">{type}</p>
      <p className="text-center">{whenFmt(o.lang).format(Date.parse(o.createdAt))}</p>
      {customer && <p className="text-center">{fill(r.customer, { name: customer })}</p>}
      {o.address && <p className="text-center">{o.address}</p>}
      <hr className="my-2 border-dashed border-black" />
      <ul className="flex flex-col gap-1.5">
        {o.priced.map((l, i) => (
          <li key={i}>
            <Row label={`${l.quantity} × ${l.name}${l.option ? ` (${l.option})` : ""}${l.free ? ` — ${r.freeReward}` : ""}`} value={formatPrice(l.total)} />
            {l.extras.map((x, j) => <p key={j} className="ps-3 text-[11px]">{x}</p>)}
          </li>
        ))}
      </ul>
      <hr className="my-2 border-dashed border-black" />
      <Row label={r.subtotal} value={formatPrice(o.subtotal)} />
      {o.reward && <Row label={fill(r.rewardLine, { label: o.reward.label })} value={`−${formatPrice(o.reward.amount)}`} />}
      {tv.credit > 0 && <Row label={fill(r.exchangeCredit, { number: o.exchangeOf ?? "" })} value={`−${formatPrice(tv.credit)}`} />}
      {tv.discount > 0 && <Row label={tv.free ? r.freeOrder : r.discount} value={`−${formatPrice(tv.discount)}`} />}
      {o.method === "delivery" && !o.courier && <Row label={o.exchangeOf ? r.exchangeFee : r.delivery} value={tv.fee === 0 ? r.free : formatPrice(tv.fee)} />}
      {o.extraFees.map((x, i) => <Row key={i} label={feeLabel(W, x.label)} value={formatPrice(x.amount)} />)}
      {o.tva && o.tva.amount > 0 && <Row label={invoiceTvaLabel(W, o.tva.rate, o.tva.included)} value={tvaValue(o.tva.amount, o.tva.included)} />}
      <hr className="my-1 border-black" />
      <Row label={r.total} value={formatPrice(o.total)} bold />
      {o.refundOwed !== null && o.refundOwed > 0 && <Row label={fill(W.status.refundOwed, { amount: "" }).trim()} value={formatPrice(o.refundOwed)} />}
      {o.refunded > 0 && <Row label={fill(W.status.refunded, { amount: "" }).trim()} value={formatPrice(o.refunded)} />}
      {o.exchangeKept !== null && o.exchangeKept > 0 && <Row label={r.kept} value={formatPrice(o.exchangeKept)} />}
      {lbp && <p className="text-end">{fill(r.lbp, { amount: lbp })}</p>}
      <hr className="my-2 border-dashed border-black" />
      <p className="text-center font-bold">{payment}</p>
      {o.cash && (
        <>
          <Row label={r.cash} value={[o.cash.usd > 0 ? formatPrice(o.cash.usd) : null, o.cash.lbp > 0 ? formatLbp(o.cash.lbp) : null].filter(Boolean).join(" + ")} />
          <Row label={r.change} value={o.cash.changeText} />
        </>
      )}
      {o.tva?.number && <p className="text-center">{fill(r.tvaNumber, { number: o.tva.number })}</p>}
      <p className="mt-1 text-center">{r.thanks}</p>
    </article>
  );
}
