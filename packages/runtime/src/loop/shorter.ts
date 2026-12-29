/**
 * What a request that is too large is sent again with (plan 7.1): each result of a tool call keeps its first characters and says
 * that it was cut. The words of the person and of the model stay whole, and so do the calls. Null when no result is long enough
 * for a cut to make the request shorter.
 */
import type { Message } from "@earendil-works/pi-ai";

/** Characters that a result keeps. */
export const KEPT_CHARS = 1_024;
const MARK = "\n[shortened: this result was cut, because the request was too large]";

export function shortenResults(messages: readonly Message[]): Message[] | null {
  let changed = false;
  const next = messages.map((message): Message => {
    if (message.role !== "toolResult") return message;
    const content = message.content.map((part) => {
      // A text that the cut would not make shorter stays as it is.
      if (part.type !== "text" || part.text.length <= KEPT_CHARS + MARK.length) return part;
      changed = true;
      // Whole characters only: a cut inside a pair of surrogates is no text.
      return { ...part, text: [...part.text].slice(0, KEPT_CHARS).join("") + MARK };
    });
    return { ...message, content };
  });
  return changed ? next : null;
}
