/**
 * Keys that somebody has typed into a command (plan H12). A refusal goes into reports and to agents, so it repeats no word that can be a key, and it
 * says that the key is known now: the shell keeps the words of a command, and other programs can read them.
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { byForm } from "@harness/tools";
import { messageOf } from "./cause.ts";
import { KEY_IS_KNOWN, PluginRefused, UsageError } from "./errors.ts";
import { looksLikeKey } from "./models/settings.ts";

/** What the harness calls its own things. The rest of such a name is as long as a key, and the person has to see which one is meant. */
const OURS = /^(?:run|session|job|batch|files|rec|project|learning|gw)-/;

const canBeKey = (word: string): boolean => looksLikeKey(word) || byForm(word) !== word;

/** A name of a file or a folder. Of one that is not there its beginning is: a key can begin with a stroke, too. */
function isPlace(word: string, cwd: string): boolean {
  if (/^\.{0,2}\/|^~\//.test(word)) {
    const [first = ""] = /^\/[^/]+/.exec(word) ?? [];
    return first === "" || existsSync(first);
  }
  return existsSync(resolve(cwd, word));
}

/** The words that can be keys, the longest first. An option and its value are two of them, and a text has many. */
function keysIn(
  typed: readonly string[],
  cwd: string,
  printed: readonly string[],
): readonly string[] {
  return typed
    .flatMap((word) => {
      const [, name = "", value = ""] = /^-+([^=]*)=?(.*)$/s.exec(word) ?? [];
      return name === "" ? [word] : [name, value];
    })
    .filter((word) => !printed.includes(word) && !isPlace(word, cwd))
    .flatMap((word) => word.split(/[\s"'`«»“”(),;]+/u))
    .filter((word) => canBeKey(word) && !OURS.test(word) && !isPlace(word, cwd))
    .sort((a, b) => b.length - a.length);
}

const STANDS_FOR_IT = "something that looks like a key";

/** How a failure is told when these words were typed. `hide` is for what a program gets beside the message. `printed` came from the harness. */
export function withoutTypedKeys(
  typed: readonly string[],
  cwd: string,
  printed: readonly string[] = [],
): { readonly hide: (text: string) => string; readonly told: (error: unknown) => string } {
  const keys = keysIn(typed, cwd, printed);
  const hide = (text: string) =>
    keys.reduce(
      (left, key) => left.replaceAll(`"${key}"`, STANDS_FOR_IT).replaceAll(key, STANDS_FOR_IT),
      text,
    );
  const told = (error: unknown) => {
    const message = messageOf(error);
    const clean = hide(message);
    // A request that is wrong can be so because the key stands in a wrong place, also when the message does not have it.
    const isWrong = error instanceof UsageError || error instanceof PluginRefused;
    const isAboutKey = clean !== message || (keys.length > 0 && isWrong);
    return isAboutKey && !clean.includes(KEY_IS_KNOWN) ? `${clean}. ${KEY_IS_KNOWN}` : clean;
  };
  return { hide, told };
}
