/*
 * EMAIL_MODE — where the app's emails go (pure rules, unit-tested; read by lib/notifications/email.ts and checked
 * when the server starts, instrumentation.ts):
 *
 *   inbox        (default) nothing leaves the computer: every email lands in the dev inbox /dev/inbox.
 *   resend-test  really sent through Resend (RESEND_API_KEY, from onboarding@resend.dev) but ALWAYS to EMAIL_TEST_TO
 *                (your own address), subject "[to <real recipient>] …"; a copy stays in the dev inbox.
 *   live         real recipients. Only in production, with a verified sender (RESEND_FROM_EMAIL on your own domain,
 *                Step 19) and a real APP_URL — never on localhost.
 *
 * Secrets stay in .env.local; nothing here prints a key.
 */
import { cleanEmail } from "@/lib/account/email";

export const EMAIL_MODES = ["inbox", "resend-test", "live"] as const;
export type EmailMode = (typeof EMAIL_MODES)[number];

export type EmailEnv = {
  EMAIL_MODE?: string;
  EMAIL_TEST_TO?: string;
  RESEND_API_KEY?: string;
  RESEND_FROM_EMAIL?: string;
  APP_URL?: string;
  NODE_ENV?: string;
};

export type EmailSetup =
  | { ok: true; mode: EmailMode; testTo: string | null; from: string }
  | { ok: false; mode: string; error: string };

export const TEST_SENDER = "onboarding@resend.dev";

const isLocal = (url: string | undefined) => {
  try {
    const h = new URL(url ?? "").hostname;
    return h === "localhost" || h.endsWith(".localhost") || h === "127.0.0.1" || h === "[::1]";
  } catch {
    return true; // no / bad APP_URL = treat as this computer
  }
};

/** Reads and checks the mode. A mode that can't work returns ok: false with the reason (the server refuses to start). */
export function emailSetup(env: EmailEnv): EmailSetup {
  const mode = (env.EMAIL_MODE ?? "").trim().toLowerCase() || "inbox";
  if (!(EMAIL_MODES as readonly string[]).includes(mode)) {
    return { ok: false, mode, error: `EMAIL_MODE must be one of ${EMAIL_MODES.join(" | ")} (got "${mode}").` };
  }
  const key = (env.RESEND_API_KEY ?? "").trim();
  if (mode === "inbox") return { ok: true, mode, testTo: null, from: TEST_SENDER };

  if (!key) return { ok: false, mode, error: `EMAIL_MODE=${mode} needs RESEND_API_KEY in .env.local.` };

  if (mode === "resend-test") {
    const to = cleanEmail(env.EMAIL_TEST_TO ?? "");
    if (!to) return { ok: false, mode, error: "EMAIL_MODE=resend-test needs EMAIL_TEST_TO (your own email address) in .env.local." };
    return { ok: true, mode, testTo: to, from: TEST_SENDER };
  }

  // live
  if (env.NODE_ENV !== "production") return { ok: false, mode, error: "EMAIL_MODE=live only works in production (npm run build + start on the real server)." };
  if (isLocal(env.APP_URL)) return { ok: false, mode, error: "EMAIL_MODE=live is never allowed on localhost: set APP_URL to the real address." };
  const from = cleanEmail(env.RESEND_FROM_EMAIL ?? "");
  if (!from || from === TEST_SENDER) {
    return { ok: false, mode, error: "EMAIL_MODE=live needs RESEND_FROM_EMAIL on your own verified domain (not onboarding@resend.dev)." };
  }
  return { ok: true, mode: "live", testTo: null, from };
}

/**
 * Where ONE email really goes. resend-test: always the test address, subject "[to rana@x.com] …", plus a dev inbox
 * copy. live: the real address (test domains such as example.com are skipped by the caller). inbox: nowhere.
 */
export function routeEmail(setup: Extract<EmailSetup, { ok: true }>, to: string, subject: string): {
  send: { to: string; subject: string } | null;
  inboxCopy: boolean;
} {
  if (setup.mode === "inbox") return { send: null, inboxCopy: true };
  if (setup.mode === "resend-test") return { send: { to: setup.testTo!, subject: `[to ${to}] ${subject}` }, inboxCopy: true };
  return { send: { to, subject }, inboxCopy: false };
}

/**
 * A short, readable reason from the outbox's last_error: Resend's own message ("Resend error 403: {…, \"message\": \"You can only
 * send testing emails to your own email address…\"}" → "You can only send…"), "skipped: order cancelled" → "order cancelled".
 */
export function emailErrorText(raw: string): string {
  let text = raw.replace(/^skipped: /, "").trim();
  const m = /^Resend error (\d+): ([\s\S]*)$/.exec(text);
  if (m) {
    try {
      const msg = (JSON.parse(m[2]) as { message?: unknown }).message;
      text = typeof msg === "string" && msg.trim() ? `${msg.trim()} (Resend ${m[1]})` : `Resend ${m[1]}`;
    } catch {
      text = `Resend ${m[1]}: ${m[2]}`;
    }
  }
  return text.length > 160 ? `${text.slice(0, 157)}…` : text;
}
