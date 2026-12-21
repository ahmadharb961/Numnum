"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Loader2, Mic, X } from "lucide-react";
import { isNativeApp } from "@/lib/push-client";
import type { SmartFilters } from "@/lib/smart-search";
import { useLocale, useT } from "@/i18n/client";
import { cn } from "@/lib/utils";

type Recognition = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
};
type RecognitionCtor = new () => Recognition;

const MAX_SECONDS = 8;

/** The browser's own speech recognition. Never inside the store apps: their web views don't offer it safely. */
function browserRecognition(): RecognitionCtor | null {
  if (typeof window === "undefined" || isNativeApp()) return null;
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

async function postJson<T>(url: string, body: BodyInit, type: string): Promise<T> {
  const res = await fetch(url, { method: "POST", body, headers: { "Content-Type": type } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Voice search isn't available right now. Try typing instead.");
  return data as T;
}

/**
 * Mic button for Explore: say "a chicken burger under $6 in Beirut" and the filters are set.
 * The short recording is transcribed on the server (Arabic, English or both), or by the browser where
 * recording isn't possible; then AI turns the sentence into filters (see lib/smart-search).
 */
export function VoiceSearch({ onFilters, transcribe }: { onFilters: (f: SmartFilters, said: string) => void; transcribe: boolean }) {
  const t = useT();
  const locale = useLocale();
  const [phase, setPhase] = useState<"idle" | "listening" | "thinking">("idle");
  const [heard, setHeard] = useState("");
  const [error, setError] = useState<string | null>(null);
  const stopRef = useRef<() => void>(() => {});
  const cancelled = useRef(false);

  useEffect(() => () => stopRef.current(), []);
  useEffect(() => {
    if (!error) return;
    const id = setTimeout(() => setError(null), 5000);
    return () => clearTimeout(id);
  }, [error]);

  async function understand(text: string) {
    const said = text.trim();
    if (!said) {
      setPhase("idle");
      setError(t("I didn't catch that. Try again."));
      return;
    }
    setHeard(said);
    setPhase("thinking");
    try {
      const { filters } = await postJson<{ filters: SmartFilters }>("/api/search/understand", JSON.stringify({ text: said }), "application/json");
      if (cancelled.current) return;
      onFilters(filters, said);
      setPhase("idle");
    } catch (e) {
      setPhase("idle");
      setError(t((e as Error).message));
    }
  }

  function listenInBrowser(Ctor: RecognitionCtor) {
    const rec = new Ctor();
    rec.lang = locale === "ar" ? "ar-LB" : "en-US";
    rec.interimResults = true;
    rec.continuous = false;
    let text = "";
    let failed = false;
    rec.onresult = (e) => {
      text = Array.from(e.results).map((r) => r[0].transcript).join(" ");
      setHeard(text);
    };
    rec.onerror = (e) => {
      failed = true;
      setPhase("idle");
      setError(e.error === "not-allowed" || e.error === "service-not-allowed" ? t("Allow the microphone to search by voice.") : e.error === "no-speech" ? t("I didn't catch that. Try again.") : t("Voice search isn't available right now. Try typing instead."));
    };
    rec.onend = () => {
      if (!failed && !cancelled.current) void understand(text);
    };
    stopRef.current = () => rec.stop();
    rec.start();
  }

  async function recordAndTranscribe() {
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setPhase("idle");
      setError(t("Allow the microphone to search by voice, or use the microphone on your keyboard."));
      return;
    }
    const type = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm"].find((m) => MediaRecorder.isTypeSupported?.(m)) ?? "";
    const rec = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    const timer = setTimeout(() => rec.state === "recording" && rec.stop(), MAX_SECONDS * 1000);
    rec.onstop = async () => {
      clearTimeout(timer);
      stream.getTracks().forEach((tr) => tr.stop());
      if (cancelled.current) return;
      setPhase("thinking");
      try {
        const blob = new Blob(chunks, { type: rec.mimeType || type || "audio/webm" });
        const { text } = await postJson<{ text: string }>("/api/search/transcribe", blob, blob.type);
        if (!cancelled.current) await understand(text);
      } catch (e) {
        setPhase("idle");
        setError(t((e as Error).message));
      }
    };
    stopRef.current = () => rec.state === "recording" && rec.stop();
    rec.start();
  }

  function start() {
    setError(null);
    setHeard("");
    cancelled.current = false;
    setPhase("listening");
    // Recording + Whisper first: it hears Arabic, English or a mix of both without being told which.
    // The browser's recognizer (one language at a time) is only the fallback.
    const canRecord = transcribe && typeof MediaRecorder !== "undefined" && typeof navigator.mediaDevices?.getUserMedia === "function";
    if (canRecord) return void recordAndTranscribe();
    const Ctor = browserRecognition();
    if (Ctor) return listenInBrowser(Ctor);
    setPhase("idle");
    setError(t("Use the microphone on your keyboard to say what you want."));
  }

  function cancel() {
    cancelled.current = true;
    stopRef.current();
    setPhase("idle");
  }

  return (
    <>
      <button type="button" onClick={start} className="grid h-12 w-12 shrink-0 place-items-center rounded-xl border border-black/10 bg-white text-brand-600" aria-label={t("Search by voice")} data-testid="voice-search">
        <Mic className="h-5 w-5" />
      </button>

      {/* In a portal: the sticky, blurred search bar would otherwise trap these "fixed" layers inside it. */}
      {phase !== "idle" && createPortal(
        <div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/40 sm:items-center" onClick={cancel}>
          <div className="w-full max-w-md rounded-t-3xl bg-white px-6 pb-10 pt-6 text-center shadow-2xl sm:rounded-3xl" style={{ paddingBottom: "calc(var(--safe-bottom) + 2.5rem)" }} onClick={(e) => e.stopPropagation()} role="dialog" aria-label={t("Search by voice")}>
            <div className="flex justify-end">
              <button type="button" onClick={cancel} className="grid h-9 w-9 place-items-center rounded-full bg-black/5" aria-label={t("Cancel")}>
                <X className="h-4 w-4" />
              </button>
            </div>
            <button
              type="button"
              onClick={() => phase === "listening" && stopRef.current()}
              className={cn("relative mx-auto mt-1 grid h-24 w-24 place-items-center rounded-full text-white", phase === "listening" ? "bg-brand-500" : "bg-brand-300")}
              aria-label={phase === "listening" ? t("Done speaking") : t("Searching")}
            >
              {phase === "listening" && <span className="absolute inset-0 animate-ping rounded-full bg-brand-500/40" />}
              {phase === "listening" ? <Mic className="relative h-10 w-10" /> : <Loader2 className="h-10 w-10 animate-spin" />}
            </button>
            <p className="mt-5 text-lg font-extrabold">{phase === "listening" ? t("Listening…") : t("Finding it for you…")}</p>
            <p className="mt-2 min-h-[3rem] text-base text-ink-soft" dir="auto">
              {heard ? `“${heard}”` : t("Try: “a chicken burger under $6 in Beirut”")}
            </p>
            {phase === "listening" && <p className="mt-2 text-xs text-ink-muted">{t("Tap the microphone when you're done")}</p>}
          </div>
        </div>,
        document.body,
      )}

      {error && phase === "idle" && createPortal(
        <div className="fixed inset-x-4 z-[80] mx-auto max-w-md rounded-2xl bg-ink px-4 py-3 text-sm text-white shadow-xl" style={{ bottom: "calc(var(--safe-bottom) + 96px)" }} role="alert" onClick={() => setError(null)}>
          {error}
        </div>,
        document.body,
      )}
    </>
  );
}
