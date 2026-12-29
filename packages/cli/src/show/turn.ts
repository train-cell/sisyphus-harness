/**
 * What a run says of its turn at a model of this computer, in the words of every surface: another task asks it now (`team/home-line.ts`), or
 * another model is in the memory of the server (`team/in-memory.ts`).
 */
import type { JsonValue } from "@harness/protocol";
import { oneLine, visible } from "@harness/tools/text";
import type { Language } from "../history/language.ts";

/** What the record says when a run begins to wait, and when its turn has come. */
export const [WAITS_FOR_TURN, HAS_TURN] = ["waits_for_turn", "has_turn"] as const;
/** A task of a person goes on, and its model may put another one out of the memory of the server. */
export const PUTS_OUT = "puts_out";
/** Work in the background goes on, although the server does not say whether it puts one out. */
export const LOADED_UNKNOWN = "loaded_unknown";

type Payload = { readonly [name: string]: JsonValue | undefined };

interface Words {
  readonly waits: string;
  readonly holds: (loaded: string) => string;
  readonly putsOut: (loaded: string, model: string) => string;
  readonly unknown: (model: string) => string;
}
const WORDS: Record<Language, Words> = {
  en: {
    waits: "another task asks this model now, so this one waits for its turn",
    holds: (loaded) =>
      `${loaded} is in the memory of the model server, and work in the background puts no model out, so this one waits`,
    putsOut: (loaded, model) =>
      `${model} is not in memory yet, and its server may put ${loaded} out for it`,
    unknown: (model) =>
      `the server of ${model} does not say what it has in memory, so nobody knows whether this puts another model out`,
  },
  el: {
    waits: "άλλη εργασία ρωτά τώρα αυτό το μοντέλο, οπότε αυτή περιμένει τη σειρά της",
    holds: (loaded) =>
      `στη μνήμη του διακομιστή των μοντέλων είναι το ${loaded}, και μια δουλειά στο παρασκήνιο δεν βγάζει κανένα μοντέλο από εκεί, οπότε αυτή περιμένει`,
    putsOut: (loaded, model) =>
      `το ${model} δεν είναι ακόμη στη μνήμη, και ο διακομιστής του ίσως βγάλει από εκεί το ${loaded}`,
    unknown: (model) =>
      `ο διακομιστής του ${model} δεν λέει τι έχει στη μνήμη, οπότε κανείς δεν ξέρει αν έτσι βγαίνει από εκεί άλλο μοντέλο`,
  },
};

/** Each run says each of them once, however often it waits: the lines of the first ones would stand between all of its answers. */
export class TurnLines {
  readonly #said = new Set<string>();

  /** Null for one that has said it. `below` is the agent that waits, when it is not the run itself. */
  of(payload: Payload, language: Language): string | null {
    const { below, asked_by } = payload;
    const what = wordsOf(payload, language);
    const who = `${typeof below === "string" ? below : ""} ${what}`;
    if (this.#said.has(who)) return null;
    this.#said.add(who);
    const name = typeof asked_by === "string" ? `${shown(asked_by)}: ` : "";
    return `${name}${what}`;
  }
}

const shown = (name: string): string => oneLine(visible(name), 80);

function wordsOf({ phase, loaded, model }: Payload, language: Language): string {
  const words = WORDS[language];
  const names = (Array.isArray(loaded) ? loaded : [])
    .flatMap((one) => (typeof one === "string" ? [shown(one)] : []))
    .join(", ");
  const its = typeof model === "string" ? shown(model) : "";
  if (phase === PUTS_OUT) return words.putsOut(names, its);
  if (phase === LOADED_UNKNOWN) return words.unknown(its);
  return names === "" ? words.waits : words.holds(names);
}
