"use client";

import { useEffect, useRef, useState } from "react";
import { LocateFixed, Loader2 } from "lucide-react";
import type { Map as LMap, Marker, Circle } from "leaflet";
import { Button } from "@/components/ui/button";
import { useT } from "@/i18n/client";

/**
 * Downloads the map code in the background (once), so a screen with a map shows it at once.
 * Called where a map is likely next: the cart (checkout), the location chip, the dashboard.
 */
export function preloadMap() {
  if (typeof window === "undefined") return;
  const go = () => void import("leaflet").catch(() => {});
  if ("requestIdleCallback" in window) window.requestIdleCallback(go, { timeout: 4000 });
  else setTimeout(go, 1500);
}

export type Pin = { lat: number; lng: number };

const BEIRUT: Pin = { lat: 33.8938, lng: 35.5018 };

/** Google Maps browser key (restricted to numnum.me), set in the hosting settings. Without it, or if Google fails to load, maps use OpenStreetMap. */
const GOOGLE_KEY = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY?.trim() || "";

// The Google Maps script has no types installed here; only the few calls below are used.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type GMaps = any;
let googleLoad: Promise<GMaps> | null = null;
let googleFailed = false;

function loadGoogle(): Promise<GMaps> {
  const w = window as unknown as { google?: { maps?: GMaps }; __nnGmapsReady?: () => void; gm_authFailure?: () => void };
  if (w.google?.maps?.importLibrary) return Promise.resolve(w.google.maps);
  googleLoad ??= new Promise((resolve, reject) => {
    w.__nnGmapsReady = () => resolve(w.google!.maps);
    // Google calls this when the key is refused (wrong key, billing off, site not allowed).
    w.gm_authFailure = () => {
      googleFailed = true;
      window.dispatchEvent(new Event("nn-gmaps-failed"));
    };
    const s = document.createElement("script");
    s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(GOOGLE_KEY)}&v=weekly&loading=async&region=LB&callback=__nnGmapsReady`;
    s.async = true;
    s.onerror = () => {
      googleLoad = null;
      googleFailed = true;
      reject(new Error("Google Maps didn't load"));
    };
    document.head.appendChild(s);
  });
  return googleLoad;
}

const PIN_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="34" height="34"><path fill="#ff5412" stroke="#fff" stroke-width="1.5" d="M12 2C7.6 2 4 5.5 4 9.9 4 15.5 12 22 12 22s8-6.5 8-12.1C20 5.5 16.4 2 12 2z"/><circle cx="12" cy="10" r="3" fill="#fff"/></svg>';
const round = (n: number) => Number(n.toFixed(6));

/**
 * Drag-the-pin map. Google Maps when a key is set, else OpenStreetMap (no key). Starts at
 * `value`, else the device location when the user taps "Use my location", else Beirut.
 * Optional `radiusKm` draws a delivery circle around the pin (restaurant setup); `rings` adds
 * fainter inner circles (km) for delivery fee zones.
 */
export function MapPicker(props: { value: Pin | null; onChange: (p: Pin) => void; radiusKm?: number; rings?: number[]; height?: number; autoLocate?: boolean }) {
  const [google, setGoogle] = useState(!!GOOGLE_KEY && !googleFailed);
  useEffect(() => {
    if (!google) return;
    const off = () => setGoogle(false);
    window.addEventListener("nn-gmaps-failed", off);
    return () => window.removeEventListener("nn-gmaps-failed", off);
  }, [google]);
  return google ? <GoogleMap {...props} onFail={() => setGoogle(false)} /> : <LeafletMap {...props} />;
}

function GoogleMap({ value, onChange, radiusKm, rings = [], height = 260, autoLocate, onFail }: { value: Pin | null; onChange: (p: Pin) => void; radiusKm?: number; rings?: number[]; height?: number; autoLocate?: boolean; onFail: () => void }) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<GMaps>(null);
  const marker = useRef<GMaps>(null);
  const circles = useRef<GMaps[]>([]);
  const changeRef = useRef(onChange);
  changeRef.current = onChange;
  const [ready, setReady] = useState(false);
  const { locating, error, locate } = useLocate(changeRef);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const g = await loadGoogle();
        const [{ Map }, { Marker }] = await Promise.all([g.importLibrary("maps"), g.importLibrary("marker")]);
        if (cancelled || !el.current || map.current) return;
        const start = value ?? BEIRUT;
        const m = new Map(el.current, { center: start, zoom: value ? 16 : 13, disableDefaultUI: true, zoomControl: true, clickableIcons: false, gestureHandling: "greedy" });
        const mk = new Marker({ map: m, position: start, draggable: true, icon: { url: "data:image/svg+xml;charset=UTF-8," + encodeURIComponent(PIN_SVG), anchor: new g.Point(17, 34) } });
        const set = (ll: GMaps) => changeRef.current({ lat: round(ll.lat()), lng: round(ll.lng()) });
        mk.addListener("dragend", () => set(mk.getPosition()));
        m.addListener("click", (e: GMaps) => {
          mk.setPosition(e.latLng);
          set(e.latLng);
        });
        map.current = m;
        marker.current = mk;
        setReady(true);
        if (!value && autoLocate) locate();
      } catch {
        if (!cancelled) onFail();
      }
    })();
    return () => {
      cancelled = true;
      circles.current.forEach((c) => c.setMap(null));
      marker.current?.setMap(null);
      map.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // keep marker/circles in sync with props
  useEffect(() => {
    const g = (window as unknown as { google?: { maps?: GMaps } }).google?.maps;
    if (!ready || !g || !map.current || !marker.current) return;
    if (value) {
      const cur = marker.current.getPosition();
      if (!cur || Math.abs(cur.lat() - value.lat) > 1e-6 || Math.abs(cur.lng() - value.lng) > 1e-6) {
        marker.current.setPosition(value);
        map.current.setCenter(value);
        map.current.setZoom(Math.max(map.current.getZoom() ?? 0, 15));
      }
    }
    circles.current.forEach((c) => c.setMap(null));
    circles.current = [];
    if (radiusKm && value) {
      const main = new g.Circle({ map: map.current, center: value, radius: radiusKm * 1000, strokeColor: "#ff5412", strokeWeight: 2, fillColor: "#ff5412", fillOpacity: 0.08, clickable: false });
      circles.current.push(main);
      for (const km of rings) if (km > 0 && km < radiusKm) circles.current.push(new g.Circle({ map: map.current, center: value, radius: km * 1000, strokeColor: "#ff5412", strokeWeight: 1, strokeOpacity: 0.6, fillOpacity: 0, clickable: false }));
      map.current.fitBounds(main.getBounds(), 12);
    }
  }, [ready, value?.lat, value?.lng, radiusKm, rings.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps

  return <MapFrame el={el} height={height} locating={locating} error={error} locate={locate} />;
}

/** "Use my location": asks the device, then moves the pin. */
function useLocate(changeRef: { current: (p: Pin) => void }) {
  const [locating, setLocating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  function locate() {
    if (!navigator.geolocation) return setError("Location isn't available on this device — drag the pin instead.");
    setLocating(true);
    setError(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        changeRef.current({ lat: round(pos.coords.latitude), lng: round(pos.coords.longitude) });
      },
      () => {
        setLocating(false);
        setError("We couldn't get your location. Drag the pin to your door instead.");
      },
      { enableHighAccuracy: true, timeout: 15000 },
    );
  }
  return { locating, error, locate };
}

function MapFrame({ el, height, locating, error, locate }: { el: React.RefObject<HTMLDivElement | null>; height: number; locating: boolean; error: string | null; locate: () => void }) {
  const t = useT();
  return (
    <div>
      <div className="relative overflow-hidden rounded-2xl border border-black/10" style={{ height }}>
        <div ref={el} className="h-full w-full" aria-label={t("Map — drag the pin to the exact location")} />
        <Button type="button" size="sm" variant="outline" onClick={locate} className="absolute bottom-3 end-3 z-[500] shadow-md">
          {locating ? <Loader2 className="h-4 w-4 animate-spin" /> : <LocateFixed className="h-4 w-4" />} {t("Use my location")}
        </Button>
      </div>
      <p className="mt-1 text-xs text-ink-muted">{t(error ?? "Drag the pin or tap the map to set the exact spot.")}</p>
    </div>
  );
}

/** OpenStreetMap through Leaflet: no key needed. */
function LeafletMap({ value, onChange, radiusKm, rings = [], height = 260, autoLocate }: { value: Pin | null; onChange: (p: Pin) => void; radiusKm?: number; rings?: number[]; height?: number; autoLocate?: boolean }) {
  const t = useT();
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<LMap | null>(null);
  const marker = useRef<Marker | null>(null);
  const circle = useRef<Circle | null>(null);
  const ringRefs = useRef<Circle[]>([]);
  const changeRef = useRef(onChange);
  changeRef.current = onChange;
  const { locating, error, locate } = useLocate(changeRef);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const L = (await import("leaflet")).default;
      if (cancelled || !el.current || map.current) return;
      const start = value ?? BEIRUT;
      const m = L.map(el.current, { zoomControl: false, attributionControl: true }).setView([start.lat, start.lng], value ? 16 : 13);
      L.control.zoom({ zoomInTitle: t("Zoom in"), zoomOutTitle: t("Zoom out") }).addTo(m);
      m.attributionControl.setPrefix(false); // keeps "© OpenStreetMap", drops the Leaflet ad link
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap" }).addTo(m);
      const icon = L.divIcon({ className: "", html: '<div style="width:34px;height:34px;transform:translate(-50%,-100%);position:absolute;left:0;top:0"><svg viewBox="0 0 24 24" width="34" height="34"><path fill="#ff5412" stroke="#fff" stroke-width="1.5" d="M12 2C7.6 2 4 5.5 4 9.9 4 15.5 12 22 12 22s8-6.5 8-12.1C20 5.5 16.4 2 12 2z"/><circle cx="12" cy="10" r="3" fill="#fff"/></svg></div>', iconSize: [0, 0] });
      const mk = L.marker([start.lat, start.lng], { draggable: true, icon }).addTo(m);
      mk.on("dragend", () => {
        const p = mk.getLatLng();
        changeRef.current({ lat: Number(p.lat.toFixed(6)), lng: Number(p.lng.toFixed(6)) });
      });
      m.on("click", (e) => {
        mk.setLatLng(e.latlng);
        changeRef.current({ lat: Number(e.latlng.lat.toFixed(6)), lng: Number(e.latlng.lng.toFixed(6)) });
      });
      map.current = m;
      marker.current = mk;
      if (!value && autoLocate) locate();
    })();
    return () => {
      cancelled = true;
      map.current?.stop();
      map.current?.remove();
      map.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // keep marker/circle in sync with props
  useEffect(() => {
    (async () => {
      const L = (await import("leaflet")).default;
      if (!map.current || !marker.current) return;
      if (value) {
        const cur = marker.current.getLatLng();
        if (Math.abs(cur.lat - value.lat) > 1e-6 || Math.abs(cur.lng - value.lng) > 1e-6) {
          marker.current.setLatLng([value.lat, value.lng]);
          // No animation: an animation still running when the page leaves the map makes Leaflet throw.
          map.current.setView([value.lat, value.lng], Math.max(map.current.getZoom(), 15), { animate: false });
        }
      }
      circle.current?.remove();
      circle.current = null;
      ringRefs.current.forEach((c) => c.remove());
      ringRefs.current = [];
      if (radiusKm && value) {
        circle.current = L.circle([value.lat, value.lng], { radius: radiusKm * 1000, color: "#ff5412", weight: 2, fillOpacity: 0.08 }).addTo(map.current);
        for (const km of rings) if (km > 0 && km < radiusKm) ringRefs.current.push(L.circle([value.lat, value.lng], { radius: km * 1000, color: "#ff5412", weight: 1, dashArray: "4 6", fill: false }).addTo(map.current));
        map.current.fitBounds(circle.current.getBounds(), { padding: [12, 12], animate: false });
      }
    })();
  }, [value?.lat, value?.lng, radiusKm, rings.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps

  return <MapFrame el={el} height={height} locating={locating} error={error} locate={locate} />;
}
