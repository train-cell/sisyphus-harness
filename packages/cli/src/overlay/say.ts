/** What every command of the overlay does with the answers of the engine: it says them in the language of the person. */
import { visible } from "@harness/tools/text";
import type { Invocation } from "../command.ts";
import { Interrupted, NotAvailable } from "../errors.ts";
import { languageOf } from "../history/language.ts";
import { type Words, wordsIn } from "../history/words.ts";
import { type Look, wrapped } from "../show/look.ts";
import { hasCheckout } from "../trials/checkout.ts";
import { type Note, OverlayRefused, overlaySays } from "./engine.ts";
import { type OverlayWords, overlayWords } from "./words.ts";

export const ASKS = "  -y, --yes       do not ask. Needed where there is no terminal";

export const wordsFor = ({ io }: Invocation): OverlayWords => overlayWords(languageOf(io.env));
/** What a person hears who does not answer a question with yes. */
export const answersFor = ({ io }: Invocation): Words => wordsIn(languageOf(io.env));

/** The branches and the scan of an export are in a git checkout of the harness, and an installed program is none. */
export function needsCheckout(words: OverlayWords, root?: string): void {
  if (!hasCheckout(root)) throw new NotAvailable(words.noCheckout);
}

/** What the engine refuses is said in the language of the person, with the names that it is about. */
export async function asked<T>(
  invocation: Invocation,
  words: OverlayWords,
  command: string,
  ...wish: readonly string[]
): Promise<T> {
  needsCheckout(words);
  const { output, look } = invocation;
  const tells = (step: string) => {
    const said = words.steps[step];
    if (said !== undefined) output.note(look.quiet(wrapped(said, look.width)));
  };
  // The names come out of a repository, also out of one that nobody has checked yet.
  const shown = <U>(answer: U): U => (output.form === "human" ? harmless(answer) : answer);
  try {
    return shown(await overlaySays<T>(invocation, tells, command, ...wish));
  } catch (error) {
    if (error instanceof Interrupted) throw new Interrupted(words.stopped);
    if (!(error instanceof OverlayRefused)) throw error;
    const said = words.refused[error.code]?.(error.about) ?? error.message;
    throw new OverlayRefused(error.code, said, error.about, shown(error.more));
  }
}

/** The same with every sign made visible that a terminal would obey. */
const harmless = <T>(answer: T): T =>
  JSON.parse(JSON.stringify(answer), (_, value: unknown) =>
    typeof value === "string" ? visible(value) : value,
  ) as T;

export const notesText = (notes: readonly Note[], words: OverlayWords, look: Look): string[] =>
  notes.map(({ code, about, text }) =>
    look.warn(wrapped(words.notes[code]?.(about) ?? text, look.width)),
  );

export const textOfAll = (
  notes: readonly Note[],
  lines: readonly string[],
  words: OverlayWords,
  look: Look,
): string =>
  [...notesText(notes, words, look), ...lines.map((line) => wrapped(line, look.width))].join("\n");
