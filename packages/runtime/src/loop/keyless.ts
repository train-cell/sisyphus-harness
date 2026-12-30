/**
 * The words of a model without the keys that the kernel keeps (plan Appendix B, "Redaction": before storage, and also when a key is cut in
 * two by the stream). A model can have read a key in a file or in the words of a person, and only the kernel knows which words are keys. So
 * each text goes to it before it is written down or shown. When it cannot be asked, the run does not go on: nothing is kept that nobody has
 * looked at.
 */
import { stripVTControlCharacters } from "node:util";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { JsonValue } from "@harness/protocol";
import type { RunStore, TextPiece } from "../kernel/run-store.ts";

type Keeper = Pick<RunStore, "withoutKeys">;

/** So many letters go to the kernel at once. One line of its socket holds 4 MiB, and a letter can need six bytes there. */
const MOST_AT_ONCE = 500_000;
const FIRST_HALF = /[\ud800-\udbff]$/;
/** An order to a terminal whose end has not come yet. */
const OPEN_ORDER =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the escape sign begins each order
  /(?:\u001b\](?:(?!\u0007|\u001b\\|\u009c)[\s\S]){0,2000}|[\u001b\u009b][[\]()#;?]*(?:\d{1,4}(?:[;:]\d{0,4})*)?)$/;

/** One text that comes in pieces, as the words of an answer do while the model writes them. */
export class KeylessText {
  readonly #keeper: Keeper;
  /** The pieces that the next one still depends on. They were given out already. */
  #before: readonly TextPiece[] = [];
  #isHolding = false;
  #order = "";

  constructor(keeper: Keeper) {
    this.#keeper = keeper;
  }

  /** The end of what came could begin a key or an order, so it was not given out yet. */
  get isHolding(): boolean {
    return this.#isHolding || this.#order !== "";
  }

  /** What may be seen now. `isAll`: nobody waits for more, so nothing is held back. */
  async next(text: string, isAll: boolean): Promise<string> {
    let seen = "";
    const all = this.#order + text;
    this.#order = isAll ? "" : (OPEN_ORDER.exec(all)?.[0] ?? "");
    const parts = partsOf(all.slice(0, all.length - this.#order.length));
    for (const [at, part] of parts.entries()) {
      const isEnd = isAll && at === parts.length - 1;
      const bare = stripVTControlCharacters(part);
      seen +=
        (bare === part ? null : await this.#ask(bare, isEnd, true)) ??
        (await this.#ask(part, isEnd)) ??
        "";
    }
    return seen;
  }

  /**
   * Takes the piece as the next one of the text. `isBare`: it is the piece without its orders to a terminal. One of them in the middle of a key
   * hides the key from the kernel, and whoever shows the text without orders has it whole again. So the piece is taken like this when there is
   * a key in it then, or the beginning of one. Otherwise nothing has happened, and the answer is `null`.
   */
  async #ask(text: string, isEnd: boolean, isBare = false): Promise<string | null> {
    const pieces = [...this.#before, { text, is_awaited: isEnd }];
    const texts = isBare ? [pieces.map((piece) => piece.text).join("")] : [];
    const { pieces: shown, settled, changed } = await this.#keeper.withoutKeys({ texts, pieces });
    const last = shown.at(-1);
    if (last === undefined) throw new TypeError("the kernel has left out a piece of a text");
    if (isBare && changed.length === 0 && !last.is_holding) return null;
    this.#isHolding = last.is_holding;
    this.#before = pieces.slice(settled);
    return last.text;
  }
}

/** One whole text. */
export const withoutKeys = (keeper: Keeper, text: string): Promise<string> =>
  text === "" ? Promise.resolve(text) : new KeylessText(keeper).next(text, true);

/**
 * An answer as it stays in the conversation. A call was read before this, so it does what the model has written, and only its record has the
 * stars. The signature of a thought holds for the words that it had, and can repeat them: without them it goes, too.
 */
export async function answerWithoutKeys(
  keeper: Keeper,
  message: AssistantMessage,
): Promise<AssistantMessage> {
  const texts = new Set<string>();
  for (const part of message.content) {
    if (part.type === "text") texts.add(part.text);
    else if (part.type === "thinking") texts.add(part.thinking);
    else gather(part.arguments as JsonValue, texts);
  }
  const changed = await changedOf(keeper, [...texts]);
  if (changed.size === 0) return message;
  const clean = (text: string): string => changed.get(text) ?? text;
  const content = message.content.map((part): AssistantMessage["content"][number] => {
    if (part.type === "text") return { ...part, text: clean(part.text) };
    if (part.type === "toolCall")
      return {
        ...part,
        arguments: rebuilt(part.arguments as JsonValue, clean) as typeof part.arguments,
      };
    if (!changed.has(part.thinking)) return part;
    const { thinkingSignature: _of, ...thought } = part;
    return { ...thought, thinking: clean(part.thinking) };
  });
  return { ...message, content };
}

/** The texts that had a key, each with what may be seen of it, also one with an order to a terminal in the key. The short ones are asked for together. */
async function changedOf(
  keeper: Keeper,
  texts: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  const changed = new Map<string, string>();
  let some: { readonly of: string; readonly text: string }[] = [];
  let size = 0;
  const ask = async () => {
    if (some.length === 0) return;
    const asked = some;
    [some, size] = [[], 0];
    const found = await keeper.withoutKeys({ texts: asked.map(({ text }) => text), pieces: [] });
    for (const { at, text } of found.changed) changed.set(asked[at]?.of ?? "", text);
  };
  for (const text of texts) {
    if (text.length > MOST_AT_ONCE) {
      const seen = await withoutKeys(keeper, text);
      if (seen !== text) changed.set(text, seen);
      continue;
    }
    if (size + text.length > MOST_AT_ONCE) await ask();
    // The one without the orders comes behind, so what the kernel says of it counts.
    const bare = stripVTControlCharacters(text);
    some.push({ of: text, text }, ...(bare === text ? [] : [{ of: text, text: bare }]));
    size += text.length;
  }
  await ask();
  return changed;
}

function gather(value: JsonValue, texts: Set<string>): void {
  if (typeof value === "string") texts.add(value);
  else if (Array.isArray(value)) for (const item of value) gather(item, texts);
  else if (typeof value === "object" && value !== null)
    for (const [name, item] of Object.entries(value)) {
      texts.add(name);
      gather(item, texts);
    }
}

function rebuilt(value: JsonValue, clean: (text: string) => string): JsonValue {
  if (typeof value === "string") return clean(value);
  if (Array.isArray(value)) return value.map((item) => rebuilt(item, clean));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([name, item]) => [clean(name), rebuilt(item, clean)]),
  );
}

/** At least one part. No letter is cut in two halves. */
function partsOf(text: string): string[] {
  const parts: string[] = [];
  for (let from = 0; ; ) {
    let part = text.slice(from, from + MOST_AT_ONCE);
    if (from + part.length < text.length && FIRST_HALF.test(part)) part = part.slice(0, -1);
    parts.push(part);
    from += part.length;
    if (from >= text.length) return parts;
  }
}
