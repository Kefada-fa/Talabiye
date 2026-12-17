import { test } from "node:test";
import assert from "node:assert/strict";
import { emailErrorText, emailSetup, routeEmail, TEST_SENDER } from "../lib/notifications/email-mode";

const KEY = "re_test_key";

test("email mode: inbox by default, even with a Resend key", () => {
  const s = emailSetup({ RESEND_API_KEY: KEY });
  assert.ok(s.ok && s.mode === "inbox");
  if (s.ok) assert.deepEqual(routeEmail(s, "rana@gmail.com", "Hi"), { send: null, inboxCopy: true });
});

test("email mode: unknown value refused", () => {
  const s = emailSetup({ EMAIL_MODE: "everyone" });
  assert.ok(!s.ok && /must be one of/.test(s.error));
});

test("resend-test: needs the key AND EMAIL_TEST_TO; every email goes to the test address with '[to …]'", () => {
  assert.ok(!emailSetup({ EMAIL_MODE: "resend-test", EMAIL_TEST_TO: "me@gmail.com" }).ok, "no key");
  const noTo = emailSetup({ EMAIL_MODE: "resend-test", RESEND_API_KEY: KEY });
  assert.ok(!noTo.ok && /EMAIL_TEST_TO/.test(noTo.error));
  assert.ok(!emailSetup({ EMAIL_MODE: "resend-test", RESEND_API_KEY: KEY, EMAIL_TEST_TO: "not an email" }).ok);
  const s = emailSetup({ EMAIL_MODE: " Resend-Test ", RESEND_API_KEY: KEY, EMAIL_TEST_TO: " Me@Gmail.com " });
  assert.ok(s.ok);
  if (!s.ok) return;
  assert.equal(s.from, TEST_SENDER);
  assert.deepEqual(routeEmail(s, "rana@example.com", "Your order GLOD-0013"), {
    send: { to: "me@gmail.com", subject: "[to rana@example.com] Your order GLOD-0013" },
    inboxCopy: true,
  });
});

test("live: production only, never localhost, verified sender (not onboarding@resend.dev)", () => {
  const base = { EMAIL_MODE: "live", RESEND_API_KEY: KEY, RESEND_FROM_EMAIL: "orders@talabiye.com", APP_URL: "https://talabiye.com", NODE_ENV: "production" };
  const ok = emailSetup(base);
  assert.ok(ok.ok && ok.mode === "live" && ok.from === "orders@talabiye.com");
  if (ok.ok) assert.deepEqual(routeEmail(ok, "rana@gmail.com", "Hi"), { send: { to: "rana@gmail.com", subject: "Hi" }, inboxCopy: false });
  assert.ok(!emailSetup({ ...base, NODE_ENV: "development" }).ok, "dev server");
  for (const url of ["http://localhost:3000", "http://glow-demo.localhost:3000", "http://127.0.0.1:3000", "", "nonsense"]) {
    assert.ok(!emailSetup({ ...base, APP_URL: url }).ok, url);
  }
  assert.ok(!emailSetup({ ...base, RESEND_FROM_EMAIL: TEST_SENDER }).ok, "test sender");
  assert.ok(!emailSetup({ ...base, RESEND_FROM_EMAIL: "" }).ok, "no sender");
  assert.ok(!emailSetup({ ...base, RESEND_API_KEY: "" }).ok, "no key");
});

test("Resend errors become a short readable reason (never the raw JSON)", () => {
  const raw = 'Resend error 403: {"statusCode":403,"message":"You can only send testing emails to your own email address.","name":"validation_error"}';
  assert.equal(emailErrorText(raw), "You can only send testing emails to your own email address. (Resend 403)");
  assert.equal(emailErrorText("Resend error 500: <html>oops"), "Resend 500: <html>oops");
  assert.equal(emailErrorText("skipped: order cancelled"), "order cancelled");
  assert.ok(emailErrorText("x".repeat(500)).length <= 160);
});
