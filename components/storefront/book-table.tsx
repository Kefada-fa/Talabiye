"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { plural, t } from "@/lib/i18n";
import { BOOK, bookingDays, bookingMessage, clampPeople, waLink, type BookDay } from "@/lib/restaurant/book-table";
import type { Hours } from "@/lib/storefront/hours";

const b = t.book;
const weekday = new Intl.DateTimeFormat(t.locale, { weekday: "short", timeZone: "Asia/Beirut" });
const dayNum = new Intl.DateTimeFormat(t.locale, { day: "numeric", timeZone: "Asia/Beirut" });
const longDay = new Intl.DateTimeFormat(t.locale, { weekday: "short", day: "numeric", month: "short", timeZone: "Asia/Beirut" });
const clock = new Intl.DateTimeFormat(t.locale, { hour: "numeric", minute: "2-digit", timeZone: "Asia/Beirut" });

const chip = "inline-flex min-h-11 items-center justify-center rounded-full border px-4 text-sm font-semibold transition-colors";
const chipOn = "border-sf-accent bg-sf-accent text-sf-on-accent";
const chipOff = "border-sf-border bg-sf-surface text-sf-text hover:border-sf-text";
const field = "min-h-11 w-full rounded-xl border border-sf-border bg-sf-bg px-3 py-2 text-base text-sf-text";

/**
 * "Book a table": a button that opens a small sheet (people, day, time, first
 * name, note) and sends the request to the shop on WhatsApp. Nothing is
 * saved. Times = opening hours in Lebanon time (lib/restaurant/book-table.ts);
 * "Pause orders" / Busy don't matter (booking ≠ ordering).
 */
export function BookTable({
  shopName,
  whatsapp,
  hours,
  link,
  className,
}: {
  shopName: string;
  whatsapp: string;
  hours: Hours;
  link: string; // the shop page's address, ends the message ("via …")
  className: string; // the trigger's look (a button in the contact row, a link in the footer)
}) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={opener} type="button" className={className} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        {b.button}
      </button>
      {open && (
        <BookSheet
          shopName={shopName}
          whatsapp={whatsapp}
          hours={hours}
          link={link}
          onClose={() => {
            setOpen(false);
            opener.current?.focus();
          }}
        />
      )}
    </>
  );
}

function BookSheet({ shopName, whatsapp, hours, link, onClose }: { shopName: string; whatsapp: string; hours: Hours; link: string; onClose: () => void }) {
  const titleId = useId();
  const nameId = useId();
  const noteId = useId();
  const panel = useRef<HTMLDivElement>(null);
  // "Now" when the sheet opens (browser only — the sheet never renders on the server).
  const [now] = useState(() => Date.now());
  const days = useMemo(() => bookingDays(hours, now), [hours, now]);
  const firstOpen = days.find((d) => d.times.length > 0) ?? null;

  const [people, setPeople] = useState(2);
  const [dayIndex, setDayIndex] = useState<number | null>(firstOpen?.index ?? null);
  const [calendar, setCalendar] = useState(firstOpen !== null && firstOpen.index > 1);
  const [time, setTime] = useState<number | null>(null);
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState(false);
  const day: BookDay | null = dayIndex === null ? null : days[dayIndex];

  const close = useCallback(() => onClose(), [onClose]);

  // No page scroll behind, Esc closes, Tab stays inside.
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    panel.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") return close();
      if (e.key !== "Tab" || !panel.current) return;
      const f = [...panel.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input, textarea, [tabindex]:not([tabindex="-1"])')];
      if (!f.length) return;
      const first = f[0];
      const last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      document.removeEventListener("keydown", onKey);
    };
  }, [close]);

  const pickDay = (i: number) => {
    setDayIndex(i);
    setTime(null);
    setError(false);
  };
  const ready = day !== null && time !== null && name.trim() !== "";
  const message = ready ? bookingMessage(b.message, t.locale, { shop: shopName, people, at: time, name, note, link }) : "";
  const quick = [days[0], days[1]];

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center md:items-center">
      <button type="button" aria-label={b.close} tabIndex={-1} onClick={close} className="sf-fade absolute inset-0 h-full w-full cursor-default bg-black/45" />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="sf-rise relative flex max-h-[92dvh] w-full max-w-lg flex-col overflow-y-auto rounded-t-3xl bg-sf-bg text-sf-text shadow-2xl md:rounded-3xl"
        style={{ paddingBottom: "env(safe-area-inset-bottom, 0px)" }}
      >
        <header className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-sf-border bg-sf-bg px-4 py-3">
          <h2 id={titleId} className="font-sf-heading text-xl font-semibold">{b.title}</h2>
          <button type="button" data-autofocus onClick={close} aria-label={b.close} className="flex h-11 w-11 items-center justify-center rounded-full text-2xl hover:bg-sf-surface">
            ×
          </button>
        </header>

        <div className="flex flex-col gap-5 px-4 py-4">
          {/* People */}
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 text-sm font-semibold">{b.people}</legend>
            <div className="flex items-center gap-3">
              <button type="button" aria-label={b.fewer} disabled={people <= BOOK.minPeople} onClick={() => setPeople((n) => clampPeople(n - 1))}
                className="flex h-11 w-11 items-center justify-center rounded-full border border-sf-border text-xl font-bold disabled:opacity-40">−</button>
              <output aria-live="polite" className="min-w-24 text-center text-lg font-semibold tabular-nums">{plural(people, b.peopleValue)}</output>
              <button type="button" aria-label={b.more} disabled={people >= BOOK.maxPeople} onClick={() => setPeople((n) => clampPeople(n + 1))}
                className="flex h-11 w-11 items-center justify-center rounded-full border border-sf-border text-xl font-bold disabled:opacity-40">+</button>
            </div>
            <a href={waLink(whatsapp)} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 w-fit items-center text-sm font-semibold text-sf-accent-text underline underline-offset-4">
              {b.bigger}
            </a>
          </fieldset>

          {/* Day */}
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 text-sm font-semibold">{b.day}</legend>
            <div className="flex flex-wrap gap-2">
              {quick.map((d, i) => (
                <button key={d.key} type="button" aria-pressed={dayIndex === d.index} disabled={d.times.length === 0} onClick={() => { pickDay(d.index); setCalendar(false); }}
                  className={`${chip} ${dayIndex === d.index ? chipOn : chipOff} disabled:opacity-45 disabled:line-through`}>
                  {i === 0 ? b.today : b.tomorrow}
                  {d.times.length === 0 && <span className="ms-1 no-underline">· {b.closedDay}</span>}
                </button>
              ))}
              <button type="button" aria-expanded={calendar} onClick={() => setCalendar((c) => !c)}
                className={`${chip} ${dayIndex !== null && dayIndex > 1 ? chipOn : chipOff}`}>
                {dayIndex !== null && dayIndex > 1 ? longDay.format(days[dayIndex].at) : b.pickDate}
              </button>
            </div>
            {calendar && (
              <ul className="grid grid-cols-7 gap-1" aria-label={b.pickDate}>
                {days.map((d) => {
                  const closed = d.times.length === 0;
                  return (
                    <li key={d.key}>
                      <button type="button" disabled={closed} aria-pressed={dayIndex === d.index} aria-label={`${longDay.format(d.at)}${closed ? ` · ${b.closedDay}` : ""}`}
                        onClick={() => { pickDay(d.index); setCalendar(false); }}
                        className={`flex min-h-12 w-full flex-col items-center justify-center rounded-xl border text-xs leading-tight ${dayIndex === d.index ? chipOn : chipOff} disabled:border-transparent disabled:bg-transparent disabled:text-sf-muted disabled:line-through`}>
                        <span>{weekday.format(d.at)}</span>
                        <span className="text-sm font-semibold">{dayNum.format(d.at)}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </fieldset>

          {/* Time */}
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 text-sm font-semibold">{b.time}</legend>
            {day && day.times.length > 0 ? (
              <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                {day.times.map((x) => (
                  <li key={x}>
                    <button type="button" aria-pressed={time === x} onClick={() => { setTime(x); setError(false); }} className={`${chip} w-full px-2 ${time === x ? chipOn : chipOff}`}>
                      {clock.format(x)}
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-sf-muted">{b.noTimes}</p>
            )}
          </fieldset>

          {/* Name + note */}
          <div className="flex flex-col gap-1">
            <label htmlFor={nameId} className="text-sm font-semibold">{b.name}</label>
            <input id={nameId} name="first-name" aria-required="true" aria-invalid={error && name.trim() === "" ? true : undefined} className={field} value={name} maxLength={BOOK.nameMax} autoComplete="given-name" required onChange={(e) => { setName(e.target.value); setError(false); }} />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor={noteId} className="text-sm font-semibold">{b.note}</label>
            <textarea id={noteId} name="note" className={`${field} min-h-20`} value={note} maxLength={BOOK.noteMax} placeholder={b.notePlaceholder} onChange={(e) => setNote(e.target.value)} />
          </div>

          {error && <p role="alert" className="sf-notice text-sm">{b.missing}</p>}
          <div className="flex flex-col gap-2">
            <a
              href={ready ? waLink(whatsapp, message) : "#"}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => {
                if (!ready) {
                  e.preventDefault();
                  setError(true);
                }
              }}
              className="flex min-h-12 w-full items-center justify-center gap-2 rounded-full bg-sf-accent px-6 text-base font-semibold text-sf-on-accent"
            >
              <svg viewBox="0 0 24 24" className="h-5 w-5" fill="currentColor" aria-hidden>
                <path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm5.3 14.1c-.2.6-1.3 1.2-1.8 1.2-.5.1-1 .1-3.3-.7-2.8-1.1-4.6-3.9-4.7-4.1-.1-.2-1.1-1.5-1.1-2.8s.7-2 1-2.3c.2-.3.5-.3.7-.3h.5c.2 0 .4 0 .6.5l.9 2.1c.1.2.1.4 0 .5l-.3.5-.4.4c-.1.1-.3.3-.1.6.2.3.8 1.3 1.7 2.1 1.2 1 2.1 1.3 2.4 1.5.3.1.5.1.6-.1l.9-1c.2-.3.4-.2.6-.1l2 .9c.3.1.5.2.5.3.1.1.1.7-.1 1.3Z" />
              </svg>
              {b.send}
            </a>
            <p className="text-center text-xs text-sf-muted">{b.sendHint}</p>
          </div>
        </div>
      </div>
    </div>
  );
}
