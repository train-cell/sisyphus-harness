/**
 * What a person writes to reach a server (plan M1.5): `@server:address` names a resource, and `/server:name words` starts a prompt or a
 * skill that the server offers. Only names of servers that are configured count. Every other word is left exactly as it came.
 */
import type { ListedPrompt } from "./reading.ts";

/** `@name:address`, at the start of a word. The address runs up to a space, and the name is as long as one in the settings may be. */
const MENTION = /(?<![\p{L}\p{N}_@.-])@([A-Za-z0-9][A-Za-z0-9_-]{0,31}):(\S+)/gu;
/** Punctuation that comes after an address in a sentence, and is not part of it. */
const AFTER = /[.,;:!?)\]}>"']+$/;

/** The resources that a message names with `@server:address`, in their order and each once. Only servers that are there count. */
export interface ResourceName {
  readonly server: string;
  readonly address: string;
}

/** `/server:name words`. What the words mean depends on what the server has under this name. */
export interface Start {
  readonly server: string;
  readonly name: string;
  readonly words: string;
}

/** What a message names of the servers that are there: its resources, and what it starts when it begins with that. */
export interface Names {
  readonly resources: readonly ResourceName[];
  readonly start: Start | null;
}

export function namesIn(text: string, names: readonly string[]): Names {
  const known = new Set(names);
  const named = new Map<string, ResourceName>();
  for (const [, server = "", raw = ""] of text.matchAll(MENTION)) {
    const address = raw.replace(AFTER, "");
    if (!known.has(server) || address === "") continue;
    named.set(`${server}:${address}`, { server, address });
  }
  return { resources: [...named.values()], start: startIn(text, known) };
}

/** What a person can type after `/server:`. */
export const START_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,60}$/;
const START =
  /^\/([A-Za-z0-9][A-Za-z0-9_-]{0,31}):([A-Za-z0-9][A-Za-z0-9_.-]{0,60})(?:\s+([\s\S]*))?$/;

function startIn(text: string, known: ReadonlySet<string>): Start | null {
  const [, server = "", name = "", words = ""] = START.exec(text.trim()) ?? [];
  return known.has(server) ? { server, name, words } : null;
}

export type Arguments = { readonly [argument: string]: string };
type Fitted =
  | { readonly fits: true; readonly args: Arguments }
  | { readonly fits: false; readonly why: string };

/** Quotes count only around a whole value, so `code=print("a")` is what it looks like. */
const WORD = /([^\s=]+)=(?:"([^"]*)"|'([^']*)'|(\S*))(?=\s|$)/y;

/**
 * The words behind a prompt as its arguments: `key=value`, with quotes where a value has spaces. A prompt that takes one argument gets the
 * words as they are when they are not of that form. Words that fit nowhere are refused, because nobody would hear of them.
 */
export function argumentsOf({ arguments: takes = [] }: ListedPrompt, words: string): Fitted {
  const named = pairsIn(words);
  const names = takes.map(({ name }) => name);
  const [only] = names;
  if (named !== null && Object.keys(named).every((key) => names.includes(key)))
    return { fits: true, args: named };
  if (only === undefined) return { fits: false, why: "it takes no words" };
  if (named === null && names.length === 1)
    return { fits: true, args: { [only]: withoutName(words.trim(), only) } };
  return { fits: false, why: `it takes ${names.map((name) => `${name}=…`).join(" ")}` };
}

const withoutName = (words: string, name: string): string =>
  words.startsWith(`${name}=`) ? words.slice(name.length + 1) : words;

/** Null when a word is no `key=value`. */
function pairsIn(words: string): Record<string, string> | null {
  const found: Record<string, string> = Object.create(null);
  const text = words.trim();
  for (let at = 0; at < text.length; ) {
    WORD.lastIndex = at;
    const [whole = "", key = "", double, single, bare] = WORD.exec(text) ?? [];
    if (whole === "") return null;
    found[key] = double ?? single ?? bare ?? "";
    at += whole.length;
    while (/\s/.test(text[at] ?? "")) at += 1;
  }
  return { ...found };
}
