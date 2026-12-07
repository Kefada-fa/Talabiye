import { test } from "node:test";
import assert from "node:assert/strict";
import { PROOF_MAX_BYTES, PROOF_MAX_FILES, proofKind, proofRefusal } from "../lib/checkout/proof-file";
import { clientIp } from "../lib/net/client-ip";

const bytes = (...parts: (string | number[])[]) =>
  new Uint8Array(parts.flatMap((p) => (typeof p === "string" ? [...p].map((c) => c.charCodeAt(0)) : p)));

test("screenshots: the server trusts the bytes, not the claimed type — WebP and JPEG only", () => {
  assert.equal(proofKind(bytes("RIFF", [1, 2, 3, 4], "WEBPVP8 ")), "webp");
  assert.equal(proofKind(bytes([0xff, 0xd8, 0xff, 0xe0], "JFIF")), "jpg");
  assert.equal(proofKind(bytes([0x89], "PNG\r\n")), null); // PNG must be converted in the browser first
  assert.equal(proofKind(bytes([0, 0, 0, 0x18], "ftypheic")), null); // raw HEIC
  assert.equal(proofKind(bytes("<svg onload=alert(1)>")), null);
  assert.equal(proofKind(bytes("%PDF-1.7")), null);
  assert.equal(proofKind(bytes("RIFF", [1, 2, 3, 4], "WAVE")), null);
  assert.equal(proofKind(new Uint8Array()), null);
  assert.equal(PROOF_MAX_BYTES, 300 * 1024);
  assert.equal(PROOF_MAX_FILES, 2);
});

test("screenshots: database refusals map to the customer's message", () => {
  assert.equal(proofRefusal("proof_closed: This order is not waiting"), "closed");
  assert.equal(proofRefusal("proof_too_many: This order already has 2 screenshots"), "tooMany");
  assert.equal(proofRefusal("proof_rate_ip: Too many uploads"), "rateLimited");
  assert.equal(proofRefusal("proof_rate_order: Too many uploads for this order"), "rateLimited");
  assert.equal(proofRefusal("something else"), null);
  assert.equal(proofRefusal(undefined), null);
});

test("rate limits: the visitor's IP is the first x-forwarded-for entry; junk is ignored", () => {
  assert.equal(clientIp(new Headers({ "x-forwarded-for": "203.0.113.7, 10.0.0.1" })), "203.0.113.7");
  assert.equal(clientIp(new Headers({ "x-real-ip": "2001:db8::1" })), "2001:db8::1");
  assert.equal(clientIp(new Headers({ "x-forwarded-for": "<script>" })), null);
  assert.equal(clientIp(new Headers()), null);
});
