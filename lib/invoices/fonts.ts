import { Noto_Naskh_Arabic } from "next/font/google";

/**
 * Step 13.6: the Arabic font of the invoice, gift slip, receipt and their PDFs. Listed AFTER the theme's Latin font,
 * so Latin text and numbers keep the theme's look and Arabic letters use Noto Naskh Arabic — also on servers with
 * no Arabic font installed (the PDF maker on Vercel). preload: false = downloaded only by Arabic sheets.
 */
const naskh = Noto_Naskh_Arabic({ subsets: ["arabic"], display: "swap", preload: false, weight: ["400", "500", "600", "700"], variable: "--font-inv-arabic",
  // No built-in fallback font: it would also catch LATIN letters (they must fall through to the theme font).
  adjustFontFallback: false, fallback: [] });

export const INVOICE_ARABIC_VAR = naskh.variable;
export const INVOICE_ARABIC_FAMILY = "var(--font-inv-arabic)";
