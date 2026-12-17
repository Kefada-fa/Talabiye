import "server-only";
import { brand } from "@/config/brand";
import { saveDevMail } from "./dev-inbox";
import { isTestAddress } from "./test-address";
import { emailSetup, routeEmail } from "./email-mode";

/**
 * Sends one email, following EMAIL_MODE (lib/notifications/email-mode.ts):
 * - inbox (default): never sent; saved to the dev inbox (http://localhost:3000/dev/inbox) in development.
 * - resend-test: sent through Resend from onboarding@resend.dev, but ONLY to EMAIL_TEST_TO (subject "[to <real
 *   recipient>] …"), with a dev inbox copy.
 * - live (production only, verified RESEND_FROM_EMAIL): real recipients; test domains (example.com…) are skipped.
 *
 * RESEND_API_KEY is SERVER-ONLY (.env.local). Never prefix it with NEXT_PUBLIC_, never log it.
 * A Resend refusal throws: the outbox keeps the message in last_error and retries.
 */
export async function sendEmail(options: {
  to: string;
  subject: string;
  text: string;
  html: string;
  idempotencyKey: string; // same key = Resend won't send twice
  /** Files to attach (e.g. the invoice PDF). */
  attachments?: { filename: string; content: Uint8Array }[];
  /** The sender's display name (default: the platform's name), e.g. "Glow Beauty (via Talabiye)". */
  fromName?: string;
}): Promise<void> {
  const setup = emailSetup(process.env);
  if (!setup.ok) throw new Error(`email setup: ${setup.error}`); // the server also refuses to start (instrumentation.ts)
  const route = routeEmail(setup, options.to, options.subject);

  if (route.inboxCopy) {
    await saveDevMail({ to: options.to, subject: options.subject, text: options.text, html: options.html, attachments: options.attachments }).catch((e) =>
      console.error("[email] dev inbox:", e instanceof Error ? e.message : e),
    );
  }
  if (!route.send) {
    console.info(`📧 [email — EMAIL_MODE=inbox, not sent] to ${options.to}: ${options.subject}${options.attachments?.length ? ` (+ ${options.attachments.map((a) => a.filename).join(", ")})` : ""}`);
    return;
  }

  // live: reserved test domains (demo customers: @example.com, @example.test…) never receive mail.
  if (setup.mode === "live" && isTestAddress(options.to)) {
    console.info(`[email] skipped test address ${options.to}: ${options.subject}`);
    return;
  }

  const apiKey = process.env.RESEND_API_KEY ?? "";
  const fromAddress = setup.from;

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "Idempotency-Key": options.idempotencyKey,
    },
    body: JSON.stringify({
      from: `${(options.fromName ?? brand.name).replace(/[<>"\r\n]/g, "")} <${fromAddress}>`,
      to: [route.send.to],
      subject: route.send.subject,
      text: options.text,
      html: options.html,
      ...(options.attachments?.length
        ? { attachments: options.attachments.map((a) => ({ filename: a.filename, content: Buffer.from(a.content).toString("base64") })) }
        : {}),
    }),
    signal: AbortSignal.timeout(15_000),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Resend error ${res.status}: ${body.slice(0, 500)}`);
  }
}
