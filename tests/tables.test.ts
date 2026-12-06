import { test } from "node:test";
import assert from "node:assert/strict";

process.env.CHECKOUT_FORM_SECRET = "unit-test-secret";

import { newDevice, readDevice, readTable, signDevice, signTable, TABLE_CODE, TABLE_COOKIE_MAX_AGE, type TableToken } from "../lib/restaurant/table-token";
import { liveRounds, readBillView } from "../lib/restaurant/table-bill";
import { liveBillRounds, tableState, type BoardBill, type BoardTable } from "../lib/backoffice/tables-types";

const shop = "11111111-1111-4111-8111-111111111111";
const now = 1_800_000_000_000;
const tok: TableToken = { shopId: shop, code: "5".repeat(32), device: newDevice(), bill: null, table: "T5", at: now };

test("table cookie: signed → read back; device ids are 32 hex", () => {
  assert.match(tok.device, TABLE_CODE);
  assert.notEqual(newDevice(), newDevice());
  const s = signTable(tok)!;
  assert.deepEqual(readTable(s, shop, now), tok);
  const withBill = { ...tok, bill: "22222222-2222-4222-8222-222222222222" };
  assert.deepEqual(readTable(signTable(withBill), shop, now), withBill);
});

test("table cookie: tampered, other shop, expired, future or malformed = nothing", () => {
  const s = signTable(tok)!;
  const [data, sig] = s.split(".");
  const other = Buffer.from(JSON.stringify({ s: shop, c: "3".repeat(32), d: tok.device, b: null, n: "T3", a: now })).toString("base64url");
  assert.equal(readTable(`${other}.${sig}`, shop, now), null); // data changed, old signature
  assert.equal(readTable(`${data}.${sig.slice(0, -2)}xx`, shop, now), null);
  assert.equal(readTable(s, "99999999-9999-4999-8999-999999999999", now), null);
  assert.equal(readTable(s, shop, now + TABLE_COOKIE_MAX_AGE * 1000 + 1), null);
  assert.equal(readTable(s, shop, now - 120_000), null); // made "in the future"
  assert.equal(readTable(null, shop, now), null);
  assert.equal(readTable("abc", shop, now), null);
  assert.equal(readTable("x".repeat(3000), shop, now), null);
  assert.equal(readTable(signTable({ ...tok, code: "XYZ" }), shop, now), null);
  assert.equal(readTable(signTable({ ...tok, bill: "not-a-uuid" }), shop, now), null);
  assert.equal(readTable(signTable({ ...tok, table: "t5<b>" }), shop, now), null);
});

test("table cookie: another secret can't be read", () => {
  const s = signTable(tok)!;
  process.env.CHECKOUT_FORM_SECRET = "another-secret";
  try {
    assert.equal(readTable(s, shop, now), null);
  } finally {
    process.env.CHECKOUT_FORM_SECRET = "unit-test-secret";
  }
});

test("bill view: reads the database reply; bad data = null or safe defaults", () => {
  assert.equal(readBillView(null), null);
  assert.equal(readBillView({ ok: false }), null);
  const v = readBillView({
    ok: true,
    bill_id: "b1",
    table: "T5",
    check_number: 3,
    subtotal: "20.5",
    service_pct: 10,
    service: 2.05,
    tva: { rate: 11, included: true, amount: 2.23 },
    total: 22.55,
    bill_asked: true,
    rounds: [
      { id: "r1", round: 1, mine: true, state: "served", subtotal: 12, total: 12, lines: [{ name: "Falafel", quantity: 2, total: 12, addons: ["Extra sauce", 5], deal: [{ step: "Drink", item: "Cola" }] }] },
      { id: "r2", round: 2, state: "expired", lines: [] },
      { id: "r3", round: 3, state: "weird" },
    ],
  })!;
  assert.equal(v.open, true);
  assert.equal(v.subtotal, 20.5);
  assert.equal(v.billAsked, true);
  assert.equal(v.waiterCalled, false);
  assert.deepEqual(v.tva, { rate: 11, included: true, amount: 2.23 });
  assert.deepEqual(v.rounds[0].lines[0].addons, ["Extra sauce"]);
  assert.deepEqual(v.rounds[0].lines[0].deal, [{ step: "Drink", item: "Cola" }]);
  assert.equal(v.rounds[1].mine, false);
  assert.equal(v.rounds[2].state, "sent");
  assert.deepEqual(liveRounds(v).map((r) => r.id), ["r1", "r3"]);
  assert.equal(readBillView({ ok: true, bill_id: "b1", ended: true })!.open, false);
});

test("board: tile state order = Waiter! > Bill asked > Needs OK > Open bill > Free", () => {
  const t: BoardTable = { id: "t", name: "T1", seats: 2, zone: null, visible: true, waiterCalled: false };
  const round = (kitchen: string, status: string) => ({ kitchen, status }) as unknown as BoardBill["rounds"][number];
  const bill = (rounds: BoardBill["rounds"], billAsked = false) => ({ rounds, billAsked }) as unknown as BoardBill;
  assert.equal(tableState(t, undefined), "free");
  assert.equal(tableState(t, bill([round("new", "pending")])), "open");
  assert.equal(tableState(t, bill([round("held", "unconfirmed")])), "needs_ok");
  assert.equal(tableState(t, bill([round("held", "unconfirmed")], true)), "bill");
  assert.equal(tableState({ ...t, waiterCalled: true }, undefined), "waiter");
  assert.equal(liveBillRounds(bill([round("done", "pending"), round("held", "cancelled"), round("new", "refused")])).length, 1);
});

test("device cookie: same id back for this shop only; forged or another shop's = nothing", () => {
  const dev = newDevice();
  const s = signDevice(shop, dev)!;
  assert.equal(readDevice(s, shop), dev);
  assert.equal(readDevice(s, "99999999-9999-4999-8999-999999999999"), null);
  assert.equal(readDevice(`${"0".repeat(32)}.${s.split(".")[1]}`, shop), null); // someone else's id with this signature
  assert.equal(readDevice(dev, shop), null);
  assert.equal(readDevice(null, shop), null);
  assert.equal(signDevice(shop, "nope"), null);
});
