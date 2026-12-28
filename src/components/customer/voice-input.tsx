"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Loader2, Mic, X } from "lucide-react";
import { appGeneration, isNativeApp } from "@/lib/push-client";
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

const MAX_SECONDS = 25;
/** Stop by itself this long after they stop talking (once they've said something). */
const SILENCE_MS = 1500;
/** Stop if they haven't started talking after this long. */
const NO_SPEECH_MS = 6000;

/** The browser's own speech recognition. Never inside the store apps: their web views don't offer it safely. */
function browserRecognition(): RecognitionCtor | null {
  if (typeof window === "undefined" || isNativeApp()) return null;
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export async function postJson<T>(url: string, body: BodyInit, type: string): Promise<T> {
  const res = await fetch(url, { method: "POST", body, headers: { "Content-Type": type } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Voice search isn't available right now. Try typing instead.");
  return data as T;
}

/**
 * Voice input shared by voice search and voice ordering. The short recording is transcribed on the
 * server (Arabic, English or both) when that is set up, else by the browser's own recognizer; the
 * text then goes to `onText`, which throws an Error with a message to show when it fails.
 */
/** `overlay: false`: the caller shows listening and thinking itself (the Ask numnum chat); only errors pop up. */
/**
 * The Android store app has no microphone permission (see docs/next-app-build.md), so its web view can't record: there the mic
 * hands over to the keyboard's own voice typing (Samsung and Gboard both have a mic key).
 */
export function micBlockedInApp(): boolean {
  if (typeof navigator === "undefined" || !/NumnumApp\//.test(navigator.userAgent)) return false;
  // App builds from generation 2 on have the microphone permission on Android too.
  if (appGeneration() >= 2) return false;
  const cap = (window as unknown as { Capacitor?: { getPlatform(): string } }).Capacitor;
  return cap ? cap.getPlatform() === "android" : /Android/i.test(navigator.userAgent);
}

export function useVoiceInput({ transcribe, onText, hint, thinking, overlay = true, onNoMic }: { transcribe: boolean; onText: (text: string) => Promise<void>; hint: string; thinking: string; overlay?: boolean; onNoMic?: () => void }) {
  const t = useT();
  const locale = useLocale();
  const [phase, setPhase] = useState<"idle" | "listening" | "thinking">("idle");
  const [heard, setHeard] = useState("");
  const [error, setError] = useState<string | null>(null);
  const stopRef = useRef<() => void>(() => {});
  const cancelled = useRef(false);
  const silentClip = useRef(false);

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
      await onText(said);
      setPhase("idle");
    } catch (e) {
      if (cancelled.current) return;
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
      if (onNoMic) onNoMic();
      else setError(t("Allow the microphone to search by voice, or use the microphone on your keyboard."));
      return;
    }
    const type = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm"].find((m) => MediaRecorder.isTypeSupported?.(m)) ?? "";
    const rec = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    const timer = setTimeout(() => rec.state === "recording" && rec.stop(), MAX_SECONDS * 1000);
    // End of speech: watch the microphone level and stop shortly after they go quiet, so the answer
    // starts as soon as they finish instead of waiting for a tap.
    let audio: AudioContext | null = null;
    let raf = 0;
    try {
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (Ctx) {
        audio = new Ctx();
        const analyser = audio.createAnalyser();
        analyser.fftSize = 1024;
        audio.createMediaStreamSource(stream).connect(analyser);
        const buf = new Float32Array(analyser.fftSize);
        let spoke = false;
        let quietSince = 0;
        let noise = 0.01;
        const began = performance.now();
        const tick = () => {
          if (rec.state !== "recording") return;
          analyser.getFloatTimeDomainData(buf);
          let sum = 0;
          for (const v of buf) sum += v * v;
          const level = Math.sqrt(sum / buf.length);
          if (!spoke) noise = noise * 0.95 + level * 0.05;
          const loud = level > Math.max(0.02, noise * 2.5);
          const now = performance.now();
          if (loud) {
            spoke = true;
            quietSince = 0;
          } else if (!spoke && now - began > NO_SPEECH_MS) {
            silentClip.current = true;
            rec.stop();
            return;
          } else if (spoke) {
            quietSince ||= now;
            if (now - quietSince > SILENCE_MS) {
              rec.stop();
              return;
            }
          }
          raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
      }
    } catch {
      // No level meter: they tap to stop, or the time limit ends it.
    }
    silentClip.current = false;
    rec.onstop = async () => {
      clearTimeout(timer);
      cancelAnimationFrame(raf);
      void audio?.close().catch(() => {});
      stream.getTracks().forEach((tr) => tr.stop());
      if (cancelled.current) return;
      if (silentClip.current) {
        setPhase("idle");
        setError(t("I didn't hear anything. Tap the mic and try again."));
        return;
      }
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
    // Synchronous, inside the tap, so the keyboard opens.
    if (onNoMic && micBlockedInApp()) {
      onNoMic();
      return;
    }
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

  const ui = (
    <>
      {/* In a portal: the sticky, blurred search bar would otherwise trap these "fixed" layers inside it. */}
      {overlay && phase !== "idle" && createPortal(
        <div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/40 sm:items-center" onClick={cancel}>
          <div className="w-full max-w-md rounded-t-3xl bg-white px-6 pb-10 pt-6 text-center shadow-2xl sm:rounded-3xl" style={{ paddingBottom: "calc(var(--safe-bottom) + 2.5rem)" }} onClick={(e) => e.stopPropagation()} role="dialog" aria-label={hint}>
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
            <p className="mt-5 text-lg font-extrabold">{phase === "listening" ? t("Listening…") : thinking}</p>
            <p className="mt-2 min-h-[3rem] text-base text-ink-soft" dir="auto">
              {heard ? `“${heard}”` : hint}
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
  return { start, stop: () => stopRef.current(), cancel, ui, phase, heard };
}
