"use client";

import { useEffect, useRef, useState } from "react";
import { t } from "@/lib/i18n";
import { cleanPin, googleMapsLink, MAP_START, MAP_TILES, type Pin } from "@/lib/maps/config";

const m = t.checkout.map;

/**
 * Optional "Add location on map" (checkout, every shop type). The map
 * (Leaflet + OpenStreetMap) loads only after the tap. The customer drags
 * the map / taps to place the pin; "Use my location" only where the
 * browser allows it (https or localhost) — otherwise "Drop the pin by
 * hand", never an error. Never required.
 */
export function MapPin({ value, onChange }: { value: Pin | null; onChange: (p: Pin | null) => void }) {
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={() => setOpen(true)} className="inline-flex min-h-11 items-center gap-2 rounded-full border border-sf-border bg-sf-surface px-4 text-sm font-semibold">
          <span aria-hidden>📍</span>
          {value ? m.change : m.add}
        </button>
        {value && (
          <>
            <a href={googleMapsLink(value)} target="_blank" rel="noopener noreferrer" className="text-sm font-semibold text-sf-accent-text underline underline-offset-4">{m.saved}</a>
            <button type="button" onClick={() => onChange(null)} className="min-h-11 text-sm underline underline-offset-4">{m.remove}</button>
          </>
        )}
      </div>
    );
  }
  return <MapBox value={value} onChange={onChange} onDone={() => setOpen(false)} />;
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
