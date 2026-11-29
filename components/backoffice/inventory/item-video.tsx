"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { removeProductVideoAction, setProductVideoAction } from "@/app/dashboard/inventory/actions";
import { fill, t } from "@/lib/i18n";
import type { InvVideo } from "@/lib/inventory/types";
import { ITEM_VIDEO, isVideoLink } from "@/lib/storefront/safety";
import { SHOP_MEDIA_BUCKET } from "@/lib/storefront/photos";
import { createClient } from "@/lib/supabase/client";
import { Choice, dangerButton, inputClass, Note, primaryButton, secondaryButton } from "@/components/backoffice/settings/kit";

const v = t.backoffice.inventory.video;

type Picked = { file: File; url: string; duration: number };

/** Grabs one frame of a video as a WebP picture (the cover). */
async function grabFrame(video: HTMLVideoElement): Promise<Blob | null> {
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, 1200 / Math.max(video.videoWidth, video.videoHeight));
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
  canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
  for (const q of [0.85, 0.7, 0.55]) {
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/webp", q));
    if (blob && blob.size <= 300 * 1024) return blob;
  }
  return null;
}

/**
 * The item's video: ONE uploaded video (MP4 / MOV / WebM, max 30 s, 15 MB)
 * OR a link (Instagram Reel, TikTok, YouTube). Shown as a slide in the
 * gallery on the shop page (Step 10.3). Existing items only (the file goes
 * in the item's own folder).
 */
export function ItemVideo({
  shopId,
  productId,
  isNew,
  video,
  photoCount,
}: {
  shopId: string;
  productId: string;
  isNew: boolean;
  video: InvVideo | null;
  photoCount: number;
}) {
  const [mode, setMode] = useState<"upload" | "link">(video?.kind ?? "upload");
  const [picked, setPicked] = useState<Picked | null>(null);
  const [frameAt, setFrameAt] = useState(0);
  const [cover, setCover] = useState<"first" | "frame">("frame");
  const [link, setLink] = useState(video?.kind === "link" ? (video.url ?? "") : "");
  const [position, setPosition] = useState(video?.position ?? 1);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, startTransition] = useTransition();
  const preview = useRef<HTMLVideoElement>(null);
  const input = useRef<HTMLInputElement>(null);

  // Free the preview file when it's replaced or the page closes.
  useEffect(() => () => {
    if (picked) URL.revokeObjectURL(picked.url);
  }, [picked]);

  if (isNew) {
    return <Note>{v.saveFirst}</Note>;
  }

  function onFile(file: File | undefined) {
    setError(null);
    setSaved(false);
    if (!file) return;
    if (!(ITEM_VIDEO.types as readonly string[]).includes(file.type)) return setError(v.errors.type);
    if (file.size > ITEM_VIDEO.maxBytes) return setError(v.errors.size);
    const url = URL.createObjectURL(file);
    const probe = document.createElement("video");
    probe.preload = "metadata";
    probe.muted = true;
    probe.onloadedmetadata = () => {
      if (!Number.isFinite(probe.duration) || probe.duration <= 0) {
        URL.revokeObjectURL(url);
        return setError(v.errors.read);
      }
      if (probe.duration > ITEM_VIDEO.maxSeconds + 0.5) {
        URL.revokeObjectURL(url);
        return setError(v.errors.long);
      }
      setFrameAt(Math.min(1, probe.duration / 2));
      setPicked({ file, url, duration: probe.duration });
    };
    probe.onerror = () => {
      URL.revokeObjectURL(url);
      setError(v.errors.read);
    };
    probe.src = url;
    if (input.current) input.current.value = "";
  }

  function saveUpload() {
    if (!picked) return;
    setError(null);
    startTransition(async () => {
      const supabase = createClient();
      const ext = picked.file.type === "video/webm" ? "webm" : picked.file.type === "video/quicktime" ? "mov" : "mp4";
      const folder = `${shopId}/items/${productId}`;
      const path = `${folder}/${crypto.randomUUID()}.${ext}`;
      const uploaded: string[] = [];
      try {
        const up = await supabase.storage.from(SHOP_MEDIA_BUCKET).upload(path, picked.file, { contentType: picked.file.type, cacheControl: "31536000" });
        if (up.error) throw new Error(up.error.message);
        uploaded.push(path);
        let poster: string | null = null;
        if (cover === "frame" && preview.current) {
          const blob = await grabFrame(preview.current);
          if (blob) {
            poster = `${folder}/${crypto.randomUUID()}.webp`;
            const pu = await supabase.storage.from(SHOP_MEDIA_BUCKET).upload(poster, blob, { contentType: "image/webp", cacheControl: "31536000" });
            if (pu.error) throw new Error(pu.error.message);
            uploaded.push(poster);
          }
        }
        const res = await setProductVideoAction(productId, { kind: "upload", path, poster, duration: picked.duration, position });
        if (!res.ok) throw new Error(res.error);
        setPicked(null);
        setSaved(true);
      } catch (e) {
        // Never leave files behind when saving failed.
        if (uploaded.length > 0) await supabase.storage.from(SHOP_MEDIA_BUCKET).remove(uploaded);
        setError(e instanceof Error && e.message && !/fetch|network/i.test(e.message) ? e.message : v.errors.failed);
      }
    });
  }

  function saveLink() {
    setError(null);
    if (!isVideoLink(link.trim())) return setError(v.errors.link);
    startTransition(async () => {
      const res = await setProductVideoAction(productId, { kind: "link", url: link.trim(), position });
      if (!res.ok) setError(res.error);
      else setSaved(true);
    });
  }

  function remove() {
    if (!window.confirm(v.removeConfirm)) return;
    startTransition(async () => {
      const res = await removeProductVideoAction(productId);
      if (!res.ok) setError(res.error);
      else {
        setLink("");
        setSaved(false);
      }
    });
  }

  const positions = Array.from({ length: Math.min(photoCount + 1, 11) }, (_, i) => i);

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-bo-muted">{v.intro}</p>

      {video && !picked && (
        <div className="flex flex-col gap-2 rounded-xl border border-bo-border p-3">
          <span className="text-sm font-semibold">{video.kind === "upload" ? v.current : v.currentLink}</span>
          {video.kind === "upload" && video.url ? (
            <video
              src={video.url}
              poster={video.posterUrl ?? undefined}
              controls
              muted
              playsInline
              preload="none"
              className="aspect-[4/5] w-full max-w-56 rounded-lg bg-black object-cover"
            />
          ) : (
            <a href={video.url ?? "#"} target="_blank" rel="noopener noreferrer" className="break-all text-sm font-medium text-bo-accent underline">
              {video.url}
            </a>
          )}
          <button type="button" className={`${dangerButton} w-fit`} disabled={busy} onClick={remove}>{v.remove}</button>
        </div>
      )}

      <Choice
        label={v.title}
        value={mode}
        onChange={(m) => {
          setMode(m);
          setError(null);
        }}
        options={[
          { value: "upload", label: v.upload },
          { value: "link", label: v.link },
        ]}
      />

      {mode === "upload" ? (
        <div className="flex flex-col gap-3">
          <input
            ref={input}
            type="file"
            accept={ITEM_VIDEO.types.join(",")}
            className="sr-only"
            tabIndex={-1}
            aria-hidden
            onChange={(e) => onFile(e.target.files?.[0])}
          />
          <button type="button" className={`${secondaryButton} w-fit`} disabled={busy} onClick={() => input.current?.click()}>
            {busy ? v.working : `+ ${v.upload}`}
          </button>
          <p className="text-sm text-bo-muted">{v.uploadHint}</p>
          {picked && (
            <div className="flex flex-col gap-3 rounded-xl border border-bo-border p-3">
              <video
                ref={preview}
                src={picked.url}
                muted
                playsInline
                preload="auto"
                onLoadedData={(e) => {
                  e.currentTarget.currentTime = frameAt;
                }}
                className="aspect-[4/5] w-full max-w-56 rounded-lg bg-black object-cover"
              />
              <Choice
                label={v.poster}
                value={cover}
                onChange={setCover}
                options={[
                  { value: "frame", label: v.posterFrame },
                  { value: "first", label: v.posterFirst },
                ]}
              />
              {cover === "frame" && (
                <div className="flex flex-col gap-1">
                  <input
                    type="range"
                    aria-label={v.posterFrame}
                    min={0}
                    max={picked.duration}
                    step={0.1}
                    value={frameAt}
                    onChange={(e) => {
                      const s = Number(e.target.value);
                      setFrameAt(s);
                      if (preview.current) preview.current.currentTime = s;
                    }}
                    className="h-11 w-full accent-bo-accent"
                  />
                  <p className="text-sm text-bo-muted">{v.posterHint}</p>
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-1.5">
          <label htmlFor="video-link" className="text-sm font-semibold">{v.link}</label>
          <input
            id="video-link"
            type="url"
            inputMode="url"
            placeholder={v.linkPlaceholder}
            value={link}
            onChange={(e) => {
              setLink(e.target.value);
              setSaved(false);
            }}
            className={inputClass}
          />
          <p className="text-sm text-bo-muted">{v.linkHint}</p>
        </div>
      )}

      <div className="flex flex-col gap-1.5">
        <label htmlFor="video-position" className="text-sm font-semibold">{v.position}</label>
        <select
          id="video-position"
          value={position}
          onChange={(e) => setPosition(Number(e.target.value))}
          className={`${inputClass} max-w-48`}
        >
          {positions.map((i) => (
            <option key={i} value={i}>{fill(v.positionN, { n: i + 1 })}</option>
          ))}
        </select>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        {mode === "upload" ? (
          <button type="button" className={primaryButton} disabled={busy || !picked} onClick={saveUpload}>
            {busy ? v.working : t.backoffice.inventory.form.save}
          </button>
        ) : (
          <button type="button" className={primaryButton} disabled={busy || !link.trim()} onClick={saveLink}>
            {v.useLink}
          </button>
        )}
        <span role="status" aria-live="polite" className="text-sm font-semibold text-status-paid-fg">{saved ? v.saved : ""}</span>
      </div>
      {error && <p role="alert" className="text-sm font-medium text-status-refused-fg">{error}</p>}
    </div>
  );
}
