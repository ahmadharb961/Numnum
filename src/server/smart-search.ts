import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { MAX_SMART_TEXT, SMART_SEARCH_SCHEMA, sanitizeSmartFilters, smartSearchPrompt, type SmartFilters } from "@/lib/smart-search";
import { facets } from "./search";
import { getSettings } from "./settings";

export class SmartSearchError extends Error {
  status = 400;
}

/** True when the AI key is in the hosting settings (the mic button hides otherwise). */
export const smartSearchConfigured = () => Boolean(process.env.ANTHROPIC_API_KEY);
/** Server speech-to-text needs a Cloudflare token allowed to use Workers AI (CLOUDFLARE_AI_API_TOKEN). */
export const transcribeConfigured = () => Boolean(process.env.CLOUDFLARE_AI_API_TOKEN && process.env.CLOUDFLARE_ACCOUNT_ID);

/** "a chicken burger under $6 in Beirut" → { type: dishes, category: burgers, q: chicken, maxPrice: 6, area: Beirut }. */
export async function understandSearch(text: string): Promise<SmartFilters> {
  const said = text.trim().slice(0, MAX_SMART_TEXT);
  if (!said) throw new SmartSearchError("Say what you're looking for");
  if (!smartSearchConfigured()) throw new SmartSearchError("Voice search isn't set up yet");
  const [f, settings] = await Promise.all([facets(), getSettings()]);
  const known = { categories: f.categories.map((c) => ({ slug: c.slug, name: c.name })), areas: f.areas, cuisines: f.cuisines };
  try {
    const msg = await new Anthropic().messages.create({
      // A short sentence into a few fields: the small, fast model is enough.
      model: "claude-haiku-5-5",
      max_tokens: 2000,
      output_config: { effort: "low", format: { type: "json_schema", schema: SMART_SEARCH_SCHEMA } },
      system: smartSearchPrompt(known, settings.lbpPerUsd),
      messages: [{ role: "user", content: said }],
    });
    if (msg.stop_reason === "refusal") throw new SmartSearchError("Try saying it another way");
    const text = msg.content.find((b) => b.type === "text");
    if (!text || text.type !== "text") throw new SmartSearchError("Try saying it another way");
    return sanitizeSmartFilters(JSON.parse(text.text), known);
  } catch (e) {
    if (e instanceof SmartSearchError) throw e;
    if (e instanceof Anthropic.RateLimitError) throw new SmartSearchError("Voice search is busy. Try again in a moment.");
    console.error("[smart-search]", e);
    throw new SmartSearchError("Voice search isn't available right now. Try typing instead.");
  }
}

const MAX_AUDIO_BYTES = 2_000_000; // ~15 s of compressed speech is far smaller.

type WhisperResult = { text?: string; segments?: { start?: number; end?: number; avg_logprob?: number }[] };

/**
 * Lines Whisper is known to invent on unclear audio, learned from video subtitles: credits and
 * "subscribe" calls that were never said.
 */
const WHISPER_INVENTIONS = /ترجمة نانسي قنقر|نانسي قنقر|اشتركوا في القناة|اشترك في القناة|شكرا للمشاهدة|شكراً للمشاهدة|المترجم|thanks? for watching|subtitles? by|please subscribe|subscribe to (my|the|our) channel|amara\.org/giu;

/** A transcript with Whisper's invented lines removed; empty if nothing real is left. */
function cleaned(r: WhisperResult | null): string {
  const text = (r?.text ?? "").replace(WHISPER_INVENTIONS, " ").replace(/\s+/g, " ").trim();
  return /[\p{L}\p{N}]/u.test(text) ? text : "";
}

/** How sure Whisper was of a transcript: average log-probability, weighted by each segment's length. */
function confidence(r: WhisperResult): number {
  const segs = (r.segments ?? []).filter((s) => typeof s.avg_logprob === "number");
  if (!segs.length) return -Infinity;
  let sum = 0;
  let weight = 0;
  for (const s of segs) {
    const w = Math.max(0.1, (s.end ?? 0) - (s.start ?? 0));
    sum += s.avg_logprob! * w;
    weight += w;
  }
  return sum / weight;
}

/** The last speech-to-text failure's HTTP status ("429", "401"…), sent in a response header for diagnosis. */
export let lastSpeechError = "";

async function whisper(account: string, token: string, audio: string, language?: "en" | "ar"): Promise<WhisperResult | null> {
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/@cf/openai/whisper-large-v3-turbo`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ audio, language }),
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null);
  if (!res?.ok) {
    lastSpeechError = String(res?.status ?? "no-response");
    console.error("[transcribe]", language, res?.status, res ? (await res.text()).slice(0, 300) : "no response");
    return null;
  }
  return ((await res.json()) as { result?: WhisperResult }).result ?? null;
}

const MIX_PROMPT = `You receive two transcriptions of the same short voice clip from a customer of a food app in Lebanon: one written in Latin letters, one in Arabic letters. Lebanese people often mix Arabic and English (and some French) in one sentence.
Write what was actually said, word by word: each Arabic word in Arabic letters, each English or French word (dish names like burger, fries, pizza, brand names like Diet Pepsi, numbers said in English) in Latin letters. A sentence said entirely in English stays entirely in English; one said entirely in Arabic stays entirely in Arabic.
Use only words found in the transcriptions. Don't translate, correct, add or explain anything. Reply with the sentence only.`;

/** "بدي برغر" + "Baddi burger" → "بدي burger": each word in the script of the language it was spoken in. */
async function mixScripts(latin: string, arabic: string): Promise<string | null> {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  try {
    const msg = await new Anthropic().messages.create({
      model: "claude-haiku-5-5",
      max_tokens: 300,
      // No thinking: this only rewrites a sentence, and voice must be fast.
      thinking: { type: "disabled" },
      output_config: { effort: "low" },
      system: MIX_PROMPT,
      messages: [{ role: "user", content: `Latin letters: ${latin}\nArabic letters: ${arabic}` }],
    });
    const block = msg.content.find((b) => b.type === "text");
    const text = msg.stop_reason === "end_turn" && block?.type === "text" ? block.text.trim() : "";
    return text && text.length <= MAX_SMART_TEXT ? text : null;
  } catch (e) {
    console.error("[transcribe] mix", e);
    return null;
  }
}

/**
 * Speech to text for phones without built-in browser speech recognition (the numnum iPhone app):
 * the recording goes to Cloudflare Workers AI (Whisper) on numnum's Cloudflare account.
 * Customers speak English or Arabic, and a Lebanese accent can make Whisper's own language guess
 * write English words in Arabic script ("burger" → "برغر"), and Whisper writes a whole clip in
 * one script. So the clip is transcribed in Latin and in Arabic letters at the same time, and a fast
 * model merges the two word by word ("بدي burger"); if that fails, the transcript Whisper is more
 * confident in wins.
 */
export async function transcribe(audio: ArrayBuffer): Promise<string> {
  if (!audio.byteLength) throw new SmartSearchError("Nothing was recorded. Try again.");
  if (audio.byteLength > MAX_AUDIO_BYTES) throw new SmartSearchError("That was too long. Keep it short.");
  const account = process.env.CLOUDFLARE_ACCOUNT_ID;
  const token = process.env.CLOUDFLARE_AI_API_TOKEN;
  if (!account || !token) throw new SmartSearchError("Voice search isn't set up yet");
  const b64 = Buffer.from(audio).toString("base64");
  // Whisper's own guess runs alongside, used only if the confidence scores are missing.
  const [en, ar, auto] = await Promise.all([whisper(account, token, b64, "en"), whisper(account, token, b64, "ar"), whisper(account, token, b64)]);
  if (!en && !ar && !auto) throw new SmartSearchError("Voice search isn't available right now. Try typing instead.");
  const latin = cleaned(en);
  const arabic = cleaned(ar);
  const runs = [latin && en, arabic && ar].filter((r): r is WhisperResult => !!r && confidence(r) > -Infinity);
  const best = runs.length ? cleaned(runs.reduce((a, b) => (confidence(b) > confidence(a) ? b : a))) : cleaned(auto);
  if (!best) throw new SmartSearchError("I didn't catch that. Try again.");
  const mixed = latin && arabic ? await mixScripts(latin, arabic) : null;
  const merged = mixed ? cleaned({ text: mixed }) : "";
  if (merged) return merged.slice(0, MAX_SMART_TEXT);
  const text = best;
  if (!/[\p{L}\p{N}]/u.test(text)) throw new SmartSearchError("I didn't catch that. Try again.");
  return text.slice(0, MAX_SMART_TEXT);
}
