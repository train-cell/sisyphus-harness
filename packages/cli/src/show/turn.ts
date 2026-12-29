/** A run that waits for its turn at a model of this computer, because another task asks it now (`team/home-line.ts`), in the words of every surface. */
import type { JsonValue } from "@harness/protocol";
import { oneLine, visible } from "@harness/tools/text";
import type { Language } from "../history/language.ts";

/** What the record says when a run begins to wait, and when its turn has come. */
export const [WAITS_FOR_TURN, HAS_TURN] = ["waits_for_turn", "has_turn"] as const;

const WAITS: Record<Language, string> = {
  en: "another task asks this model now, so this one waits for its turn",
  el: "άλλη εργασία ρωτά τώρα αυτό το μοντέλο, οπότε αυτή περιμένει τη σειρά της",
};

/** Each run says it once, however often it waits: the lines of the first ones would stand between all of its answers. */
export class TurnLines {
  readonly #said = new Set<string>();

  /** Null for one that has said it. `below` is the agent that waits, when it is not the run itself. */
  of(
    { below, asked_by }: { readonly [name: string]: JsonValue | undefined },
    language: Language,
  ): string | null {
    const who = typeof below === "string" ? below : "";
    if (this.#said.has(who)) return null;
    this.#said.add(who);
    const name = typeof asked_by === "string" ? `${oneLine(visible(asked_by), 80)}: ` : "";
    return `${name}${WAITS[language]}`;
  }
}
