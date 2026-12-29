/**
 * A text can tell the person to type a command, and nobody notices when that command is not there: the desktop app said `runs`, which never was
 * one. So each command that a text of ours names is looked up in the real list. The texts are those of the desktop app, of the page, of its
 * server and of the command line itself, and the lists of commands that a page of the Studio shows in its palette.
 */
import { globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { COMMANDS } from "../src/commands.ts";
import { find } from "../src/find.ts";

const ROOT = resolve(import.meta.dirname, "../../..");
const NAMES = new Set(COMMANDS.map(({ name }) => name));

/** The files of each surface, and how a text there writes the name of the program. */
const TEXTS = {
  "the desktop app": ["apps/desktop/*/src/**/*.rs", String.raw`\{(?:COMMAND|command)\}`],
  "the page": ["apps/web/src/**/*.{ts,tsx}", String.raw`\$?\{(?:BRAND\.)?command\}`],
  "the server of the page": [
    "packages/bff/src/**/*.ts",
    String.raw`\$\{(?:BRAND|server\.ports)\.command\}`,
  ],
  "the command line": ["packages/cli/src/**/*.ts", String.raw`\$\{BRAND\.command\}`],
  "the messages in a chat": ["packages/gateways/src/**/*.ts", String.raw`\$\{BRAND\.command\}`],
} as const;
/** What a sentence says about a command that it has named: `evolve shows it`. Any other word after one that has parts has to be a part. */
const SENTENCE = new Set(["runs", "says", "shows", "too"]);

const placeOf = (path: string, content: string, at: number) =>
  `${path}:${content.slice(0, at).split("\n").length}`;

/** Each command that the texts of a surface name, as `place: words`. */
function named(surface: keyof typeof TEXTS): { readonly at: string; readonly words: string[] }[] {
  const [files, program] = TEXTS[surface];
  const said = new RegExp(`${program} ([a-z][a-z-]*(?: [a-z][a-z-]*)*)`, "gu");
  return globSync(files, { cwd: ROOT }).flatMap((path) => {
    const content = readFileSync(resolve(ROOT, path), "utf8");
    return [...content.matchAll(said)].map((one) => ({
      at: placeOf(path, content, one.index),
      words: (one[1] ?? "").split(" "),
    }));
  });
}

/** Whether the command line would find it. `gateway status` is none, though `gateway` is one and takes words of its own. */
async function isThere([first = "", second]: readonly string[]): Promise<boolean> {
  if (second !== undefined && NAMES.has(`${first} ${second}`)) return true;
  if ((await find([first])) === null) return false;
  const hasParts = [...NAMES].some((name) => name.startsWith(`${first} `));
  return second === undefined || !hasParts || SENTENCE.has(second);
}

it.each([
  ["the desktop app", 6],
  ["the page", 20],
  ["the server of the page", 4],
  ["the command line", 250],
  ["the messages in a chat", 5],
] as const)("%s names only commands that are there", async (surface, least) => {
  // The name with "in a terminal" behind it is the program, and no command.
  const all = named(surface).filter(({ words: [first] }) => first !== "in");
  // The search does find them: with another way to write the name it would find none, and say that all is well.
  expect(all.length).toBeGreaterThanOrEqual(least);
  const wrong: string[] = [];
  for (const { at, words } of all)
    if (!(await isThere(words))) wrong.push(`${at} ${words.slice(0, 3).join(" ")}`);
  expect(wrong).toEqual([]);
});

it("a page of the Studio lists only commands that are there", () => {
  const lists = globSync("apps/web/src/studio/*/pages.ts", { cwd: ROOT }).flatMap((path) => {
    const content = readFileSync(resolve(ROOT, path), "utf8");
    return [...content.matchAll(/commands: \[([^\]]*)\]/gu)].flatMap((one) =>
      [...(one[1] ?? "").matchAll(/"([^"]+)"/gu)].map(([, name = ""]) => ({
        at: placeOf(path, content, one.index),
        name,
      })),
    );
  });
  expect(lists.length).toBeGreaterThan(10);
  expect(lists.filter(({ name }) => !NAMES.has(name))).toEqual([]);
});
