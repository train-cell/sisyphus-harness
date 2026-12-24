/**
 * What the model of a review has to read besides the command: the programs that the command names. The kernel says which files these are and
 * what is in them, by their digest, and it takes a yes only for exactly this content. What cannot be shown whole is for a person.
 */
import { createHash } from "node:crypto";
import { constants, type FileHandle, open } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { commandIn, type ReadFile } from "@harness/orchestrator";
import type { KernelClient } from "@harness/protocol";
import type { RunGrant } from "@harness/runtime";
import type { Question } from "@harness/tools";
import { visible } from "@harness/tools/text";

/** A small model reads this much with care. */
const MOST_BYTES = 32 << 10;
const MOST_IN_ALL = 64 << 10;
/** Nobody has to read them to know what a command does with them, unless something in the command runs what it is given. */
const DATA = /^\.(?:md|txt|csv|tsv|log|lock|json|pdf|png|jpe?g|gif|webp|ico|woff2?)$/i;
const RUNS_FILES =
  /(?:^|[\s;&|("'`/])(?:(?:ba|z|da|k|fi|tc|c)?sh|source|python[\d.]*|pypy\d*|node|deno|bunx?|ruby|perl|php|lua|awk|gawk|sed|make|gmake|ninja|osascript|tclsh|Rscript|java|swift|go|xargs|eval|exec)(?=$|[\s;&|)"'`])|(?:^|[;&|(])\s*\.\s/;
/** Scripts of a project have names, and what such a name starts stands in a file that the command does not name. */
const SCRIPT = /(?:^|[\s;&|(])(?:npm|pnpm|yarn|bun)\s+(?:(?:run|run-script)\s+)?([\w@][\w:./-]*)/g;
const MAKE = /(?:^|[\s;&|(])g?make(?=$|[\s;&|)])/;
const ELSEWHERE =
  /(?:^|[\s;&|(])(?:cd|pushd)\s|\s(?:--prefix|--dir|--cwd|--filter|--workspaces?|--directory|--recursive|-[CFrw])(?=$|[\s=])/;

type Asking = {
  readonly system: Pick<KernelClient, "call">;
  readonly run: RunGrant["run"];
};

const WHOLE = /^[0-9a-f]{64}$/;

/** The files, or in words why nobody can judge them at a glance. */
export async function namedFiles(
  { system, run }: Asking,
  { request }: Question,
): Promise<readonly ReadFile[] | string> {
  const command = commandIn(request);
  if (request === null || command === null) return "it is no command";
  const { run_id, contract } = run;
  const { root } = contract.project;
  const now = await system.call("trust.check_permission", { run_id, request, files: true });
  if (now.verdict !== "ask" || now.answered_by !== "review")
    return "the rules say something else about it by now";
  const files: ReadFile[] = [];
  let left = MOST_IN_ALL;
  for (const { name, content } of now.files ?? []) {
    if (name === "") return content;
    if (!WHOLE.test(content)) return `nobody can look at ${name}`;
    if (DATA.test(extname(name)) && !RUNS_FILES.test(command)) {
      files.push({ name, content, text: null });
      continue;
    }
    const text = await textIn(resolve(root, name), Math.min(left, MOST_BYTES), content);
    if (text === null) return `${name} cannot be shown whole, so nobody can say what it does`;
    left -= Buffer.byteLength(text);
    files.push({ name, content, text });
  }
  const scripts = await scriptsOf(command, resolve(root, request.folder ?? "."), left);
  return typeof scripts === "string" ? scripts : [...files, ...scripts];
}

/** What the command starts by a name. The kernel does not bind these files, and the command runs right after the answer. */
async function scriptsOf(
  command: string,
  folder: string,
  left: number,
): Promise<readonly ReadFile[] | string> {
  const names = [...command.matchAll(SCRIPT)].flatMap(([, name]) => name ?? []);
  const isMake = MAKE.test(command);
  if (names.length === 0 && !isMake) return [];
  if (ELSEWHERE.test(command))
    return "it starts a script of another folder, and nobody can show it here";
  const found: ReadFile[] = [];
  if (names.length > 0) {
    const text = await textIn(resolve(folder, "package.json"), 1 << 20, null);
    if (text !== null) {
      const own = scriptsIn(text, names);
      if (own === null || Buffer.byteLength(own) > left) return "its scripts cannot be shown";
      if (own !== "{}") found.push({ name: "package.json: scripts", content: null, text: own });
    }
  }
  if (!isMake) return found;
  for (const name of ["GNUmakefile", "makefile", "Makefile"]) {
    const text = await textIn(resolve(folder, name), MOST_BYTES, null, "none");
    if (text === "none") continue;
    if (text === null || Buffer.byteLength(text) > left) return `${name} cannot be shown whole`;
    return [...found, { name, content: null, text }];
  }
  return "it has no Makefile that can be shown";
}

/** The scripts that such a command starts, with what runs around each one. Null when the file cannot be read. */
function scriptsIn(text: string, names: readonly string[]): string | null {
  try {
    const { scripts } = (JSON.parse(text) ?? {}) as { scripts?: Record<string, unknown> };
    const wanted = new Set(names.flatMap((name) => [`pre${name}`, name, `post${name}`]));
    const own = Object.entries(scripts ?? {}).filter(([name]) => wanted.has(name));
    return JSON.stringify(Object.fromEntries(own));
  } catch {
    // intentionally ignored: null says that nobody can show it
    return null;
  }
}

/**
 * The text of a file, or null when it is too long, no text, not the content that the kernel has seen, or has signs that nobody sees.
 * `missing` is the answer for a file that is not there.
 */
async function textIn(
  place: string,
  most: number,
  digest: string | null,
  missing: string | null = null,
): Promise<string | null> {
  let file: FileHandle;
  try {
    // A pipe with a known name would wait for somebody who writes, and a link leads to another file than the kernel has seen.
    file = await open(place, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return missing;
    // intentionally ignored: null says that nobody can show it
    return null;
  }
  try {
    const { size } = await file.stat().then((stat) => (stat.isFile() ? stat : { size: -1 }));
    if (size < 0 || size > most) return null;
    const bytes = await file.readFile();
    if (digest !== null && createHash("sha256").update(bytes).digest("hex") !== digest) return null;
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes).replaceAll("\r\n", "\n");
    return visible(text) === text ? text : null;
  } catch {
    // intentionally ignored: what is no text cannot be shown
    return null;
  } finally {
    await file.close();
  }
}
