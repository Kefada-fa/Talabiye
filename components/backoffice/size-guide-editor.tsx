"use client";

import { useId, useRef, useState, useTransition } from "react";
import { fill, t } from "@/lib/i18n";
import { ACCEPT_ATTR, ImageError, prepareImage } from "@/lib/settings/image";
import { createClient } from "@/lib/supabase/client";
import { randomId } from "@/lib/random-id";
import { cleanSizeGuide, GUIDE_LIMITS, type SizeGuide } from "@/lib/storefront/size-guide";
import { dangerButton, inputClass, primaryButton, secondaryButton } from "@/components/backoffice/settings/kit";

const g = () => t.backoffice.sizeGuide;
const emptyTable = (): SizeGuide => ({ kind: "table", option: null, rows: [["", "", ""], ["", "", ""]], note: null });

/**
 * Size guide editor (item page and Settings → Lists → each collection):
 * none / a small table (first row = headings) / a photo, a short note, and
 * which option it sits next to. Saves on its own button.
 *   - storage: "product-photos" (an item: its own folder, members) or
 *     "shop-assets" (a collection: the shop's folder, owners).
 */
export function SizeGuideEditor({
  initial,
  options,
  folder,
  bucket,
  photoUrl,
  onSave,
  readOnly = false,
  hint,
}: {
  initial: SizeGuide | null;
  options: string[] | null; // the item's option names; null = a collection (free text)
  folder: string; // "<shop>/<item>" or "<shop>"
  bucket: "product-photos" | "shop-assets";
  photoUrl: (path: string) => string | null;
  onSave: (g: SizeGuide | null) => Promise<{ ok: true } | { ok: false; error: string }>;
  readOnly?: boolean;
  hint: string;
}) {
  const [guide, setGuide] = useState<SizeGuide | null>(initial);
  const [saved, setSaved] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pending, start] = useTransition();
  const fileRef = useRef<HTMLInputElement>(null);
  const kindId = useId();
  const optionId = useId();
  const noteId = useId();

  const change = (next: SizeGuide | null) => {
    setGuide(next);
    setSaved(false);
    setError(null);
  };
  const kind = guide?.kind ?? "none";
  const option = guide?.option ?? "";

  function setKind(k: string) {
    if (k === "none") return change(null);
    if (k === "table") return change(guide?.kind === "table" ? guide : { ...emptyTable(), option: guide?.option ?? null, note: guide?.note ?? null });
    if (k === "photo") return change({ kind: "photo", option: guide?.option ?? null, photo: guide?.kind === "photo" ? guide.photo : "", note: guide?.note ?? null });
  }

  async function onFile(file: File | undefined) {
    if (!file || !guide) return;
    setBusy(true);
    setError(null);
    try {
      const img = await prepareImage(file, "section");
      const path = `${folder}/sizeguide-${randomId()}.${img.ext}`;
      const { error: up } = await createClient().storage.from(bucket).upload(path, img.blob, { contentType: img.type, cacheControl: "31536000", upsert: false });
      if (up) throw new Error(up.message);
      change({ kind: "photo", option: guide.option, photo: path, note: guide.note });
    } catch (e) {
      setError(e instanceof ImageError ? e.message : t.backoffice.settings.image.uploadFailed);
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  const table = guide?.kind === "table" ? guide : null;
  const setCell = (r: number, c: number, v: string) => {
    if (!table) return;
    change({ ...table, rows: table.rows.map((row, i) => (i === r ? row.map((x, j) => (j === c ? v.slice(0, GUIDE_LIMITS.cell) : x)) : row)) });
  };
  const cols = table ? Math.max(...table.rows.map((r) => r.length)) : 0;

  function save() {
    start(async () => {
      const clean = cleanSizeGuide(guide);
      const res = await onSave(clean);
      if (res.ok) {
        setGuide(clean);
        setSaved(true);
      } else setError(res.error);
    });
  }

  return (
    <fieldset disabled={readOnly} className="flex flex-col gap-4">
      <p className="text-sm text-bo-muted">{hint}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label htmlFor={kindId} className="flex flex-col gap-1.5 text-sm font-semibold">
          {g().kind}
          <select id={kindId} value={kind} onChange={(e) => setKind(e.target.value)} className={inputClass}>
            <option value="none">{g().none}</option>
            <option value="table">{g().table}</option>
            <option value="photo">{g().photo}</option>
          </select>
        </label>
        {guide && (
          <label htmlFor={optionId} className="flex flex-col gap-1.5 text-sm font-semibold">
            {g().option}
            {options ? (
              <select id={optionId} value={option} onChange={(e) => change({ ...guide, option: e.target.value || null })} className={inputClass}>
                <option value="">{g().firstOption}</option>
                {options.map((o) => (
                  <option key={o} value={o}>{o}</option>
                ))}
              </select>
            ) : (
              <input id={optionId} value={option} maxLength={GUIDE_LIMITS.option} placeholder="Size" onChange={(e) => change({ ...guide, option: e.target.value || null })} className={inputClass} />
            )}
          </label>
        )}
      </div>

      {guide && <p className="text-sm">{guide.option || options?.[0] ? fill(g().intro, { option: guide.option || options?.[0] || "" }) : g().introNoOption}</p>}

      {table && (
        <div className="flex flex-col gap-2">
          <p className="text-xs text-bo-muted">{g().headerHint}</p>
          <div className="relative overflow-x-auto">
            <table className="border-separate border-spacing-1">
              <tbody>
                {table.rows.map((row, r) => (
                  <tr key={r}>
                    {Array.from({ length: cols }, (_, c) => (
                      <td key={c}>
                        <input
                          aria-label={fill(g().cell, { r: r + 1, c: c + 1 })}
                          value={row[c] ?? ""}
                          maxLength={GUIDE_LIMITS.cell}
                          onChange={(e) => setCell(r, c, e.target.value)}
                          className={`${inputClass} min-h-11 w-28 ${r === 0 ? "font-semibold" : ""}`}
                        />
                      </td>
                    ))}
                    <td>
                      <button type="button" className={`${dangerButton} min-w-11 px-2`} aria-label={fill(g().removeRow, { n: r + 1 })} disabled={table.rows.length <= 1}
                        onClick={() => change({ ...table, rows: table.rows.filter((_, i) => i !== r) })}>✕</button>
                    </td>
                  </tr>
                ))}
                <tr>
                  {Array.from({ length: cols }, (_, c) => (
                    <td key={c}>
                      <button type="button" className={`${secondaryButton} w-full`} aria-label={fill(g().removeCol, { n: c + 1 })} disabled={cols <= 1}
                        onClick={() => change({ ...table, rows: table.rows.map((row) => row.filter((_, j) => j !== c)) })}>✕</button>
                    </td>
                  ))}
                </tr>
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={secondaryButton} disabled={table.rows.length >= GUIDE_LIMITS.rows}
              onClick={() => change({ ...table, rows: [...table.rows, Array.from({ length: cols }, () => "")] })}>{g().addRow}</button>
            <button type="button" className={secondaryButton} disabled={cols >= GUIDE_LIMITS.cols}
              onClick={() => change({ ...table, rows: table.rows.map((row) => [...row, ...Array.from({ length: cols + 1 - row.length }, () => "")]) })}>{g().addCol}</button>
          </div>
        </div>
      )}

      {guide?.kind === "photo" && (
        <div className="flex flex-wrap items-center gap-3">
          {guide.photo && photoUrl(guide.photo) ? (
            // eslint-disable-next-line @next/next/no-img-element -- the shop's own uploaded guide
            <img src={photoUrl(guide.photo)!} alt="" className="max-h-40 rounded-lg border border-bo-border object-contain" />
          ) : null}
          <input ref={fileRef} type="file" accept={ACCEPT_ATTR} className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => onFile(e.target.files?.[0])} />
          <button type="button" className={secondaryButton} disabled={busy} onClick={() => fileRef.current?.click()}>
            {busy ? g().uploading : guide.photo ? g().changePhoto : g().choosePhoto}
          </button>
        </div>
      )}

      {guide && (
        <label htmlFor={noteId} className="flex flex-col gap-1.5 text-sm font-semibold">
          {g().note}
          <input id={noteId} value={guide.note ?? ""} maxLength={GUIDE_LIMITS.note} placeholder={g().noteHint} onChange={(e) => change({ ...guide, note: e.target.value || null })} className={inputClass} />
        </label>
      )}

      {error && <p role="alert" className="text-sm font-medium text-status-refused-fg">{error}</p>}
      {!readOnly && (
        <div className="flex items-center gap-3">
          <button type="button" className={primaryButton} disabled={pending || saved || busy} onClick={save}>{g().save}</button>
          {saved && initial !== guide && <span role="status" className="text-sm text-status-paid-fg">{g().saved}</span>}
        </div>
      )}
    </fieldset>
  );
}
