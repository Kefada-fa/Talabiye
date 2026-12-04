/**
 * Link in bio (<shop>/links): big buttons made for the Instagram bio.
 * Saved in shops.link_bio (owners, Settings → Shop info). null = the
 * automatic buttons. Same rules as the database (private.link_bio_ok).
 */
import type { Localized } from "../i18n/owner-text";
import { target as readTarget, type LinkTarget } from "./section-types";
import { customLinkProblem } from "./link-picker";
import { hasHtmlTag } from "./safety";

export const BIO_KINDS = ["shop", "new", "sale", "whatsapp", "instagram", "tiktok", "facebook", "custom"] as const;
export type BioKind = (typeof BIO_KINDS)[number];
export type BioButton = { kind: BioKind; label: Localized | null; target?: LinkTarget };
export type LinkBio = { on: boolean; buttons: BioButton[] };
export const BIO_MAX_BUTTONS = 12;
export const BIO_LABEL_MAX = 40;

const loc = (x: unknown): Localized | null => {
  if (!x || typeof x !== "object" || Array.isArray(x)) return null;
  const out: Localized = {};
  for (const k of ["en", "ar", "fr"] as const) {
    const v = (x as Record<string, unknown>)[k];
    if (typeof v === "string" && v.trim()) out[k] = v.trim().slice(0, BIO_LABEL_MAX);
  }
  return Object.keys(out).length ? out : null;
};

/** The automatic page (nothing saved yet). */
export const DEFAULT_BIO: LinkBio = {
  on: true,
  buttons: (["shop", "new", "sale", "whatsapp", "instagram", "tiktok", "facebook"] as const).map((kind) => ({ kind, label: null })),
};

export function readLinkBio(raw: unknown): LinkBio {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return DEFAULT_BIO;
  const o = raw as Record<string, unknown>;
  const buttons = (Array.isArray(o.buttons) ? o.buttons : [])
    .slice(0, BIO_MAX_BUTTONS)
    .map((b): BioButton | null => {
      const x = (b && typeof b === "object" ? b : {}) as Record<string, unknown>;
      if (!(BIO_KINDS as readonly unknown[]).includes(x.kind)) return null;
      const kind = x.kind as BioKind;
      return kind === "custom" ? { kind, label: loc(x.label), target: readTarget(x.target) } : { kind, label: loc(x.label) };
    })
    .filter((b): b is BioButton => !!b);
  return { on: o.on !== false, buttons };
}

/** What a shop can actually show for each kind (a button without a place to go is skipped). */
export type BioShop = { whatsappNumber: string | null; instagram: string | null; tiktok: string | null; facebook: string | null; hasNew: boolean; hasSale: boolean };

export function bioButtonUsable(b: BioButton, shop: BioShop): boolean {
  switch (b.kind) {
    case "shop": return true;
    case "new": return shop.hasNew;
    case "sale": return shop.hasSale;
    case "whatsapp": return !!shop.whatsappNumber;
    case "instagram": return !!shop.instagram;
    case "tiktok": return !!shop.tiktok;
    case "facebook": return !!shop.facebook;
    case "custom": return !!b.label && !!b.target && b.target.to !== "none";
  }
}

export const BIO_MAX_CUSTOM = 6;

/** Problems before saving (empty = fine). Same limits as the database. */
export function linkBioProblems(bio: LinkBio, msg: { tooMany: string; customLabel: string; customTarget: string; label: string; link: string }): string[] {
  const out: string[] = [];
  if (bio.buttons.length > BIO_MAX_BUTTONS || bio.buttons.filter((b) => b.kind === "custom").length > BIO_MAX_CUSTOM) out.push(msg.tooMany);
  for (const b of bio.buttons) {
    for (const v of Object.values(b.label ?? {})) if (v && (v.length > BIO_LABEL_MAX || hasHtmlTag(v))) out.push(msg.label);
    if (b.kind !== "custom") continue;
    if (!b.label) out.push(msg.customLabel);
    if (!b.target || b.target.to === "none" || (b.target.to === "product" && !b.target.product_id) || (b.target.to === "link" && !b.target.link)) out.push(msg.customTarget);
    if (b.target?.to === "link" && b.target.link && customLinkProblem(b.target.link)) out.push(msg.link);
  }
  return [...new Set(out)];
}
