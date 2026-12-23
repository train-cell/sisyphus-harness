/**
 * A hook as it lies on the disk: a folder with `hook.json` and, for a script, one file. It is read once and whole. What runs
 * later is the text that was read here and never the file again, so nobody can change it between the look and the start.
 */
import { createHash } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import { basename, isAbsolute, join, normalize, resolve } from "node:path";
import { canonicalSha256, decode, parseStrict } from "@harness/protocol";
import { codeOf, HookError, isMissing, messageOf } from "./errors.ts";
import { canRefuse, defaultTimeoutMs, type HookManifest, isAboutTools } from "./events.ts";
import { readText } from "./files.ts";
import { patternProblem } from "./pattern.ts";

export const MANIFEST_FILE = "hook.json";
const MAX_MANIFEST_BYTES = 64 * 1024;
/** The kernel reads 64 KiB of one command, and the input of the hook needs its part of that. */
export const MAX_SCRIPT_BYTES = 24 * 1024;
const SCRIPT = /\.m?js$/;
/** Programs of the system. The sandbox can start them, and no run can change them. */
export const SYSTEM_FOLDERS = ["/usr/", "/bin/", "/sbin/", "/opt/homebrew/", "/opt/local/"];

export interface HookSource {
  readonly manifest: HookManifest;
  /** The text of the script, or null for a program of the system. */
  readonly script: string | null;
  /** Of the manifest and the script. An approval is for exactly this. */
  readonly sha256: string;
}

export async function readHook(folder: string): Promise<HookSource> {
  const manifest = await readManifest(folder);
  const script = await scriptOf(folder, manifest);
  const files = script === null ? {} : { [manifest.command[1] ?? ""]: digestOf(script) };
  return { manifest, script, sha256: canonicalSha256({ manifest, files }) };
}

const digestOf = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

async function readManifest(folder: string): Promise<HookManifest> {
  let manifest: HookManifest;
  try {
    const text = await readText(
      join(folder, MANIFEST_FILE),
      MAX_MANIFEST_BYTES,
      "ERR_HOOK_MANIFEST",
    );
    manifest = decode("HookManifest", withTimeLimit(parseStrict(text, MAX_MANIFEST_BYTES)));
  } catch (error) {
    if (error instanceof HookError) throw error;
    if (isMissing(error)) throw broken(`there is no ${MANIFEST_FILE}`);
    throw broken(`${codeOf(error)}: ${messageOf(error)}`);
  }
  const { hook_id, event, security, tool_pattern } = manifest;
  if (hook_id !== basename(folder)) {
    throw broken(`the folder ${basename(folder)} has a hook with the ID ${hook_id}`);
  }
  if (security && !canRefuse(event)) {
    throw broken(`a security hook can refuse nothing at ${event}, because it comes afterwards`);
  }
  if (tool_pattern !== undefined) {
    if (!isAboutTools(event))
      throw broken(`${event} is about no tool, so tool_pattern says nothing`);
    const problem = patternProblem(tool_pattern);
    if (problem !== null) throw broken(`tool_pattern: ${problem}`);
  }
  return manifest;
}

/** The contract wants a limit, and the plan has one for a manifest that names none. */
function withTimeLimit(value: unknown): unknown {
  if (typeof value !== "object" || value === null || "timeout_ms" in value) return value;
  const { event, security } = value as HookManifest;
  return { ...value, timeout_ms: defaultTimeoutMs({ event, security }) };
}

/** `["node", "guard.mjs", …]` is a script of the hook. Everything else is a program of the system with its arguments. */
async function scriptOf(folder: string, { command }: HookManifest): Promise<string | null> {
  const [program = "", first] = command;
  if (program === "node") {
    if (first === undefined || !SCRIPT.test(first)) {
      throw broken("node needs a file of the hook that ends with .mjs or .js");
    }
    return readScript(folder, first);
  }
  const known = program.includes("/")
    ? normalize(program) === program && SYSTEM_FOLDERS.some((place) => program.startsWith(place))
    : true;
  if (!known) throw broken(`${program} is no program of the system, so a run could change it`);
  const named = await fileIn(command, folder);
  if (named === null) return null;
  if (!isAbsolute(partsOf(named).at(-1) ?? "")) {
    const why = "the sandbox cannot read the folder of a hook, so only node scripts can be files";
    throw broken(`${named}: ${why}`);
  }
  throw broken(
    `${named} is a file outside the system, and nobody would see that a run could change it`,
  );
}

/**
 * The first word after the program that names a file which does not belong to the system. No approval has its digest, so what
 * the program does with it could change. `root` is the folder in which the program runs.
 */
export async function fileIn(command: readonly string[], root: string): Promise<string | null> {
  for (const word of command.slice(1)) {
    for (const part of partsOf(word)) {
      const path = resolve(root, part);
      const isOfSystem = SYSTEM_FOLDERS.some((place) => path.startsWith(place));
      if (part !== "" && !isOfSystem && (await isFile(path))) return word;
    }
  }
  return null;
}

/** Where a file can stand in a word: `x`, `--file=x`, `-fx`, `@x`. */
function partsOf(word: string): string[] {
  const parts = [word];
  if (word.includes("=")) parts.push(word.slice(word.indexOf("=") + 1));
  if (/^-[A-Za-z]./.test(word)) parts.push(word.slice(2));
  if (word.startsWith("@")) parts.push(word.slice(1));
  return parts;
}

async function isFile(path: string): Promise<boolean> {
  try {
    const found = await lstat(path);
    return found.isFile() || found.isSymbolicLink();
  } catch {
    // intentionally ignored: a word that is no name of a file here is an argument like any other
    return false;
  }
}

async function readScript(folder: string, name: string): Promise<string> {
  const path = join(folder, name);
  try {
    // The same place through every link and every `..`, or it is no file of this hook.
    const [real, wanted] = [await realpath(path), join(await realpath(folder), name)];
    if (real.normalize("NFC") !== wanted.normalize("NFC")) {
      throw new HookError("ERR_HOOK_FILE", `${name} lies outside the folder of the hook`);
    }
    const text = await readText(path, MAX_SCRIPT_BYTES, "ERR_HOOK_FILE");
    if (text.includes("\0")) throw new HookError("ERR_HOOK_FILE", `${name} has a zero byte`);
    if (text.trim() === "") throw new HookError("ERR_HOOK_FILE", `${name} is empty`);
    return text;
  } catch (error) {
    if (error instanceof HookError) throw error;
    throw new HookError(
      "ERR_HOOK_FILE",
      isMissing(error) ? `the file ${name} is missing` : `the file ${name} cannot be read`,
    );
  }
}

const broken = (text: string) => new HookError("ERR_HOOK_MANIFEST", text);
