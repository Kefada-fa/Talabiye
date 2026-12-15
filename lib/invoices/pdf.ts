import "server-only";
import { existsSync } from "node:fs";
import type { Browser } from "puppeteer-core";
import { createAdminClient } from "@/lib/supabase/admin";
import { signRender, type RenderKind } from "./render-token";
import { pdfFingerprint, pdfPath } from "./pdf-key";

/*
 * PDF maker (Step 13.2): a headless Chrome opens the signed render page and prints it.
 *   - hosting (Vercel / AWS Lambda): @sparticuz/chromium (a small Chromium made for servers)
 *   - this computer: PDF_CHROME_PATH, else the installed Chrome / Edge
 * PDFs are cached in the PRIVATE "invoices" bucket under a fingerprint of everything drawn (pdf-key.ts):
 * any change = a new file; the older files of that order + kind are deleted.
 */

const LOCAL_BROWSERS = [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
];

const onServerless = () => !!(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);

async function launch(): Promise<Browser> {
  const puppeteer = (await import("puppeteer-core")).default;
  if (onServerless() && !process.env.PDF_CHROME_PATH) {
    const chromium = (await import("@sparticuz/chromium")).default;
    return puppeteer.launch({ args: chromium.args, executablePath: await chromium.executablePath(), headless: true });
  }
  const path = process.env.PDF_CHROME_PATH || LOCAL_BROWSERS.find((p) => existsSync(p));
  if (!path) throw new Error("pdf_no_browser: install Chrome or Edge, or set PDF_CHROME_PATH");
  return puppeteer.launch({ executablePath: path, headless: true, args: ["--no-first-run", "--no-default-browser-check"] });
}

/** Where the PDF maker's browser opens our own pages: APP_URL (else the request's own address). */
function appOrigin(fallback: string): string {
  return (process.env.APP_URL || fallback).replace(/\/+$/, "");
}

/** Prints one sheet to PDF bytes. */
async function render(orderId: string, kind: RenderKind, origin: string): Promise<Uint8Array> {
  const token = signRender(orderId, kind);
  if (!token) throw new Error("pdf_no_secret: SUPABASE_SECRET_KEY or CHECKOUT_FORM_SECRET is missing");
  const browser = await launch();
  try {
    const page = await browser.newPage();
    await page.emulateMediaType("print");
    const res = await page.goto(`${appOrigin(origin)}/render/invoice/${orderId}?k=${encodeURIComponent(token)}`, {
      waitUntil: "networkidle0",
      timeout: 30_000,
    });
    if (!res || !res.ok()) throw new Error(`pdf_render_failed: ${res?.status() ?? "no answer"}`);
    // A refused / missing order still answers 200 (the page streams its 404): print only a real sheet.
    if (!(await page.$("[data-pdf]"))) throw new Error("pdf_render_failed: no sheet on the page");
    await page.evaluate(() => document.fonts.ready);
    if (kind === "receipt") {
      // 80 mm roll: one page exactly as long as the receipt.
      const height = await page.evaluate(() => Math.ceil(document.querySelector(".kitchen-ticket")?.getBoundingClientRect().height ?? 600) + 16);
      return await page.pdf({ width: "80mm", height: `${height}px`, printBackground: true, margin: { top: 0, right: 0, bottom: 0, left: 0 } });
    }
    return await page.pdf({ format: "A4", printBackground: true, margin: { top: 0, right: 0, bottom: 0, left: 0 } });
  } finally {
    await browser.close().catch(() => {});
  }
}

/**
 * The PDF of one order: from the cache when nothing on it changed, else made now (and cached).
 * `drawn` = exactly what the sheet shows (the built invoice + theme + colours, or the receipt data).
 */
export async function invoicePdf(p: { shopId: string; orderId: string; kind: RenderKind; drawn: unknown; origin: string }): Promise<Uint8Array> {
  const admin = createAdminClient();
  const path = pdfPath(p.shopId, p.orderId, p.kind, pdfFingerprint(p.kind, p.drawn));
  if (admin) {
    const { data } = await admin.storage.from("invoices").download(path);
    if (data) return new Uint8Array(await data.arrayBuffer());
  }
  const bytes = await render(p.orderId, p.kind, p.origin);
  if (admin) {
    const bucket = admin.storage.from("invoices");
    const { error } = await bucket.upload(path, bytes, { contentType: "application/pdf", upsert: true });
    if (!error) {
      // Older versions of this order's PDF (same kind) are out of date: remove them.
      const { data: list } = await bucket.list(`${p.shopId}/${p.orderId}`, { limit: 100 });
      const old = (list ?? []).map((f) => `${p.shopId}/${p.orderId}/${f.name}`).filter((f) => f !== path && f.split("/").pop()!.startsWith(`${p.kind}-`));
      if (old.length > 0) await bucket.remove(old);
    }
  }
  return bytes;
}
