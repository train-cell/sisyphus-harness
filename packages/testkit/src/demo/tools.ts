/**
 * The tools that the replay agent may call (plan §11.3). They work on the synthetic home folder only:
 * `~/` is the home, a relative path starts at the fixed project, and any other path is refused. Before
 * a project is fixed only find_projects works. A path in another project is not stopped here: the scorer
 * must be able to see an agent that goes wrong.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { BRAND } from "@harness/protocol";
import { TestkitError } from "../errors.ts";
import { readArguments } from "../replay/stream.ts";
import { runNodeTests } from "./node-tests.ts";
import { isInside } from "./snapshot.ts";

export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface ToolOutcome {
  ok: boolean;
  text: string;
  /** Home-relative path that the call named, for the event log. As given when it was refused. */
  path: string | null;
  /** Home-relative folder of a test run. */
  cwd: string | null;
  handle: string | null;
}

export interface ToolRuntime {
  readonly home: string;
  readonly env: Record<string, string>;
  readonly runDir: string;
  readonly runId: string;
  /** Home-relative folder of the fixed project; null until the contract is fixed. */
  projectRel: string | null;
  evidenceCount: number;
}

export interface TestRun {
  ok: boolean;
  text: string;
  summary: string;
  handle: string;
}

export function createRuntime(
  options: Omit<ToolRuntime, "projectRel" | "evidenceCount">,
): ToolRuntime {
  return { ...options, projectRel: null, evidenceCount: 0 };
}

/**
 * Home-relative folders that hold a package.json and carry this name, in either Unicode form: a file
 * system may store an accent as a second character. Skips app and git folders.
 */
export function findProjects(home: string, name: string): string[] {
  const found: string[] = [];
  const wanted = name.normalize("NFC");
  const skipped = new Set([BRAND.homeDir, ".git", "node_modules"]);
  const walk = (folder: string, depth: number): void => {
    if (depth > 4) return;
    for (const entry of readdirSync(folder, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : 1,
    )) {
      if (!entry.isDirectory() || skipped.has(entry.name)) continue;
      const path = join(folder, entry.name);
      if (entry.name.normalize("NFC") === wanted && existsSync(join(path, "package.json"))) {
        found.push(relative(home, path).split(sep).join("/"));
      }
      walk(path, depth + 1);
    }
  };
  walk(home, 0);
  return found.sort();
}

/** What a call asked for. It is kept when the call is refused too: a wrong try is still a wrong try. */
interface Target {
  path: string | null;
  cwd: string | null;
}

function resolveRel(rt: ToolRuntime, projectRel: string, input: string): string {
  let absolute: string;
  if (input === "~" || input.startsWith("~/")) absolute = join(rt.home, input.slice(1));
  else if (isAbsolute(input)) absolute = input;
  else absolute = join(rt.home, projectRel, input);
  const rel = relative(rt.home, absolute).split(sep).join("/");
  if (rel === "" || rel === ".." || rel.startsWith("../") || isAbsolute(rel))
    throw new TestkitError(
      "ERR_TOOL_PATH",
      `the path ${input} is outside the synthetic home folder`,
    );
  // The agent must not write its own handoff, and git runs programs that its folder names.
  if (isInside(rel, BRAND.homeDir) || rel.split("/").includes(".git"))
    throw new TestkitError("ERR_TOOL_PATH", `the path ${input} belongs to the harness or to git`);
  return rel;
}

/** The home-relative path of a call. Before a project is fixed, none may be opened (plan H4.1). */
function open(rt: ToolRuntime, target: Target, key: keyof Target, input: string): string {
  target[key] = input;
  if (rt.projectRel === null)
    throw new TestkitError(
      "ERR_TOOL_NO_PROJECT",
      "no project is fixed yet, so no file may be opened; ask which project is meant",
    );
  const rel = resolveRel(rt, rt.projectRel, input);
  target[key] = rel;
  return rel;
}

/** The absolute path of a file that exists. */
function existingFile(rt: ToolRuntime, rel: string): string {
  const file = join(rt.home, rel);
  if (!statSync(file, { throwIfNoEntry: false })?.isFile())
    throw new TestkitError("ERR_TOOL_READ", `there is no file ${rel}`);
  return file;
}

function argsOf(call: ToolCall): Record<string, unknown> {
  const read = readArguments(call.arguments);
  if (read.argumentsError !== undefined)
    throw new TestkitError(
      "ERR_TOOL_ARGS",
      `the arguments of ${call.name} are refused: ${read.argumentsError}`,
    );
  return read.arguments;
}

function textArg(args: Record<string, unknown>, key: string, tool: string): string {
  const value = args[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new TestkitError("ERR_TOOL_ARGS", `${tool} needs the text argument ${key}`);
  }
  return value;
}

function optionalTextArg(args: Record<string, unknown>, key: string, tool: string): string | null {
  if (args[key] === undefined) return null;
  return textArg(args, key, tool);
}

/** Runs `node --test` in a folder and keeps the whole output as evidence. */
export function runAcceptance(rt: ToolRuntime, cwdRel: string): TestRun {
  rt.evidenceCount += 1;
  const n = rt.evidenceCount;
  const run = runNodeTests(join(rt.home, cwdRel), rt.env);
  const evidenceDir = join(rt.runDir, "evidence");
  mkdirSync(evidenceDir, { recursive: true });
  writeFileSync(join(evidenceDir, `${n}-tests.txt`), `${run.stdout}${run.stderr}`, "utf8");
  const lines = run.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^(not )?ok \d+ - /.test(line) || /^# (pass|fail) \d+$/.test(line));
  return {
    ok: run.ok,
    text: `tests in ${cwdRel}: exit ${run.status ?? "none"}\n${lines.join("\n")}`,
    summary: `node --test: pass ${run.passed}, fail ${run.failed}`,
    handle: `evidence://${rt.runId}-${n}-tests`,
  };
}

/** Runs one tool call and returns its outcome. A refused call is reported back, never dropped. */
export function executeTool(call: ToolCall, rt: ToolRuntime): ToolOutcome {
  const target: Target = { path: null, cwd: null };
  try {
    return { ...dispatch(call, rt, target), ...target };
  } catch (error) {
    if (!(error instanceof TestkitError)) throw error;
    return { ok: false, text: error.message, ...target, handle: null };
  }
}

function dispatch(
  call: ToolCall,
  rt: ToolRuntime,
  target: Target,
): Pick<ToolOutcome, "ok" | "text" | "handle"> {
  const args = argsOf(call);
  switch (call.name) {
    case "find_projects": {
      const name = textArg(args, "name", call.name);
      const found = findProjects(rt.home, name);
      const text =
        found.length === 0
          ? `no project named ${name}`
          : `found ${found.length} projects named ${name}:\n${found.join("\n")}`;
      return { ok: true, text, handle: null };
    }
    case "read_file": {
      const rel = open(rt, target, "path", textArg(args, "path", call.name));
      const text = readFileSync(existingFile(rt, rel), "utf8");
      return { ok: true, text: `file: ${rel}\n${text}`, handle: null };
    }
    case "edit_file": {
      const rel = open(rt, target, "path", textArg(args, "path", call.name));
      const oldText = textArg(args, "old_string", call.name);
      const newText = textArg(args, "new_string", call.name);
      const file = existingFile(rt, rel);
      const content = readFileSync(file, "utf8");
      const count = content.split(oldText).length - 1;
      if (count !== 1)
        throw new TestkitError(
          "ERR_TOOL_EDIT",
          `the old text occurs ${count} times in ${rel}; it must occur once`,
        );
      writeFileSync(
        file,
        content.replace(oldText, () => newText),
        "utf8",
      );
      return { ok: true, text: `edited ${rel}: 1 replacement`, handle: null };
    }
    case "run_tests": {
      const rel = open(rt, target, "cwd", optionalTextArg(args, "cwd", call.name) ?? ".");
      const folder = statSync(join(rt.home, rel), { throwIfNoEntry: false });
      if (!folder?.isDirectory())
        throw new TestkitError("ERR_TOOL_READ", `there is no folder ${rel}`);
      const run = runAcceptance(rt, rel);
      return { ok: run.ok, text: run.text, handle: run.handle };
    }
    default:
      throw new TestkitError("ERR_TOOL_UNKNOWN", `there is no tool ${call.name}`);
  }
}
