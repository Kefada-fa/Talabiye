"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { checkCodeAction, sendCodeAction } from "@/app/[slug]/account/actions";
import { fill, t } from "@/lib/i18n";
import { cleanCode, cleanEmail } from "@/lib/account/email";

/**
 * My account sign-in: 1) email → "If this email has orders, a code is on its way" (never says
 * whether it has an account), 2) the 6-digit code → signed in on this device (90 days).
 */
const A = t.account;
const input = "min-h-12 w-full rounded-xl border border-sf-border bg-sf-bg px-4 text-sf-text";
const main = "inline-flex min-h-12 w-full items-center justify-center rounded-full bg-sf-accent px-6 font-semibold text-sf-on-accent disabled:opacity-60";
const link = "min-h-11 text-sm font-medium text-sf-accent-text underline underline-offset-4";

export function AccountSignIn({ slug }: { slug: string }) {
  const router = useRouter();
  const [step, setStep] = useState<"email" | "code">("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const emailId = useId();
  const codeId = useId();

  function send(again = false) {
    setError(null);
    const clean = cleanEmail(email);
    if (!clean) return setError(A.errors.email);
    start(async () => {
      const r = await sendCodeAction(slug, clean);
      if (!r.ok) return setError(r.error);
      setEmail(clean);
      setStep("code");
      setCode("");
      setNote(again ? A.sentAgain : null);
    });
  }

  function check() {
    setError(null);
    const clean = cleanCode(code);
    if (!clean) return setError(A.errors.codeShape);
    start(async () => {
      const r = await checkCodeAction(slug, email, clean);
      if (!r.ok) return setError(r.error);
      router.refresh();
    });
  }

  if (step === "email") {
    return (
      <form
        className="flex w-full max-w-sm flex-col gap-3 text-start"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <label htmlFor={emailId} className="font-semibold">{A.emailLabel}</label>
        <input
          id={emailId}
          type="email"
          inputMode="email"
          autoComplete="email"
          dir="ltr"
          maxLength={254}
          required
          className={input}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <button type="submit" disabled={pending} className={main}>{pending ? t.common.loading : A.sendCode}</button>
        {error && <p role="alert" className="sf-notice rounded-xl p-3 text-sm font-semibold">{error}</p>}
        <p className="text-xs text-sf-muted">{A.emailHelp}</p>
      </form>
    );
  }

  return (
    <form
      className="flex w-full max-w-sm flex-col gap-3 text-start"
      onSubmit={(e) => {
        e.preventDefault();
        check();
      }}
    >
      <p role="status" className="sf-notice rounded-xl p-3 text-sm">{fill(A.sent, { email })}</p>
      {note && <p className="text-sm text-sf-muted">{note}</p>}
      <label htmlFor={codeId} className="font-semibold">{A.codeLabel}</label>
      <input
        id={codeId}
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9 ]*"
        maxLength={7}
        dir="ltr"
        required
        className={`${input} text-center text-2xl tracking-[0.4em] tabular-nums`}
        value={code}
        onChange={(e) => setCode(e.target.value.replace(/[^0-9 ]/g, ""))}
      />
      <button type="submit" disabled={pending} className={main}>{pending ? t.common.loading : A.signIn}</button>
      {error && <p role="alert" className="sf-notice rounded-xl p-3 text-sm font-semibold">{error}</p>}
      <div className="flex flex-wrap justify-between gap-2">
        <button type="button" className={link} disabled={pending} onClick={() => send(true)}>{A.resend}</button>
        <button type="button" className={link} disabled={pending} onClick={() => { setStep("email"); setError(null); }}>{A.otherEmail}</button>
      </div>
    </form>
  );
}
