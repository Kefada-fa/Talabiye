import { test } from "node:test";
import assert from "node:assert/strict";
import { BOOK, bookingDays, bookingMessage, bookingTimes, clampPeople, cleanText, hasOpenHours, waLink } from "../lib/restaurant/book-table";
import type { Hours } from "../lib/storefront/hours";
import { t } from "../lib/i18n";

// Friday 11 Dec 2026, 15:10 in Beirut (UTC+2 in winter) = 13:10 UTC.
const now = Date.UTC(2026, 11, 11, 13, 10);
const at = (d: number, h: number, m = 0) => Date.UTC(2026, 11, d, h - 2, m); // Beirut wall clock → moment
const hours: Hours = {
  fri: { open: true, from: "12:00", to: "15:30", from2: "18:00", to2: "23:30" },
  sat: { open: false },
  sun: { open: true, from: "09:00", to: "01:00" }, // past midnight
};
const clock = (ms: number) => new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Beirut" }).format(ms);

test("times: every 30 min inside opening hours, from now + 30 min, last one 1 h before closing", () => {
  const today = bookingTimes(hours, now, 0);
  // Lunch (12:00–15:30) is over (last 14:30 < 15:40); dinner 18:00 … 22:30.
  assert.deepEqual(today.map(clock), ["18:00", "18:30", "19:00", "19:30", "20:00", "20:30", "21:00", "21:30", "22:00", "22:30"]);
  assert.equal(today[0], at(11, 18)); // Beirut time, whatever this computer's clock says
  // Earlier today: both ranges are offered.
  const morning = bookingTimes(hours, at(11, 10), 0);
  assert.deepEqual(morning.slice(0, 6).map(clock), ["12:00", "12:30", "13:00", "13:30", "14:00", "14:30"]);
  assert.equal(morning.length, 6 + 10);
  // A time 29 minutes from now isn't offered, 30 is.
  assert.equal(bookingTimes(hours, at(11, 17, 31), 0)[0], at(11, 18, 30));
  assert.equal(bookingTimes(hours, at(11, 17, 30), 0)[0], at(11, 18));
});

test("times: closed days and days without hours give nothing; past midnight belongs to the day it started", () => {
  assert.deepEqual(bookingTimes(hours, now, 1), []); // Saturday: closed
  assert.deepEqual(bookingTimes(hours, now, 3), []); // Monday: not given
  assert.deepEqual(bookingTimes(null, now, 0), []);
  const sun = bookingTimes(hours, now, 2);
  assert.equal(clock(sun[0]), "09:00");
  assert.equal(sun.at(-1), at(14, 0)); // 01:00 closing − 1 h = midnight (Monday's date)
  assert.equal(sun.length, 31);
});

test("days: today … today + 30, named in Beirut; nothing outside", () => {
  const days = bookingDays(hours, now);
  assert.equal(days.length, BOOK.daysAhead + 1);
  assert.equal(days[0].key, "2026-12-11");
  assert.equal(days[1].key, "2026-12-12");
  assert.equal(days[30].key, "2027-01-10");
  assert.equal(days[1].times.length, 0);
  assert.deepEqual(bookingTimes(hours, now, 31), []);
  assert.deepEqual(bookingTimes(hours, now, -1), []);
  // 23:50 in Beirut is still "today" there, even though it's another hour in UTC.
  assert.equal(bookingDays(hours, at(11, 23, 50))[0].key, "2026-12-11");
  assert.equal(bookingDays(hours, at(12, 0, 10))[0].key, "2026-12-12");
});

test("message: the shop, people, Lebanon date + time, name, note, and where it came from", () => {
  const m = bookingMessage(t.book.message, "en-US", { shop: "Menu Bites", people: 4, at: at(11, 20), name: " Rami ", note: "birthday", link: "https://menu-demo.example.com" });
  assert.equal(
    m,
    "Hello Menu Bites, I'd like to book a table for 4 on Fri, Dec 11 at 8:00 PM.\nName: Rami\nNote: birthday\n(via https://menu-demo.example.com)",
  );
  const noNote = bookingMessage(t.book.message, "en-US", { shop: "X", people: 1, at: at(11, 20), name: "A", note: "   ", link: "https://x" });
  assert.ok(!noNote.includes("Note:"));
  // people are kept between 1 and 20
  assert.ok(bookingMessage(t.book.message, "en-US", { shop: "X", people: 99, at: at(11, 20), name: "A", note: "", link: "https://x" }).includes("for 20 on"));
});

test("WhatsApp link: digits only, everything encoded (Arabic, &, #, ?, new lines), decodes back exactly", () => {
  const text = "Hello & welcome #1?\nName: رامي\nNote: عيد ميلاد 🎂";
  const url = waLink("+961 70 000 000", text);
  assert.ok(url.startsWith("https://wa.me/96170000000?text="));
  const q = url.split("?text=")[1];
  assert.ok(!/[ &#?\n]/.test(q), "no raw spaces, &, #, ? or new lines");
  assert.ok(q.includes("%D8%B1")); // ر
  assert.equal(decodeURIComponent(q), text);
  assert.equal(waLink("+96170000000"), "https://wa.me/96170000000"); // "Bigger group? Message us": no message
});

test("customer text: names on one line, notes keep a line break, no control characters, cut to size", () => {
  assert.equal(cleanText("Ra\nmi\u0007  ", BOOK.nameMax), "Ra mi");
  assert.equal(cleanText("high chair\n\n\n\nterrace", BOOK.noteMax, false), "high chair\n\nterrace");
  assert.equal(cleanText("x".repeat(100), BOOK.nameMax).length, BOOK.nameMax);
  assert.equal([...cleanText("🎂".repeat(50), BOOK.nameMax)].length, BOOK.nameMax); // emoji are not cut in half
});

test("people 1–20; the button needs at least one open day", () => {
  assert.equal(clampPeople(0), 1);
  assert.equal(clampPeople(25), 20);
  assert.equal(clampPeople(Number.NaN), 1);
  assert.equal(hasOpenHours(hours), true);
  assert.equal(hasOpenHours({ sat: { open: false } }), false);
  assert.equal(hasOpenHours(null), false);
});

test("WhatsApp links everywhere: digits only, never wa.me/+961", async () => {
  const { waLink, waDigits, waShareLink } = await import("../lib/whatsapp");
  assert.equal(waDigits("+961 70 000 000"), "96170000000");
  assert.equal(waLink("+96170000000"), "https://wa.me/96170000000");
  assert.ok(!waLink("+961 3 123 456", "hi").includes("+"));
  assert.equal(waShareLink("a b"), "https://wa.me/?text=a%20b");
});
