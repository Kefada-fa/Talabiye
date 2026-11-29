"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { saveSectionsAction } from "@/app/dashboard/settings/design-actions";
import { fill, t } from "@/lib/i18n";
import type { DesignData } from "@/lib/backoffice/design";
import { SETTINGS_BASE } from "@/lib/settings/sections";
import type { SaveResult, ShopSettings } from "@/lib/settings/types";
import type { FieldErrors } from "@/lib/settings/validate";
import { randomId } from "@/lib/random-id";
import {
  checkSections,
  MAX_SECTIONS,
  newSection,
  readSections,
  resetSections,
  SECTION_TYPES,
  type AnySection,
  type SectionType,
} from "@/lib/storefront/section-types";
import { themeShows, THEMES } from "@/lib/storefront/themes";
import { SectionForm, type FormContext } from "./section-forms";
import { dangerButton, Note, SectionCard, secondaryButton, useReadOnly, useSection } from "./kit";

const sp = t.backoffice.shopPage;
const ps = t.backoffice.settings.pageSections;

/** Errors per section id (several messages joined). */
function errorsById(list: { sectionId: string; message: string }[]): FieldErrors {
  const out: FieldErrors = {};
  for (const e of list) out[e.sectionId || "form"] = out[e.sectionId || "form"] ? `${out[e.sectionId || "form"]} ${e.message}` : e.message;
  return out;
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

  const ctx: FormContext = {
    shopId: settings.shopId,
    labels: settings.labels,
    design: design ?? { products: [], reviews: [], swatchOptions: [] },
  };

  const setList = (next: AnySection[]) => {
    sec.setValue({ list: next });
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

  function remove(s: AnySection) {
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
          const isOpen = open === s.id;
          const error = sec.errors[s.id];
          const info = sp.types[s.type];
          return (
            <li
              key={s.id}
              draggable={!readOnly}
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
              className={`rounded-xl border bg-white ${error ? "border-status-refused-fg" : "border-bo-border"} ${dragId === s.id ? "opacity-50" : ""}`}
            >
              <div className="flex flex-wrap items-center gap-2 p-2.5 sm:flex-nowrap">
                {!readOnly && (
                  <span aria-hidden title={sp.drag} className="hidden cursor-grab select-none px-1 text-xl text-bo-muted md:inline">⠿</span>
                )}
                <div className="min-w-0 basis-full px-1 sm:basis-0 sm:flex-1">
                  <p className={`truncate font-semibold ${!s.visible || !shows ? "text-bo-muted" : ""}`}>
                    {i + 1}. {info.name}
                  </p>
                  <p className="truncate text-xs text-bo-muted">
                    {!shows ? fill(sp.unused, { theme: theme.name }) : !s.visible ? sp.hidden : info.hint}
                  </p>
                </div>
                <div className="ms-auto flex shrink-0 flex-wrap items-center gap-1">
                  {!readOnly && (
                    <>
                      <button type="button" className={`${secondaryButton} min-w-11 px-2`} aria-label={`${sp.moveUp}: ${info.name}`} disabled={i === 0} onClick={() => move(i, i - 1)}>↑</button>
                      <button type="button" className={`${secondaryButton} min-w-11 px-2`} aria-label={`${sp.moveDown}: ${info.name}`} disabled={i === list.length - 1} onClick={() => move(i, i + 1)}>↓</button>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={s.visible && shows}
                        aria-label={`${s.visible ? sp.hide : sp.show}: ${info.name}`}
                        disabled={!shows}
                        onClick={() => replace({ ...s, visible: !s.visible } as AnySection)}
                        className={`${secondaryButton} px-3`}
                      >
                        {s.visible && shows ? sp.hide : sp.show}
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    aria-controls={`sec-${s.id}`}
                    onClick={() => setOpen(isOpen ? null : s.id)}
                    className={`${secondaryButton} px-3`}
                  >
                    {isOpen ? sp.done : sp.edit}
                  </button>
                </div>
              </div>
              {error && <p role="alert" className="px-3.5 pb-2 text-sm font-medium text-status-refused-fg">{error}</p>}
              {isOpen && (
                <div id={`sec-${s.id}`} className="flex flex-col gap-4 border-t border-bo-border p-3.5">
                  {!shows && <Note>{sp.unusedHint}</Note>}
                  <p className="text-sm text-bo-muted">{fill(sp.needs, { what: info.needs })}</p>
                  <SectionForm section={s} onChange={replace} ctx={ctx} />
                  {!readOnly && (
                    <button type="button" className={`${dangerButton} w-fit`} onClick={() => remove(s)}>{sp.remove}</button>
                  )}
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
                {SECTION_TYPES.filter((x) => themeShows(settings.theme, x)).map((type) => (
                  <button key={type} type="button" onClick={() => add(type)} className="flex min-h-11 flex-col items-start rounded-xl border border-bo-border bg-white px-3 py-2 text-start hover:border-bo-accent">
                    <span className="text-sm font-semibold">{sp.types[type].name}</span>
                    <span className="text-xs text-bo-muted">{sp.types[type].hint}</span>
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
