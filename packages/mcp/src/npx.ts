/**
 * A server starts in the project, and npx looks there first: a `.npmrc` can name another registry, another shell or a file for node, and `package.json`
 * and `node_modules` a program of the project with the name of this one. So the files of a project decide which program starts, outside of the sandbox.
 * `--prefix=/` ends that: npx then looks for all of it at the root of the disk, where only the administrator writes, and the program still starts in the
 * project. It is told and not added to words of the person: a server that only the project has, or its registry, would be gone with it.
 */
import { basename, isAbsolute, relative } from "node:path";
import type { ServerSettings } from "./settings.ts";

/** What goes right behind npx, so that it does not look into the project. */
export const NOT_THE_PROJECT = "--prefix=/";

type Npx = "npx" | "npm";

/** The word behind which `--prefix` belongs, when the files of the project decide which program these words start. Else null. */
export function npxWord(settings: ServerSettings, project: string): Npx | null {
  // One with a key starts in a folder of its own (D218).
  if (settings.kind !== "stdio" || settings.keys !== undefined) return null;
  const [command = "", ...rest] = behindEnv([settings.command, ...(settings.args ?? [])]);
  const word = basename(command);
  if (word !== "npx" && word !== "npm") return null;
  const first = optionsIn(rest);
  if (word === "npx") return isLedAway(first.options, project) ? null : word;
  if (!["exec", "x"].includes(rest[first.length] ?? "")) return null;
  const second = optionsIn(rest.slice(first.length + 1));
  return isLedAway([...first.options, ...second.options], project) ? null : word;
}

/** What the person reads about such a server: in the list, from the doctor and in the question before it starts. */
export const npxSentence = (word: Npx): string =>
  `${word === "npm" ? "npm exec" : word} looks into the project first, so files there can decide which program this is: ${NOT_THE_PROJECT} right behind ${word} ends that, unless the server needs a package or a registry of the project.`;

/** `env` with its options and variables only passes on what stands behind them. */
function behindEnv(words: readonly string[]): readonly string[] {
  if (basename(words[0] ?? "") !== "env") return words;
  for (let at = 1; at < words.length; at += 1) {
    const word = words[at] ?? "";
    const split = /^(?:-S|--split-string)(?:$|=?(.+)$)/.exec(word);
    if (split !== null) {
      const [text, rest] =
        split[1] === undefined ? [words[at + 1] ?? "", at + 2] : [split[1], at + 1];
      return behindEnv(["env", ...text.split(/\s+/), ...words.slice(rest)]);
    }
    if (/^(?:-u|-C|-P|--unset|--chdir)$/.test(word)) at += 1;
    else if (!word.startsWith("-") && !word.includes("=")) return words.slice(at);
  }
  return [];
}

/** The options of npm that have their value in the next word, as far as they are used in front of the name of a package. */
const WITH_VALUE =
  /^(?:-p|--package|-c|--call|-w|--workspace|--(?:prefix|registry|loglevel|cache|userconfig|globalconfig))$/;

/** The options at the beginning. Whatever stands behind the first other word is for the program and not for npm. */
function optionsIn(words: readonly string[]): { options: string[]; length: number } {
  const options: string[] = [];
  let at = 0;
  for (; at < words.length; at += 1) {
    const word = words[at] ?? "";
    if (word === "--" || !word.startsWith("-")) break;
    const hasValue = WITH_VALUE.test(word);
    if (hasValue) at += 1;
    options.push(hasValue ? `${word}=${words[at] ?? ""}` : word);
  }
  return { options, length: at };
}

/** npm takes the last `--prefix`. One inside of the project leads to its files again. */
function isLedAway(options: readonly string[], project: string): boolean {
  const place = options.findLast((one) => one.startsWith("--prefix="))?.slice("--prefix=".length);
  if (place === undefined || !isAbsolute(place)) return false;
  const way = relative(project, place);
  return way !== "" && (way === ".." || way.startsWith("../") || isAbsolute(way));
}
