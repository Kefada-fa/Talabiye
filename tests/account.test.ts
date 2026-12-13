import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanCode, cleanEmail, maskEmail } from "../lib/account/email";

test("customer emails: cleaned like the database (lower case, trimmed, simple shape)", () => {
  assert.equal(cleanEmail("  Rami@Gmail.COM "), "rami@gmail.com");
  assert.equal(cleanEmail("o'neil+shop@mail.example.test"), "o'neil+shop@mail.example.test");
  for (const bad of ["", "rami", "rami@", "@gmail.com", "rami@gmail", "ra mi@gmail.com", "rami@@gmail.com", "rami..x@gmail.com", "<b>@x.com", `${"a".repeat(65)}@x.com`, `a@${"b".repeat(250)}.com`, null, 5]) {
    assert.equal(cleanEmail(bad), null, String(bad));
  }
});

test("sign-in codes: exactly 6 digits (spaces ignored)", () => {
  assert.equal(cleanCode("123456"), "123456");
  assert.equal(cleanCode(" 123 456 "), "123456");
  for (const bad of ["12345", "1234567", "12a456", "", null]) assert.equal(cleanCode(bad), null, String(bad));
});

test("masked email keeps the domain", () => {
  assert.equal(maskEmail("rami@gmail.com"), "r•••@gmail.com");
});
