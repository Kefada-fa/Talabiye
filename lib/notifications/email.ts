import "server-only";
import { brand } from "@/config/brand";
import { saveDevMail } from "./dev-inbox";
import { isTestAddress } from "./test-address";

/**
 * Sends one email.
 *
 * - With RESEND_API_KEY set: sends through Resend (https://resend.com).
 * - Without it (local testing): prints the email to the server console
 *   and reports success, so you can test the whole flow without an account.
 *   In development it is ALSO saved to the dev inbox: http://localhost:3000/dev/inbox
 *
 * RESEND_API_KEY is SERVER-ONLY. Never prefix it with NEXT_PUBLIC_.
 * RESEND_FROM_EMAIL must be an address on a domain you verified in Resend.
 * Until you verify one, "onboarding@resend.dev" can only send to the
 * email address of your own Resend account.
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
  const apiKey = process.env.RESEND_API_KEY;

  if (!apiKey) {
    await saveDevMail({ to: options.to, subject: options.subject, text: options.text, html: options.html, attachments: options.attachments }).catch((e) =>
      console.error("[email] dev inbox:", e instanceof Error ? e.message : e),
    );
    console.info(
      [
        "",
        "📧 [email — not sent, no RESEND_API_KEY; logged instead]",
        `To:      ${options.to}`,
        `Subject: ${options.subject}`,
        ...(options.attachments?.length ? [`Files:   ${options.attachments.map((a) => a.filename).join(", ")}`] : []),
        "----------------------------------------",
        options.text,
        "----------------------------------------",
        "",
      ].join("\n"),
    );
    return;
  }

  // Reserved test domains (demo customers: @example.com, @example.test…) never receive mail: don't send.
  if (isTestAddress(options.to)) {
    console.info(`[email] skipped test address ${options.to}: ${options.subject}`);
    return;
  }

  const fromAddress = process.env.RESEND_FROM_EMAIL || "onboarding@resend.dev";

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "Idempotency-Key": options.idempotencyKey,
    },
    body: JSON.stringify({
      from: `${(options.fromName ?? brand.name).replace(/[<>"\r\n]/g, "")} <${fromAddress}>`,
      to: [options.to],
      subject: options.subject,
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
