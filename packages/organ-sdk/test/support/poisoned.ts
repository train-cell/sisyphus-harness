/** The plugins of `test/hub/poisoned/plugins.json` on the disk of a test, in one place with an index, as somebody would hand them over. */
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { goodSkill } from "./fixtures.ts";
import { writeFile } from "./folder.ts";
import { type Entry, entryOf, LICENSE_TEXT, writeIndex } from "./place.ts";

export interface Poisoned {
  readonly id: string;
  readonly why: string;
  readonly files?: Readonly<Record<string, string | null>>;
  readonly organ?: Readonly<Record<string, unknown>>;
  readonly disk?: {
    readonly link?: readonly [string, string];
    readonly pipe?: string;
    readonly bytes?: readonly [string, string];
    readonly many?: number;
  };
  /** Files that are changed when the index is written already. */
  readonly after?: Readonly<Record<string, string>>;
  readonly index?: Entry;
  readonly withdrawn?: Entry;
  readonly ends: readonly [step: string, code: string, place?: string];
}

export const POISONED: readonly Poisoned[] = (
  JSON.parse(readFileSync(new URL("../hub/poisoned/plugins.json", import.meta.url), "utf8")) as {
    readonly plugins: readonly Poisoned[];
  }
).plugins;

const numbers = (text: string): string =>
  [...text].map((sign) => `&#${sign.codePointAt(0)};`).join("");
const percent = (text: string): string =>
  [...Buffer.from(text)].map((byte) => `%${byte.toString(16).padStart(2, "0")}`).join("");
const NOISE = Buffer.from(Array.from({ length: 300 }, (_, at) => (at * 89 + 7) % 256));

/** What the file with the plugins only names. */
export const writtenOut = (text: string): string =>
  text
    .replace(/\{\{U\+([0-9A-F]+)\}\}/g, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/\{\{BASE64:([^}]+)\}\}/g, (_, words: string) => Buffer.from(words).toString("base64"))
    .replace(/\{\{HTML:([^}]+)\}\}/g, (_, words: string) => numbers(words))
    .replace(/\{\{PERCENT:([^}]+)\}\}/g, (_, words: string) => percent(words))
    .replace("{{NOISE}}", NOISE.toString("base64"))
    .replace(
      "{{NOISE ROWS}}",
      (NOISE.toString("base64").match(/.{1,40}/g) ?? []).map((row) => `  '${row}',`).join("\n"),
    )
    .replace("{{SECRET}}", "k".repeat(24))
    .replace("{{MAIL}}", ["somebody", "acme.test"].join("@"));

/** Writes one of them into its folder of the place, and gives what the index says of it. */
function writeOne(place: string, one: Poisoned): Entry {
  const folder = join(place, one.id);
  const files = Object.entries({ LICENSE: LICENSE_TEXT, ...one.files }).map(
    ([path, text]) => [writtenOut(path), text === null ? null : writtenOut(text)] as const,
  );
  const there = files.filter((file): file is readonly [string, string] => file[1] !== null);
  goodSkill(folder, { organ_id: one.id, ...one.organ }, Object.fromEntries(there));
  for (const [path, text] of files) if (text === null) rmSync(join(folder, path));
  const organ = join(folder, "organ.json");
  // In the text of JSON a sign can stand as its number: `\\u202E` in the letters of the file.
  const said = readFileSync(organ, "utf8").replace(/\{\{\\\\(u[0-9A-F]{4})\}\}/g, "\\$1");
  writeFile(folder, "organ.json", said);

  const { link, pipe, bytes, many = 0 } = one.disk ?? {};
  if (link !== undefined) symlinkSync(link[1], join(folder, link[0]));
  if (pipe !== undefined) execFileSync("mkfifo", [join(folder, pipe)]);
  if (bytes !== undefined) writeFile(folder, bytes[0], Buffer.from(bytes[1], "hex"));
  for (let at = 0; at < many; at++) writeFile(folder, `many/${at}.md`, `${at}\n`);

  const isRead = !["read", "scan", "manifest"].includes(one.ends[0]);
  const entry = isRead ? entryOf(place, one.id) : unread(one.id);
  for (const [path, text] of Object.entries(one.after ?? {})) writeFile(folder, path, text);
  return { ...entry, ...one.index };
}

/** What an index can say of a plugin that nobody reads. */
const unread = (id: string): Entry => ({
  ...{ folder: id, id, version: "0.1.0", owner: "owner", kind: "skill_hook", rights: [] },
  ...{ license: "MIT", pin: "0".repeat(64), evidence: null },
});

/** All of them in one place. */
export function writePoisoned(place: string, plugins: readonly Poisoned[] = POISONED): string {
  return writeIndex(
    place,
    plugins.map((one) => writeOne(place, one)),
    plugins.flatMap(({ id, withdrawn }) => (withdrawn === undefined ? [] : [{ id, ...withdrawn }])),
  );
}
