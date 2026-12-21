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

/**
 * Speech to text for phones without built-in browser speech recognition (the numnum iPhone app):
 * the recording goes to Cloudflare Workers AI (Whisper) on numnum's Cloudflare account.
 */
export async function transcribe(audio: ArrayBuffer): Promise<string> {
  if (!audio.byteLength) throw new SmartSearchError("Nothing was recorded. Try again.");
  if (audio.byteLength > MAX_AUDIO_BYTES) throw new SmartSearchError("That was too long. Keep it short.");
  const account = process.env.CLOUDFLARE_ACCOUNT_ID;
  const token = process.env.CLOUDFLARE_AI_API_TOKEN;
  if (!account || !token) throw new SmartSearchError("Voice search isn't set up yet");
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/@cf/openai/whisper-large-v3-turbo`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ audio: Buffer.from(audio).toString("base64") }),
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null);
  if (!res?.ok) {
    console.error("[transcribe]", res?.status, res ? (await res.text()).slice(0, 300) : "no response");
    throw new SmartSearchError("Voice search isn't available right now. Try typing instead.");
  }
  const data = (await res.json()) as { result?: { text?: string } };
  const text = data.result?.text?.trim() ?? "";
  if (!text) throw new SmartSearchError("I didn't catch that. Try again.");
  return text.slice(0, MAX_SMART_TEXT);
}
