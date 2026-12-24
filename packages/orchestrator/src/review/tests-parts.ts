/** Which files say what is tested, and which parts of them. */
import { createHash } from "node:crypto";
import { ABOUT_TESTS, readRules, testRules, variablesOf } from "./make-rules.ts";

/** The parts of a file that count, by name, with a digest of each. */
export type Parts = Readonly<Record<string, string>>;

/** Nobody works there. */
const FOREIGN = /(?:^|\/)(?:node_modules|\.git|vendor|__pycache__|\.venv)\//;
/** Results, as long as nobody has committed them. */
const RESULTS = /(?:^|\/)(?:target|dist|build)\//;
const CODE = "(?:[cm]?[jt]sx?|py|rb|php|(?:ba|z)?sh|pl|lua|jl|c|cc|cpp|go|java|kt|swift|cs|exs?)";
const TEST = new RegExp(
  [
    "(?:^|/)(?:tests?|__tests__|__snapshots__|specs?|e2e|testdata)/",
    `(?:^|/)(?:tests?|test_[^/]+|test-[^/]+)\\.${CODE}$`,
    "(?:^|/)[^/]+(?:[._-](?:test|spec)\\.[a-z]+|_test\\.(?:py|go|exs?|dart)|_spec\\.rb)$",
    "(?:^|/)[^/]+(?:Tests?|Spec)\\.(?:java|kt|swift|cs|php|scala|groovy)$",
    "\\.(?:snap|feature|bats)$",
  ].join("|"),
);
/** They say which tests run, and how. A new one counts as well. */
const SETTINGS =
  /(?:^|\/)(?:(?:vitest|vite|jest|playwright|cypress|ava)\.config\.[a-z]+|vitest\.workspace\.[a-z]+|karma\.conf\.[a-z]+|\.mocharc(?:\.[a-z]+)?|bunfig\.toml|\.?pytest\.(?:ini|toml)|pytest\.py|tox\.ini|noxfile\.py|conftest\.py|\.rspec|phpunit\.xml(?:\.dist)?|\.config\/nextest\.toml)$/;
const RUST = /\.rs$/;
/** Files about many things, and some of their parts are about tests. */
const SHARED =
  /(?:^|\/)(?:package\.json|pyproject\.toml|setup\.cfg|Cargo\.toml|(?:GNU)?[Mm]akefile|[^/]+\.mk)$/;
const OF_PYTHON = /(?:^|\/)(?:pyproject\.toml|setup\.cfg)$/;

export const counts = (path: string, isCommitted: boolean): boolean =>
  !FOREIGN.test(path) &&
  (isCommitted || !RESULTS.test(path)) &&
  (TEST.test(path) || SETTINGS.test(path) || SHARED.test(path) || RUST.test(path));

/** Files that can decide about all tests from the moment they are there, also when git leaves them out. */
export const canDecide = (path: string): boolean =>
  !FOREIGN.test(path) &&
  !RESULTS.test(path) &&
  (SETTINGS.test(path) || OF_PYTHON.test(path) || path.endsWith("_test.go"));

/** True for a new file that says which tests run. New tests beside the old ones are welcome. */
export function decides(path: string, text: string): boolean {
  if (path.endsWith("_test.go")) return /^func\s+TestMain\s*\(/m.test(text);
  const parts = partsIn(path, text);
  if (OF_PYTHON.test(path)) return OF_PYTEST.some((name) => (parts[name] ?? NOTHING) !== NOTHING);
  return SETTINGS.test(path) && parts.file !== NOTHING;
}

export const digest = (text: string): string =>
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
  if (/makefile$|\.mk$/i.test(name)) return makeParts(text);
  return rustParts(text);
}

const RUNNERS = ["jest", "vitest", "mocha", "ava", "nyc", "c8", "tap"];

type Scripts = Readonly<Record<string, unknown>>;

function scriptsIn(text: string): { readonly file: Scripts; readonly scripts: Scripts } | null {
  try {
    const file = (JSON.parse(text) ?? {}) as { readonly scripts?: Scripts };
    return { file: file as Scripts, scripts: file.scripts ?? {} };
  } catch {
    // intentionally ignored: a file that nobody can read says how the tests run only as a whole
    return null;
  }
}

/** The scripts about tests, and the ones that they call. */
function testScripts(scripts: Scripts): ReadonlyMap<string, string> {
  const found = new Map<string, string>();
  const add = (name: string) => {
    const script = scripts[name];
    if (typeof script !== "string" || found.has(name)) return;
    found.set(name, script);
    for (const other of Object.keys(scripts))
      if (wordsIn(script).includes(other)) for (const one of [other, ...beside(other)]) add(one);
  };
  for (const name of Object.keys(scripts)) if (/test|spec|check|e2e/i.test(name)) add(name);
  return found;
}

const beside = (name: string): readonly string[] => [`pre${name}`, `post${name}`];
const wordsIn = (line: string): readonly string[] =>
  line.split(/[\s"'`;&|()=<>]+/).filter((word) => word !== "");

function packageParts(text: string): Parts {
  const read = scriptsIn(text);
  if (read === null) return { file: digest(text) };
  const { file, scripts } = read;
  const known = new Set(Object.keys(scripts));
  // They run by themselves around the tests. So they count also when they were not there.
  const near = [...new Set(["test", ...testScripts(scripts).keys()])].flatMap(beside);
  return Object.fromEntries([
    ...near.filter((name) => !known.has(name)).map((name) => [`script ${name}`, NOTHING]),
    ...Object.entries(scripts).map(([name, script]) => [
      `script ${name}`,
      digest(JSON.stringify(script)),
    ]),
    ...RUNNERS.map((name) => [name, name in file ? digest(JSON.stringify(file[name])) : NOTHING]),
  ]);
}

const OF_PYTEST = ["tool.pytest.ini_options", "tool.pytest", "tool:pytest"];
const SECTION = /^tool[.:](?:pytest|coverage|tox|nox)\b/;
const SWITCH = /^(?:autotests|test|harness|doctest)\s*=/;

/** The sections about tests, one by one, and in `Cargo.toml` what switches tests on and off. */
function sectionParts(name: string, text: string): Parts {
  const isCargo = name === "Cargo.toml";
  const parts: Record<string, string> = {};
  if (!isCargo) for (const title of OF_PYTEST) parts[title] = NOTHING;
  const switches: string[] = [];
  for (const section of text.split(/^(?=\s*\[)/m)) {
    const [head = "", ...lines] = section.trim().split("\n");
    const title = /^\[+\s*([^\]]+?)\s*\]+/.exec(head)?.[1] ?? "";
    if (!isCargo) {
      if (SECTION.test(title)) parts[title] = digest(section.trim());
    } else if (title === "test") {
      const own = lines.find((line) => /^\s*name\s*=/.test(line)) ?? "";
      parts[`test ${own.replace(/^\s*name\s*=\s*/, "").trim()}`] = digest(section.trim());
    } else {
      const found = lines.map((line) => line.trim()).filter((line) => SWITCH.test(line));
      switches.push(...found.map((line) => `${title}: ${line}`));
    }
  }
  if (isCargo) parts["what is tested"] = digest(switches.join("\n"));
  return parts;
}

/** Every rule about tests with its lines and its variables, and what decides about all rules. */
function makeParts(text: string): Parts {
  const all = readRules(text);
  const own = testRules(all);
  if (own.size === 0 && all.around.length === 0) return {};
  const lines = [...own.values()].flat();
  const each = (kind: string, from: ReadonlyMap<string, readonly string[]>) =>
    [...from].map(([name, said]) => [`${kind} ${name}`, digest(said.join("\n").trimEnd())]);
  return Object.fromEntries([
    ...each("rule", own),
    ...each("variable", variablesOf(all, lines)),
    ...[...own.keys()]
      .filter((name) => all.phony.has(name))
      .map((name) => [`phony ${name}`, "yes"]),
    ["how make runs", digest(all.around.join("\n"))],
    // The rule can be in a file that this one reads, and a rule here would then take its place.
    ...(own.has("test") ? [] : [["rule test", NOTHING]]),
  ]);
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
export function changedParts(before: Parts, now: Parts | null): readonly string[] {
  if (now === null) return ["it is gone"];
  const changed = Object.keys(before).filter((name) => before[name] !== now[name]);
  return changed.map((name) => (name === "file" ? "it was changed" : `${name} was changed`));
}

/** What these files say about how the tests are started, as lines in which a file can be named. */
export function linesAbout(files: Readonly<Record<string, string | null>>): readonly string[] {
  const { "package.json": node, ...others } = files;
  const scripts = node == null ? null : scriptsIn(node);
  const made = Object.values(others).flatMap((text) => {
    if (text === null) return [];
    const all = readRules(text);
    const lines = [...testRules(all).values()].flat();
    return [...lines, ...[...variablesOf(all, lines).values()].flat()];
  });
  return [...(scripts === null ? [] : testScripts(scripts.scripts).values()), ...made];
}

/**
 * The files of the project that these lines start or name. A script of a shell counts always. Anything else counts only when its name speaks
 * of tests: `node main.js --selftest` names the program itself, and that is what the work is about.
 */
export function namedFiles(lines: readonly string[], known: readonly string[]): readonly string[] {
  const words = new Set(lines.flatMap(wordsIn).map((word) => word.replace(/^(?:\.\/)+/, "")));
  const found = known.filter((path) => {
    const name = path.slice(path.lastIndexOf("/") + 1);
    if (!ABOUT_TESTS.test(name) && !/spec/i.test(name) && !/\.(?:ba|z)?sh$/.test(name))
      return false;
    // A command can go into a folder first and name the file from there.
    return [...words].some((word) => path === word || path.endsWith(`/${word}`));
  });
  return found;
}
