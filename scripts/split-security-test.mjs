// Splits supabase/tests/security_test.sql into PARTS smaller files the Supabase SQL Editor can finish
// (it gives up after ~58 s and the test then keeps running on the server, holding tables).
// Every part keeps ALL the helpers / setup; only the test rows ("insert into sec_results …") are shared out,
// so each part runs on its own. Run after changing security_test.sql:  node scripts/split-security-test.mjs
import { readFileSync, writeFileSync } from "node:fs";

const PARTS = 3;
const SRC = "supabase/tests/security_test.sql";
const src = readFileSync(SRC, "utf8");

// Cut the script into top-level statements (outside quotes, dollar-quotes and comments).
function statements(sql) {
  const out = [];
  let start = 0;
  let i = 0;
  let dollar = null;
  while (i < sql.length) {
    const c = sql[i];
    if (dollar) {
      if (sql.startsWith(dollar, i)) { i += dollar.length; dollar = null; } else i++;
      continue;
    }
    if (c === "-" && sql[i + 1] === "-") { const e = sql.indexOf("\n", i); i = e < 0 ? sql.length : e + 1; continue; }
    if (c === "/" && sql[i + 1] === "*") { const e = sql.indexOf("*/", i + 2); i = e < 0 ? sql.length : e + 2; continue; }
    if (c === "'") { i++; while (i < sql.length) { if (sql[i] === "'" && sql[i + 1] === "'") i += 2; else if (sql[i] === "'") { i++; break; } else i++; } continue; }
    if (c === "$") {
      const m = /^\$[A-Za-z_]*\$/.exec(sql.slice(i, i + 40));
      if (m) { dollar = m[0]; i += dollar.length; continue; }
    }
    if (c === ";") { out.push(sql.slice(start, i + 1)); start = i + 1; }
    i++;
  }
  if (sql.slice(start).trim()) out.push(sql.slice(start));
  return out;
}

const all = statements(src);
const strip = (s) => s.replace(/^(\s*--[^\n]*\n|\s+)*/, "");
const isTest = (s) => /^insert into sec_results \(who, test, result\) values/i.test(strip(s));
const tests = all.filter(isTest);
// Share the test statements out by size (each part about the same number of characters).
const total = tests.reduce((a, s) => a + s.length, 0);
const partOf = new Map();
let acc = 0;
for (const s of tests) {
  partOf.set(s, Math.min(PARTS - 1, Math.floor((acc / total) * PARTS)));
  acc += s.length;
}

for (let p = 0; p < PARTS; p++) {
  const body = all.filter((s) => !isTest(s) || partOf.get(s) === p).join("");
  const head = `-- =====================================================================\n-- SECURITY TEST — PART ${p + 1} OF ${PARTS} (made by scripts/split-security-test.mjs from security_test.sql;\n-- do not edit by hand). Run the parts ONE AT A TIME in the SQL Editor; every row must say PASS.\n-- Press Run ONCE and wait for the result (about half a minute).\n-- =====================================================================\n`;
  writeFileSync(`supabase/tests/security_test_part${p + 1}.sql`, head + body);
}
console.log(`${tests.length} test blocks → ${PARTS} parts`);
