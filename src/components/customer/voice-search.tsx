"use client";

import { Mic } from "lucide-react";
import type { SmartFilters } from "@/lib/smart-search";
import { useT } from "@/i18n/client";
import { postJson, useVoiceInput } from "./voice-input";

/** Mic button for Explore: say "a chicken burger under $6 in Beirut" and the filters are set (see lib/smart-search). */
export function VoiceSearch({ onFilters, transcribe }: { onFilters: (f: SmartFilters, said: string) => void; transcribe: boolean }) {
  const t = useT();
  const voice = useVoiceInput({
    transcribe,
    hint: t("Try: “a chicken burger under $6 in Beirut”"),
    thinking: t("Finding it for you…"),
    // No microphone here (the Android app): open the search box so the keyboard's own mic can be used.
    onNoMic: () => {
      const box = document.querySelector<HTMLInputElement>('input[type="search"]');
      box?.focus();
      box?.setAttribute("placeholder", t("Tap the mic on your keyboard and speak"));
    },
    onText: async (said) => {
      const { filters } = await postJson<{ filters: SmartFilters }>("/api/search/understand", JSON.stringify({ text: said }), "application/json");
      onFilters(filters, said);
    },
  });
  return (
    <>
      <button type="button" onClick={voice.start} className="grid h-12 w-12 shrink-0 place-items-center rounded-xl border border-black/10 bg-white text-brand-600" aria-label={t("Search by voice")} data-testid="voice-search">
        <Mic className="h-5 w-5" />
      </button>
      {voice.ui}
    </>
  );
}
