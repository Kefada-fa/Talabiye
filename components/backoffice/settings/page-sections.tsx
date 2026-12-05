"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { saveSectionsAction } from "@/app/dashboard/settings/design-actions";
import { fill, t } from "@/lib/i18n";
import type { DesignData } from "@/lib/backoffice/design";
import type { Localized } from "@/lib/i18n/owner-text";
import { SETTINGS_BASE } from "@/lib/settings/sections";
import type { SaveResult, ShopSettings } from "@/lib/settings/types";
import type { FieldErrors } from "@/lib/settings/validate";
import { randomId } from "@/lib/random-id";
import {
  checkSections,
  MAX_SECTIONS,
  newSection,
  newSectionId,
  isFooterOnly,
  isSingle,
  canHide,
  withSingles,
  readSections,
  resetSections,
  SECTION_TYPES,
  type AnySection,
  type SectionType,
} from "@/lib/storefront/section-types";
import { sectionStatus, type SectionStatus, type StatusContext } from "@/lib/storefront/section-status";
import { isNew } from "@/lib/storefront/new-badge";
import { resolveShopPalette } from "@/lib/storefront/theme-settings";
import { themeShows, THEMES } from "@/lib/storefront/themes";
import { SectionForm, type FormContext } from "./section-forms";
import { SectionThumb } from "./section-thumb";
import { Note, SectionCard, secondaryButton, useReadOnly, useSection } from "./kit";

const sp = t.backoffice.shopPage;
const ps = t.backoffice.settings.pageSections;

/** Errors per section id (several messages joined). */
function errorsById(list: { sectionId: string; message: string }[]): FieldErrors {
  const out: FieldErrors = {};
  for (const e of list) out[e.sectionId || "form"] = out[e.sectionId || "form"] ? `${out[e.sectionId || "form"]} ${e.message}` : e.message;
  return out;
}

const hasText = (v: Localized | null) => !!v && Object.values(v).some((x) => !!x?.trim());

/** What the completeness rules need, from this shop's settings + data. */
function statusContext(settings: ShopSettings, design: DesignData, now: number): StatusContext {
  return {
    products: design.products.map((p) => {
      // Same rules as the shop page: a sale that ended is no sale.
      const saleOn = p.salePrice !== null && p.salePrice < p.price && (!p.saleEndsAt || Date.parse(p.saleEndsAt) > now);
      return {
        id: p.id,
        salePrice: saleOn ? p.salePrice : null,
        saleEndsAt: p.saleEndsAt,
        collection: p.collection,
        isNew: isNew(p.newMode, p.createdAt, now),
        onSale: saleOn,
        kind: p.kind,
      };
    }),
    // Customers see reviews only while reviews are on (same as the shop page).
    reviewIds: new Set(settings.reviewsOn ? design.reviews.map((r) => r.id) : []),
    swatchOptions: design.swatchOptions,
    hasAbout: hasText(settings.aboutText),
    hasContact: hasText(settings.contactText) || !!settings.whatsapp || !!settings.instagram || !!settings.facebook,
    deliversEverywhere:
      settings.deliveryOn &&
      (settings.deliveryMode === "fixed" || (settings.governorates.length > 0 && settings.governorates.every((g) => settings.fees[g] !== null))),
    giftWrapOn: settings.giftWrapOn,
    hasWelcome: !!settings.heroText?.trim(),
    now,
  };
}

function StatusChip({ status, themeName }: { status: SectionStatus | { state: "footer" }; themeName: string }) {
  const [label, cls] =
    status.state === "footer"
      ? [sp.status.footer, "bg-bo-page text-bo-ink"]
      : status.state === "live"
      ? [sp.status.live, "bg-status-paid-bg text-status-paid-fg"]
      : status.state === "hidden"
        ? [sp.status.hidden, "bg-bo-page text-bo-muted"]
        : status.state === "unused"
          ? [fill(sp.status.unused, { theme: themeName }), "bg-bo-page text-bo-muted"]
          : [sp.needsChip[status.need], "bg-bo-attention-bg text-bo-attention-text"];
  return (
    <span className={`inline-flex w-fit max-w-full items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold ${cls}`}>
      {status.state === "live" && <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-current" />}
      <span className="truncate">{label}</span>
    </span>
  );
}

/** The "⋯" menu: Hide/Show, Duplicate, Remove. */
function MoreMenu({
  name,
  visible,
  canShow,
  canDuplicate,
  canRemove,
  onToggle,
  onDuplicate,
  onRemove,
}: {
  name: string;
  visible: boolean;
  canShow: boolean;
  canDuplicate: boolean;
  canRemove: boolean;
  onToggle: () => void;
  onDuplicate: () => void;
  onRemove: () => void;
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const item = "flex min-h-11 w-full items-center px-4 text-start text-sm font-semibold hover:bg-bo-page disabled:opacity-40";
  const run = (fn: () => void) => () => {
    setOpen(false);
    fn();
  };
  return (
    <div ref={wrap} className="relative">
      <button
        ref={trigger}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={fill(sp.moreActions, { name })}
        onClick={() => setOpen(!open)}
        className={`${secondaryButton} min-w-11 px-2 text-lg leading-none`}
      >
        ⋯
      </button>
      {open && (
        <div role="menu" className="absolute end-0 top-full z-20 mt-1 w-44 overflow-hidden rounded-xl border border-bo-border bg-white py-1 shadow-lg">
          <button type="button" role="menuitem" className={item} disabled={!canShow} onClick={run(onToggle)}>
            {visible ? sp.hide : sp.show}
          </button>
          <button type="button" role="menuitem" className={item} disabled={!canDuplicate} onClick={run(onDuplicate)}>
            {sp.duplicate}
          </button>
          <button type="button" role="menuitem" className={`${item} text-status-refused-fg`} disabled={!canRemove} onClick={run(onRemove)}>
            {sp.remove}
          </button>
        </div>
      )}
    </div>
  );
}

export function PageSectionsEditor({ settings, design }: { settings: ShopSettings; design?: DesignData }) {
  const readOnly = useReadOnly();
  const theme = THEMES[settings.theme];
  const initial = useMemo(() => readSections(settings.sections, theme.defaultSections), [settings.sections, theme]);
  const sec = useSection<{ list: AnySection[] }>({ list: initial });
  const list = sec.value.list;
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [dragId, setDragId] = useState<string | null>(null);
  const [now] = useState(() => Date.now()); // the time the page opened (sale end dates)

  const data = useMemo(() => design ?? { products: [], reviews: [], swatchOptions: [] }, [design]);
  const ctx: FormContext = { shopId: settings.shopId, labels: settings.labels, design: data, heroText: settings.heroText };
  const statusCtx = useMemo(() => statusContext(settings, data, now), [settings, data, now]);
  // Sections already saved (only those exist on the shop page).
  const savedIds = useMemo(() => new Set(sec.saved.list.map((x) => x.id)), [sec.saved]);
  const palette = useMemo(() => resolveShopPalette(settings.theme, settings.themeSettings).palette, [settings.theme, settings.themeSettings]);

  const setList = (next: AnySection[]) => {
    sec.setValue({ list: withSingles(next) }); // one Welcome / All items; the footer always stays last
    sec.setSavedAt(0);
  };
  const replace = (s: AnySection) => setList(list.map((x) => (x.id === s.id ? s : x)));
  const move = (from: number, to: number) => {
    if (to < 0 || to >= list.length || from === to) return;
    const next = [...list];
    const [x] = next.splice(from, 1);
    next.splice(to, 0, x);
    setList(next);
  };

  function add(type: SectionType) {
    const s = newSection(type, randomId) as AnySection;
    setList([...list, s]);
    setAdding(false);
    setOpen(s.id);
  }

  function duplicate(i: number) {
    if (list.length >= MAX_SECTIONS) return;
    const copy = { ...structuredClone(list[i]), id: newSectionId(randomId) } as AnySection;
    setList([...list.slice(0, i + 1), copy, ...list.slice(i + 1)]);
    setOpen(copy.id);
  }

  function remove(s: AnySection) {
    if (isSingle(s.type)) return; // Welcome text / All items always stay
    if (!window.confirm(fill(sp.removeConfirm, { name: sp.types[s.type].name }))) return;
    setList(list.filter((x) => x.id !== s.id));
  }

  function reset() {
    if (!window.confirm(fill(sp.resetConfirm, { theme: theme.name }))) return;
    setList(resetSections(list, theme.defaultSections));
  }

  function save() {
    sec.save(
      async ({ list: l }): Promise<SaveResult> => {
        const r = await saveSectionsAction(l);
        if (r.ok) return { ok: true };
        return { ok: false, error: r.error, fieldErrors: r.sectionErrors ? errorsById(r.sectionErrors) : undefined };
      },
      ({ list: l }) => {
        const errs = errorsById(checkSections(l));
        if (Object.keys(errs).length) {
          const firstBad = l.find((x) => errs[x.id]);
          if (firstBad) setOpen(firstBad.id);
          errs.form = sp.errors.fix;
        }
        return errs;
      },
    );
  }

  return (
    <SectionCard
      id="page-sections"
      title={ps.title}
      intro={ps.intro}
      dirty={sec.dirty}
      pending={sec.pending}
      error={sec.error}
      savedAt={sec.savedAt}
      onSave={save}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-sm">
          <b>{fill(sp.theme, { theme: theme.name })}</b>{" "}
          <Link href={`${SETTINGS_BASE}/theme`} className="inline-flex min-h-11 items-center font-semibold text-bo-accent underline">{sp.changeTheme}</Link>
        </span>
        <span className="text-sm text-bo-muted">{fill(sp.count, { count: list.length, max: MAX_SECTIONS })}</span>
      </div>
      <p className="text-sm text-bo-muted">
        {sp.englishOnly} {!readOnly && <span className="hidden md:inline">{sp.dragHint}</span>}
      </p>

      <ol className="flex flex-col gap-2">
        {list.map((s, i) => {
          const shows = themeShows(settings.theme, s.type);
          const status = sectionStatus(s, settings.theme, statusCtx);
          const isOpen = open === s.id;
          const error = sec.errors[s.id];
          const info = sp.types[s.type];
          const pinned = isFooterOnly(s.type); // About / Contact / Footer links: footer only
          return (
            <li
              key={s.id}
              // Not while its form is open: selecting text or sliding a bar
              // inside it would drag the whole card.
              draggable={!readOnly && !pinned && !isOpen}
              onDragStart={(e) => {
                setDragId(s.id);
                e.dataTransfer.effectAllowed = "move";
              }}
              onDragOver={(e) => {
                if (dragId && dragId !== s.id) e.preventDefault();
              }}
              onDrop={(e) => {
                e.preventDefault();
                const from = list.findIndex((x) => x.id === dragId);
                if (from >= 0) move(from, i);
                setDragId(null);
              }}
              onDragEnd={() => setDragId(null)}
              className={`rounded-xl border bg-white ${error ? "border-status-refused-fg" : isOpen ? "border-bo-accent" : "border-bo-border"} ${dragId === s.id ? "opacity-50" : ""}`}
            >
              <div className="flex flex-col md:flex-row md:items-center">
                <div className="flex min-w-0 flex-1 items-center">
                  {!readOnly && !pinned && (
                    <span aria-hidden title={sp.drag} className="hidden cursor-grab select-none ps-2 text-xl text-bo-muted md:inline">⠿</span>
                  )}
                  {/* Tapping the card opens (or closes) its form. */}
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    aria-controls={`sec-${s.id}`}
                    aria-label={fill(isOpen ? sp.closeEdit : sp.openEdit, { name: info.name })}
                    onClick={() => setOpen(isOpen ? null : s.id)}
                    className="flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-xl p-2.5 text-start hover:bg-bo-page/60"
                  >
                    <SectionThumb type={s.type} index={i} total={list.length} palette={palette} dim={status.state === "hidden" || status.state === "unused"} />
                    <span className="flex min-w-0 flex-col gap-1">
                      <span className={`font-semibold leading-tight ${status.state === "live" || status.state === "needs" ? "" : "text-bo-muted"}`}>
                        {i + 1}. {info.name}
                      </span>
                      <span className="line-clamp-1 text-xs text-bo-muted">{s.type === "footer_links" ? sp.footerPinned : pinned ? sp.footerPage : info.hint}</span>
                      <StatusChip status={pinned && status.state === "live" ? { state: "footer" } : status} themeName={theme.name} />
                    </span>
                  </button>
                </div>
                {!readOnly && (
                  <div className="flex items-center gap-1 border-t border-bo-border px-2.5 py-1.5 md:border-t-0 md:pe-2.5">
                    {!pinned && (
                      <>
                        <button type="button" className={`${secondaryButton} min-w-11 px-2`} aria-label={`${sp.moveUp}: ${info.name}`} disabled={i === 0} onClick={() => move(i, i - 1)}>↑</button>
                        <button type="button" className={`${secondaryButton} min-w-11 px-2`} aria-label={`${sp.moveDown}: ${info.name}`} disabled={i === list.length - 1 || list[i + 1]?.type === "footer_links"} onClick={() => move(i, i + 1)}>↓</button>
                      </>
                    )}
                    <span className="ms-auto md:ms-1">
                      <MoreMenu
                        name={info.name}
                        visible={s.visible}
                        canShow={shows && canHide(s.type)}
                        canDuplicate={list.length < MAX_SECTIONS && !pinned && !isSingle(s.type)}
                        canRemove={!isSingle(s.type)}
                        onToggle={() => replace({ ...s, visible: !s.visible } as AnySection)}
                        onDuplicate={() => duplicate(i)}
                        onRemove={() => remove(s)}
                      />
                    </span>
                  </div>
                )}
              </div>
              {error && <p role="alert" className="px-3.5 pb-2 text-sm font-medium text-status-refused-fg">{error}</p>}
              {isOpen && (
                <div id={`sec-${s.id}`} className="flex flex-col gap-4 border-t border-bo-border p-3.5">
                  {!shows && <Note>{sp.unusedHint}</Note>}
                  <p className="text-sm text-bo-muted">{fill(sp.needs, { what: info.needs })}</p>
                  <SectionForm section={s} onChange={replace} ctx={ctx} />
                  <div className="flex flex-wrap items-center gap-2">
                    <button type="button" className={secondaryButton} onClick={() => setOpen(null)}>{sp.done}</button>
                    {/* Opens the shop scrolled to this section, outlined for a moment. */}
                    {status.state === "live" && savedIds.has(s.id) ? (
                      <a
                        href={s.type === "about" || s.type === "contact" ? `/${settings.slug}/${s.type}` : `/${settings.slug}?see=${s.id}#sec-${s.id}`}
                        target="_blank"
                        rel="noopener"
                        className={secondaryButton}
                      >
                        {sp.seeIt} ↗
                      </a>
                    ) : null}
                    <span className="text-xs text-bo-muted">
                      {status.state !== "live" ? sp.seeItNotLive : !savedIds.has(s.id) || sec.dirty ? sp.seeItSaveFirst : ""}
                    </span>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ol>

      {!readOnly && (
        <div className="flex flex-col gap-3">
          {adding ? (
            <div className="flex flex-col gap-2 rounded-xl border border-bo-border p-3">
              <p className="text-sm font-semibold">{sp.addTitle}</p>
              <div className="grid gap-2 sm:grid-cols-2">
                {SECTION_TYPES.filter((x) => themeShows(settings.theme, x) && !isFooterOnly(x) && !isSingle(x)).map((type) => (
                  <button key={type} type="button" onClick={() => add(type)} className="flex min-h-11 items-center gap-3 rounded-xl border border-bo-border bg-white px-3 py-2 text-start hover:border-bo-accent">
                    <SectionThumb type={type} index={0} total={1} palette={palette} />
                    <span className="flex flex-col">
                      <span className="text-sm font-semibold">{sp.types[type].name}</span>
                      <span className="text-xs text-bo-muted">{sp.types[type].hint}</span>
                    </span>
                  </button>
                ))}
              </div>
              <button type="button" className={`${secondaryButton} w-fit`} onClick={() => setAdding(false)}>{sp.cancel}</button>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <button type="button" className={secondaryButton} disabled={list.length >= MAX_SECTIONS} onClick={() => setAdding(true)}>+ {sp.add}</button>
              <button type="button" className={secondaryButton} onClick={reset}>{sp.reset}</button>
            </div>
          )}
        </div>
      )}
    </SectionCard>
  );
}

