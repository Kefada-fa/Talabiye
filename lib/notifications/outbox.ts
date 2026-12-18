import "server-only";
import { after } from "next/server";
import { invoiceMailFor } from "@/lib/invoices/invoice-email-data";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendEmail } from "./email";
import { loadOrderDetails } from "./order-details";
import { sendPush } from "./push";
import { buildOrderCreatedEmail } from "./templates/order-created-email";
import { MAX_ATTEMPTS, type OrderDetails, type OutboxRow } from "./types";
import { backInStockEmail } from "@/lib/stock/waits";
import { shopUrl } from "@/lib/storefront/shop-url";
import { brand } from "@/config/brand";

/** The "It's back" email of one request (admin client), or why it isn't sent. */
async function stockBackMail(admin: NonNullable<ReturnType<typeof createAdminClient>>, waitId: string | null) {
  if (!waitId) return { skip: "no request" } as const;
  const { data, error } = await admin.rpc("stock_wait_mail", { p_wait: waitId });
  if (error) throw new Error(error.message);
  const d = data as Record<string, unknown> | null;
  if (!d) return { skip: "request removed" } as const;
  if (d.active !== true) return { skip: "shop suspended" } as const;
  if (d.in_stock !== true) return { skip: "sold out again" } as const;
  const lang = d.lang === "ar" || d.lang === "fr" ? String(d.lang) : "en";
  const tr = (d.translations ?? {}) as Record<string, { name?: string } | undefined>;
  const item = tr[lang]?.name || String(d.name ?? "");
  const mail = backInStockEmail({
    lang, shop: String(d.shop ?? ""), item, option: typeof d.option === "string" ? d.option : null,
    link: shopUrl(String(d.slug), `/p/${String(d.product_id)}`),
  });
  return { subject: mail.subject, text: mail.text, html: mail.html, fromName: `${String(d.shop ?? "")} (via ${brand.name})` };
}

/**
 * NOTIFICATION SENDER — sends what's waiting in public.notification_outbox.
 *
 * The database puts a row in the outbox for every new order (trigger), so
 * no order is ever missed. This function:
 *   1. claims up to `limit` due rows (claim_notifications marks them
 *      "sending" and counts the attempt — two servers never take the same row),
 *   2. sends each one (email now, push later),
 *   3. marks it "sent" (notification_sent: the invoice email also writes the
 *      history line), or notification_failed: back to "pending" after 1, 10,
 *      then 60 minutes, "failed" after the 4th try (error in last_error).
 *
 * Events: order.created = the shop's new-order alert; order.confirmed = the
 * customer's "Order confirmed" email with the invoice PDF (Step 13.5).
 *
 * Called right after checkout (after()) and by kickOutbox() on Live's polls,
 * confirms and new orders, so waiting emails and retries go out soon.
 *
 * Needs SUPABASE_SECRET_KEY (server-only). Without it, it logs a warning
 * and does nothing — the rows simply wait in the outbox.
 */
export async function processOutbox({ limit = 20 }: { limit?: number } = {}): Promise<{
  sent: number;
  retrying: number;
  failed: number;
}> {
  const result = { sent: 0, retrying: 0, failed: 0 };

  const admin = createAdminClient();
  if (!admin) {
    console.warn(
      "[notifications] SUPABASE_SECRET_KEY is not set — new-order notifications are waiting in the outbox and will be sent once it is configured.",
    );
    return result;
  }

  const { data, error } = await admin.rpc("claim_notifications", { p_limit: limit });
  if (error) {
    console.error("[notifications] could not claim outbox rows:", error.message);
    return result;
  }

  const jobs = (data ?? []) as OutboxRow[];
  const orderCache = new Map<string, Promise<OrderDetails>>();
  const details = (id: string) => {
    if (!orderCache.has(id)) orderCache.set(id, loadOrderDetails(admin, id));
    return orderCache.get(id)!;
  };

  for (const job of jobs) {
    try {
      if (job.event_type === "order.confirmed" && job.channel === "email") {
        // The customer's invoice email. Same key on retries (never twice), a new one per resend.
        const mail = await invoiceMailFor(job.order_id);
        if ("skip" in mail) {
          await admin.rpc("notification_failed", { p_id: job.id, p_error: `skipped: ${mail.skip}`, p_final: true });
          result.failed++;
          continue;
        }
        await sendEmail({ to: job.recipient, ...mail, idempotencyKey: `outbox-${job.id}-${job.sends}` });
      } else if (job.event_type === "stock.back" && job.channel === "email") {
        // Step 14.4 "It's back" (queued by the shop's "Email them"). Never when the shop or item is gone / sold out again.
        const mail = await stockBackMail(admin, job.wait_id);
        if ("skip" in mail) {
          await admin.rpc("notification_failed", { p_id: job.id, p_error: `skipped: ${mail.skip}`, p_final: true });
          result.failed++;
          continue;
        }
        await sendEmail({ to: job.recipient, ...mail, idempotencyKey: `outbox-${job.id}` });
      } else if (job.channel === "email") {
        const email = buildOrderCreatedEmail(await details(job.order_id));
        await sendEmail({ to: job.recipient, ...email, idempotencyKey: `outbox-${job.id}` });
      } else if (job.channel === "push") {
        await sendPush(job, await details(job.order_id));
      } else {
        throw new Error(`Unknown channel: ${String(job.channel)}`);
      }

      const { error: doneError } = await admin.rpc("notification_sent", { p_id: job.id });
      if (doneError) console.error("[notifications] could not mark sent:", doneError.message);
      result.sent++;
    } catch (e) {
      const message = (e instanceof Error ? e.message : String(e)).slice(0, 2000);
      const giveUp = job.attempts >= MAX_ATTEMPTS;
      await admin.rpc("notification_failed", { p_id: job.id, p_error: message });
      if (giveUp) result.failed++;
      else result.retrying++;
      console.error(
        `[notifications] ${job.channel} to ${job.recipient} failed (attempt ${job.attempts}/${MAX_ATTEMPTS}${giveUp ? ", giving up" : ", will retry"}): ${message}`,
      );
    }
  }

  if (jobs.length > 0) {
    console.info(
      `[notifications] processed ${jobs.length}: ${result.sent} sent, ${result.retrying} will retry, ${result.failed} failed`,
    );
  }
  return result;
}

let lastKick = 0;

/**
 * Sends what's due, in the background, at most every 10 s per server (Live polls every few seconds; claiming is
 * safe with several servers anyway). Call it from server actions / route handlers only.
 */
export function kickOutbox(force = false): void {
  const now = Date.now();
  if (!force && now - lastKick < 10_000) return;
  lastKick = now;
  try {
    after(async () => {
      await processOutbox({ limit: 10 }).catch((e) => console.error("[notifications]", e instanceof Error ? e.message : e));
    });
  } catch {
    // outside a request (tests, scripts): nothing to do
  }
}
