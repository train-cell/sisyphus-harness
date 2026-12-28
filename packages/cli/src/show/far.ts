/** How far a long call is, by the event `call_progress`: the last word of whoever does it, and no promise of the harness. */
import { CALL_PROGRESS } from "@harness/tools";
import { oneLine } from "@harness/tools/text";

const MOST_WORDS = 160;

/** `40 %, reading` or `17 so far`. Null for every other event. */
export function farText(
  { phase, done, of, text }: Readonly<Record<string, unknown>>,
  language: "en" | "el",
): string | null {
  if (phase !== CALL_PROGRESS || typeof done !== "number" || !Number.isFinite(done)) return null;
  const isKnown = typeof of === "number" && of > 0;
  const count = Math.round(done * 10) / 10;
  const far = isKnown
    ? `${Math.min(100, Math.floor((100 * done) / of))} %`
    : language === "el"
      ? `${count} ως τώρα`
      : `${count} so far`;
  const words = typeof text === "string" ? oneLine(text, MOST_WORDS) : "";
  return words === "" ? far : `${far}, ${words}`;
}
