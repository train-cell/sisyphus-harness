/**
 * Whether the tests are still the ones that were there (plan §7.6: "A changed or deleted test counts as a failed check"). Whoever works on a
 * goal could also reach it by changing what measures it. So each test, and each setting that says which tests run, is compared with what it
 * was when the run began. New tests in new files are welcome.
 *
 * The files are read and compared here. What git says about them is not enough: a command can tell git to look away.
 */
import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { gitIn } from "@harness/context";

/** The parts of a file that count, by name, with a digest of each. */
export type Parts = Readonly<Record<string, string>>;

/** How the tests stood when the run began: every file that is not as in the commit, or all of them when there is no commit. */
export interface TestsBefore {
  readonly base: string | null;
  /** Null: the file was not there. */
  readonly files: Readonly<Record<string, Parts | null>>;
}

/** Reading more than this takes longer than the tests themselves. */
const MOST_FILES = 20_000;
/** What goes into the record of the run. */
const MOST_KEPT = 2_000;
const MOST_BYTES = 8 << 20;

const IGNORED = /(?:^|\/)(?:node_modules|\.git|target|dist|build|vendor|__pycache__|\.venv)\//;
const TEST =
  /(?:^|\/)(?:tests?|__tests__|__snapshots__|specs?|e2e)\/|(?:^|\/)test_[^/]+\.py$|(?:^|\/)[^/]+(?:[._-](?:test|spec)\.[a-z]+|_test\.(?:py|go|exs?|dart)|_spec\.rb|Tests?\.(?:java|kt|swift|cs))$/;
/** They say which tests run, and how. A new one counts as well. */
const SETTINGS =
  /(?:^|\/)(?:(?:vitest|vite|jest|playwright|cypress)\.config\.[a-z]+|vitest\.workspace\.[a-z]+|karma\.conf\.[a-z]+|\.mocharc(?:\.[a-z]+)?|pytest\.ini|tox\.ini|noxfile\.py|conftest\.py|\.rspec|phpunit\.xml(?:\.dist)?|\.config\/nextest\.toml)$/;
const RUST = /\.rs$/;
const SHARED =
  /(?:^|\/)(?:package\.json|pyproject\.toml|setup\.cfg|Cargo\.toml|(?:GNU)?[Mm]akefile)$/;

const counts = (path: string): boolean =>
  !IGNORED.test(`${path}`) &&
  (TEST.test(path) || SETTINGS.test(path) || SHARED.test(path) || RUST.test(path));

const digest = (text: string): string =>
  createHash("sha256").update(text.replaceAll("\r\n", "\n")).digest("hex").slice(0, 24);

/** Stands for a part that is not there. */
const NOTHING = "none";

/** The parts of a file that say what is tested. None when it says nothing about tests. */
export function partsIn(path: string, text: string): Parts {
  const name = path.slice(path.lastIndexOf("/") + 1);
  // The settings of Vite have a part for the tests only when the project uses it for them.
  if (name.startsWith("vite.config.") && !/\btest\b/.test(text)) return { file: NOTHING };
  if (TEST.test(path) || SETTINGS.test(path)) return { file: digest(text) };
  if (name === "package.json") return packageParts(text);
  if (name.endsWith(".toml") || name === "setup.cfg") return sectionParts(name, text);
  if (/makefile$/i.test(name)) return makeParts(text);
  return rustParts(text);
}

const RUNNERS = ["jest", "vitest", "mocha", "ava", "nyc", "c8"];
/** They run by themselves around the tests. So they count also when they were not there. */
const AROUND = ["pretest", "posttest"];

function packageParts(text: string): Parts {
  let file: { readonly [name: string]: unknown };
  try {
    file = (JSON.parse(text) ?? {}) as typeof file;
  } catch {
    // intentionally ignored: a file that nobody can read says how the tests run only as a whole
    return { file: digest(text) };
  }
  const { scripts } = file;
  const all = Object.entries((scripts ?? {}) as Record<string, unknown>);
  const known = new Set(all.map(([name]) => name));
  return Object.fromEntries([
    ...all.map(([name, script]) => [`script ${name}`, digest(JSON.stringify(script))]),
    ...AROUND.filter((name) => !known.has(name)).map((name) => [`script ${name}`, NOTHING]),
    ...RUNNERS.map((name) => [name, name in file ? digest(JSON.stringify(file[name])) : NOTHING]),
  ]);
}

const OF_PYTEST = "tool.pytest.ini_options";
const ABOUT_TESTS = /^tool[.:](?:pytest|coverage|tox|nox)\b/;
const SWITCH = /^(?:autotests|test|harness|doctest)\s*=/;

/** The sections about tests, one by one, and in `Cargo.toml` what switches tests on and off. */
function sectionParts(name: string, text: string): Parts {
  const parts: Record<string, string> = name === "pyproject.toml" ? { [OF_PYTEST]: NOTHING } : {};
  const switches: string[] = [];
  for (const section of text.split(/^(?=\s*\[)/m)) {
    const [head = "", ...lines] = section.trim().split("\n");
    const title = /^\[+\s*([^\]]+?)\s*\]+/.exec(head)?.[1] ?? "";
    if (name !== "Cargo.toml") {
      if (ABOUT_TESTS.test(title)) parts[title] = digest(section.trim());
    } else if (title === "test") {
      const own = lines.find((line) => /^\s*name\s*=/.test(line)) ?? "";
      parts[`test ${own.replace(/^\s*name\s*=\s*/, "").trim()}`] = digest(section.trim());
    } else {
      const found = lines.map((line) => line.trim()).filter((line) => SWITCH.test(line));
      switches.push(...found.map((line) => `${title}: ${line}`));
    }
  }
  if (name === "Cargo.toml") parts["what is tested"] = digest(switches.join("\n"));
  return parts;
}

/** Every rule whose name speaks of tests, with its lines. */
function makeParts(text: string): Parts {
  const parts: Record<string, string> = {};
  const lines = text.split("\n");
  for (const [at, line] of lines.entries()) {
    const target = /^([^\s:#=]*(?:test|check)[^\s:#=]*)\s*::?(?!=)/i.exec(line)?.[1];
    if (target === undefined) continue;
    let end = at + 1;
    while (end < lines.length && /^(?:\t|\s*$)/.test(lines[end] ?? "")) end += 1;
    parts[`rule ${target}`] = digest(lines.slice(at, end).join("\n").trimEnd());
  }
  return parts;
}

const TEST_ATTRIBUTE = /^\s*#\[(?:[\w:]+::)?(?:test|rstest|test_case|proptest|bench)\b/;

/** Tests of Rust stand beside the code. Each function with its attributes is a part, and so is what switches a module of tests on. */
function rustParts(text: string): Parts {
  if (!text.includes("#[")) return {};
  const parts: Record<string, string> = {};
  const lines = text.split("\n");
  const attributesFrom = (at: number): number => {
    let first = at;
    while (first > 0 && /^\s*(?:#\[|\/\/)/.test(lines[first - 1] ?? "")) first -= 1;
    return first;
  };
  for (const [at, line] of lines.entries()) {
    const module = /^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+(\w*tests?\w*)\b/.exec(line)?.[1];
    if (module !== undefined)
      parts[`module ${module}`] = digest(lines.slice(attributesFrom(at), at + 1).join("\n"));
    const name = /^\s*(?:pub\s+)?(?:async\s+)?fn\s+(\w+)/.exec(line)?.[1];
    if (name === undefined) continue;
    const first = attributesFrom(at);
    if (!lines.slice(first, at).some((one) => TEST_ATTRIBUTE.test(one))) continue;
    const indent = /^\s*/.exec(line)?.[0] ?? "";
    let end = at;
    while (end < lines.length && lines[end]?.trimEnd() !== `${indent}}`) end += 1;
    parts[`test ${name}`] = digest(lines.slice(first, end + 1).join("\n"));
  }
  return parts;
}

/** What is not as it was, for a person and for the model. New parts beside the old ones are no change. */
function changedParts(before: Parts, now: Parts | null): readonly string[] {
  if (now === null) return ["it is gone"];
  const changed = Object.keys(before).filter((name) => before[name] !== now[name]);
  return changed.map((name) => (name === "file" ? "it was changed" : `${name} was changed`));
}

/** Looks at the tests of a project before the run changes anything. */
export async function testsBefore(root: string, base: string | null): Promise<TestsBefore> {
  const files: Record<string, Parts | null> = {};
  const known = base === null ? new Map<string, string>() : await committed(root, base);
  for (const [path, blob] of known) {
    const bytes = await bytesOf(root, path);
    if (bytes !== null && blobOf(bytes) === blob) continue;
    files[path] = bytes === null ? null : partsIn(path, bytes.toString("utf8"));
  }
  for (const path of await others(root, base)) {
    if (known.has(path)) continue;
    const bytes = await bytesOf(root, path);
    if (bytes !== null) files[path] = partsIn(path, bytes.toString("utf8"));
  }
  if (Object.keys(files).length > MOST_KEPT)
    throw new RangeError(
      "too many tests are not committed, so nobody could say later which of them were changed. Commit them first",
    );
  return { base, files };
}

/**
 * The tests that are not as they were, each with what is different. `isFree` says which files the person has named, because then their change
 * is what was asked for.
 */
export async function testsChanged(
  root: string,
  { base, files }: TestsBefore,
  isFree: (path: string) => boolean,
): Promise<readonly string[]> {
  const known = base === null ? new Map<string, string>() : await committed(root, base);
  const found: string[] = [];
  const compare = (path: string, before: Parts, bytes: Buffer | null) => {
    const now = bytes === null ? null : partsIn(path, bytes.toString("utf8"));
    if (Object.keys(before).length === 0) return;
    for (const what of changedParts(before, now)) found.push(`${path}: ${what}`);
  };
  for (const [path, before] of Object.entries(files)) {
    if (before === null || isFree(path)) continue;
    compare(path, before, await bytesOf(root, path));
  }
  const git = gitIn(root);
  for (const [path, blob] of known) {
    if (Object.hasOwn(files, path) || isFree(path)) continue;
    const bytes = await bytesOf(root, path);
    if (bytes !== null && blobOf(bytes) === blob) continue;
    compare(path, partsIn(path, await git(["cat-file", "blob", blob])), bytes);
  }
  for (const path of await others(root, base)) {
    const isNew = !known.has(path) && !Object.hasOwn(files, path);
    const wasGone = Object.hasOwn(files, path) && files[path] === null;
    if (!(isNew || wasGone) || !SETTINGS.test(path) || isFree(path)) continue;
    const bytes = await bytesOf(root, path);
    if (bytes !== null && partsIn(path, bytes.toString("utf8")).file !== NOTHING)
      found.push(`${path}: it is new, and it says which tests run`);
  }
  return found.sort();
}

/** The files of the commit that count, with the names of their contents. */
async function committed(root: string, base: string): Promise<Map<string, string>> {
  const list = await gitIn(root)(["ls-tree", "-r", "-z", base]);
  const known = new Map<string, string>();
  for (const line of list.split("\0")) {
    const [, blob, path] = /^100\d{3} blob ([0-9a-f]+)\t([\s\S]+)$/.exec(line) ?? [];
    if (blob !== undefined && path !== undefined && counts(path)) known.set(path, blob);
  }
  return within(known);
}

/** The files that count and are not in the commit. */
async function others(root: string, base: string | null): Promise<readonly string[]> {
  const words = ["ls-files", "--others", "--cached", "--exclude-standard", "-z"];
  try {
    const list = await gitIn(root)(words);
    return [...new Set(list.split("\0"))].filter((path) => path !== "" && counts(path));
  } catch (error) {
    // A folder without git has no commit either, and then nothing could be compared.
    if (base !== null) throw error;
    throw new RangeError(
      "this project has no git, so nobody could say later whether the tests are still the same",
    );
  }
}

function within(known: Map<string, string>): Map<string, string> {
  if (known.size <= MOST_FILES) return known;
  throw new RangeError(`this project has ${known.size} files with tests, too many to compare them`);
}

/** Null when there is no file. A link is no file: it could lead to another one tomorrow. */
async function bytesOf(root: string, path: string): Promise<Buffer | null> {
  const place = join(root, path);
  try {
    const { size, isFile } = await lstat(place).then((stat) => ({
      size: stat.size,
      isFile: stat.isFile(),
    }));
    if (!isFile) return null;
    if (size > MOST_BYTES) throw new RangeError(`${path} is too large to be compared`);
    return await readFile(place);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw error;
  }
}

/** The name that git gives a content. */
const blobOf = (bytes: Buffer): string =>
  createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");

/**
 * The files that the person has named one by one as what may change. A folder is too wide for that, and a test that somebody only speaks of
 * ("make tests/a.test.ts pass") is the one that has to stay.
 */
export function namedIn(scope: readonly string[]): (path: string) => boolean {
  const named = new Set(scope.map((path) => path.normalize("NFC").replace(/^(?:\.\/)+/, "")));
  return (path) => named.has(path.normalize("NFC"));
}
