import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { fill, t } from "@/lib/i18n";
import { devInboxOn, readDevMail } from "@/lib/notifications/dev-inbox";
import { emailSetup } from "@/lib/notifications/email-mode";

/*
 * DEV INBOX (development only): the emails the app would have sent (sign-in codes…), newest first.
 * In production this page doesn't exist (404).
 */
export const metadata: Metadata = { title: t.devInbox.title, robots: { index: false, follow: false } };

const D = t.devInbox;
const when = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "medium", timeZone: "Asia/Beirut" });

export default function DevInboxPage() {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-4">
      <h1 className="text-2xl font-bold">{D.title}</h1>
      <Suspense fallback={<p>{t.common.loading}</p>}>
        <Inbox />
      </Suspense>
    </main>
  );
}

async function Inbox() {
  await connection();
  if (!devInboxOn()) notFound();
  const setup = emailSetup(process.env);
  const mode = setup.ok
    ? fill(D.mode[setup.mode], { to: setup.testTo ?? "" })
    : fill(D.mode.broken, { error: setup.error });
  // inbox mode: the short intro + the mode; other modes: ONLY the mode line (emails really go out).
  const banner = setup.ok && setup.mode === "inbox" ? (
    <>
      <p className="text-sm text-neutral-600">{D.intro}</p>
      <p role="status" className="rounded-xl bg-neutral-100 p-3 text-sm font-semibold">{mode}</p>
    </>
  ) : <p role="status" className={`rounded-xl p-3 text-sm font-semibold ${setup.ok && setup.mode === "inbox" ? "bg-neutral-100" : "bg-amber-100"}`}>{mode}</p>;
  const mails = await readDevMail();
  if (mails.length === 0) return <>{banner}<p className="rounded-xl border p-4">{D.empty}</p></>;
  return (
    <>
    {banner}
    <ul className="flex flex-col gap-4">
      {mails.map((m) => (
        <li key={m.id} className="flex flex-col gap-2 rounded-xl border p-4">
          <p className="text-xs text-neutral-500">{when.format(Date.parse(m.at))}</p>
          <p className="font-semibold">{m.subject}</p>
          <p className="text-sm">{fill(D.to, { to: m.to })}</p>
          <details>
            <summary className="min-h-11 cursor-pointer content-center text-sm font-semibold">{D.showEmail}</summary>
            {/* The email's own HTML, in a sandbox (no scripts, no forms, no links that run). */}
            <iframe title={m.subject} sandbox="" srcDoc={m.html} className="h-96 w-full rounded-lg border" />
          </details>
          {(m.files ?? []).map((f) => (
            <a key={f.name} href={`/dev/inbox/file/${f.name}`} className="inline-flex min-h-11 items-center text-sm font-semibold underline">
              📎 {fill(D.file, { name: f.filename ?? f.name, kb: Math.max(1, Math.round(f.size / 1024)) })}
            </a>
          ))}
          <pre className="whitespace-pre-wrap break-words rounded-lg bg-neutral-100 p-3 text-sm">{m.text}</pre>
        </li>
      ))}
    </ul>
    </>
  );
}
