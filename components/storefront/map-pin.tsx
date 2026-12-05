"use client";

import { useEffect, useRef, useState } from "react";
import { t } from "@/lib/i18n";
import { cleanPin, googleMapsLink, MAP_START, MAP_TILES, type Pin } from "@/lib/maps/config";

const m = t.checkout.map;

/**
 * Optional delivery location (checkout, every shop type), never required.
 *   Main: "Share my current location" — one tap, the phone's GPS becomes
 *   the pin (only on https / localhost; a refusal is never an error).
 *   Backup: "Not at the address? Drop a pin on the map" (Leaflet +
 *   OpenStreetMap, loaded only after the tap) — for customers ordering
 *   for another address, or where location sharing can't run.
 * The shop gets the pin as an "Open in Google Maps" link.
 */
export function MapPin({ value, onChange }: { value: Pin | null; onChange: (p: Pin | null) => void }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [finding, setFinding] = useState(false);
  // Location sharing needs a secure page (https / localhost) and a browser that has it.
  const [canShare] = useState(() => typeof window !== "undefined" && window.isSecureContext && "geolocation" in navigator);

  function share() {
    setFinding(true);
    setNote(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setFinding(false);
        const p = cleanPin({ lat: pos.coords.latitude, lng: pos.coords.longitude });
        if (!p) {
          setNote(m.outside);
          return;
        }
        onChange(p);
        // Phones indoors can be far off: suggest checking it on the map.
        setNote(pos.coords.accuracy > 150 ? m.rough : null);
      },
      () => {
        setFinding(false);
        setNote(m.couldNot); // refused / not available: no error, offer the map
      },
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 60_000 },
    );
  }

  if (open) return <MapBox value={value} onChange={onChange} onDone={() => setOpen(false)} />;
  return (
    <div className="flex flex-col items-start gap-2">
      {value ? (
        <div className="flex flex-wrap items-center gap-3">
          <a href={googleMapsLink(value)} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-sf-accent-text underline underline-offset-4">
            <span aria-hidden>📍</span>
            {m.saved}
          </a>
          <button type="button" onClick={() => onChange(null)} className="min-h-11 text-sm underline underline-offset-4">{m.remove}</button>
        </div>
      ) : canShare ? (
        <button type="button" onClick={share} disabled={finding}
          className="inline-flex min-h-12 items-center gap-2 rounded-full bg-sf-accent px-5 text-sm font-semibold text-sf-on-accent disabled:opacity-60">
          <span aria-hidden>📍</span>
          {finding ? m.finding : m.share}
        </button>
      ) : null}
      {note && <p role="status" className="text-sm text-sf-muted">{note}</p>}
      <button type="button" onClick={() => setOpen(true)}
        className={canShare || value ? "min-h-11 text-sm font-semibold underline underline-offset-4" : "inline-flex min-h-11 items-center gap-2 rounded-full border border-sf-border bg-sf-surface px-4 text-sm font-semibold"}>
        {value ? m.change : canShare ? m.notHere : m.add}
      </button>
    </div>
  );
}

function MapBox({ value, onChange, onDone }: { value: Pin | null; onChange: (p: Pin | null) => void; onDone: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const api = useRef<{ setPin: (p: Pin, zoom?: number) => void } | null>(null);
  const [pin, setPin] = useState<Pin | null>(value);
  const [note, setNote] = useState<string | null>(null);
  // "Use my location" needs a secure page (https / localhost) and a browser that has it.
  const [canLocate] = useState(() => typeof window !== "undefined" && window.isSecureContext && "geolocation" in navigator);

  useEffect(() => {
    let map: import("leaflet").Map | null = null;
    let gone = false;
    (async () => {
      const L = (await import("leaflet")).default;
      await import("leaflet/dist/leaflet.css");
      if (gone || !box.current) return;
      const start = value ?? { lat: MAP_START.lat, lng: MAP_START.lng };
      map = L.map(box.current, { center: [start.lat, start.lng], zoom: value ? 17 : MAP_START.zoom });
      L.tileLayer(MAP_TILES.url, { maxZoom: MAP_TILES.maxZoom, attribution: MAP_TILES.attribution }).addTo(map);
      // A drawn pin (no image files needed).
      const icon = L.divIcon({ className: "sf-map-pin", html: "<span></span>", iconSize: [28, 28], iconAnchor: [14, 28] });
      const marker = L.marker([start.lat, start.lng], { icon, draggable: true, keyboard: true, title: m.pin, opacity: value ? 1 : 0 }).addTo(map);
      const place = (p: Pin) => {
        const c = cleanPin(p);
        if (!c) {
          setNote(m.outside);
          return;
        }
        setNote(null);
        marker.setLatLng([c.lat, c.lng]).setOpacity(1);
        setPin(c);
      };
      map.on("click", (e) => place({ lat: e.latlng.lat, lng: e.latlng.lng }));
      marker.on("dragend", () => {
        const ll = marker.getLatLng();
        place({ lat: ll.lat, lng: ll.lng });
      });
      api.current = {
        setPin: (p, zoom) => {
          place(p);
          map?.setView([p.lat, p.lng], zoom ?? map.getZoom());
        },
      };
    })();
    return () => {
      gone = true;
      map?.remove();
    };
    // The map is made once; later pins go through api.current.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function locate() {
    setNote(m.finding);
    navigator.geolocation.getCurrentPosition(
      (pos) => api.current?.setPin({ lat: pos.coords.latitude, lng: pos.coords.longitude }, 17),
      () => setNote(m.byHand), // refused / not available: no error, just drop it by hand
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 },
    );
  }

  return (
    <div className="flex flex-col gap-3 rounded-2xl border border-sf-border bg-sf-surface p-3">
      <p className="text-sm text-sf-muted">{m.help}</p>
      <div ref={box} role="application" aria-label={m.mapLabel} className="relative z-0 h-72 w-full overflow-hidden rounded-xl" />
      {note && <p role="status" className="text-sm text-sf-muted">{note}</p>}
      <div className="flex flex-wrap gap-2">
        {canLocate ? (
          <button type="button" onClick={locate} className="min-h-11 rounded-full border border-sf-border px-4 text-sm font-semibold">{m.useMine}</button>
        ) : (
          <p className="text-sm text-sf-muted">{m.byHand}</p>
        )}
        <span className="flex-1" />
        <button type="button" onClick={onDone} className="min-h-11 rounded-full border border-sf-border px-4 text-sm font-semibold">{m.cancel}</button>
        <button type="button" disabled={!pin} onClick={() => { onChange(pin); onDone(); }}
          className="min-h-11 rounded-full bg-sf-accent px-4 text-sm font-semibold text-sf-on-accent disabled:opacity-50">
          {m.save}
        </button>
      </div>
    </div>
  );
}
