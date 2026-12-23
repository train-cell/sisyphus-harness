/**
 * The tools that the replay agent may call (plan §11.3). They work on the synthetic home folder only:
 * `~/` is the home, a relative path starts at the fixed project, and any other path is refused. Test
 * runs are real `node --test` runs with the egress guard preloaded (plan §13).
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { BRAND } from "@harness/protocol";
import { egressChildEnv } from "../egress/guard.ts";
import { TestkitError } from "../errors.ts";

export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface ToolOutcome {
  ok: boolean;
  text: string;
  /** Home-relative path that the tool touched, for the event log. */
  path: string | null;
  /** Home-relative folder that a test run used. */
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
  status: number | null;
  passed: number;
  failed: number;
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

function resolveRel(rt: ToolRuntime, input: string): string {
  let absolute: string;
  if (input === "~" || input.startsWith("~/")) {
    absolute = join(rt.home, input.slice(1));
  } else if (isAbsolute(input)) {
    absolute = input;
  } else {
    if (rt.projectRel === null)
      throw new TestkitError("ERR_TOOL_NO_PROJECT", "no project is fixed yet for a relative path");
    absolute = join(rt.home, rt.projectRel, input);
  }
  const rel = relative(rt.home, absolute).split(sep).join("/");
  if (rel === "" || rel === ".." || rel.startsWith("../") || isAbsolute(rel)) {
    throw new TestkitError(
      "ERR_TOOL_PATH",
      `the path ${input} is outside the synthetic home folder`,
    );
  }
  return rel;
}

function argsOf(call: ToolCall): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(call.arguments);
  } catch {
    throw new TestkitError("ERR_TOOL_ARGS", `the arguments of ${call.name} are not valid JSON`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new TestkitError("ERR_TOOL_ARGS", `the arguments of ${call.name} must be an object`);
  }
  return parsed as Record<string, unknown>;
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

/** Runs node --test in a folder, with the egress guard preloaded. Only the summary lines are kept. */
export function runAcceptance(rt: ToolRuntime, cwdRel: string): TestRun {
  rt.evidenceCount += 1;
  const n = rt.evidenceCount;
  const reportFile = join(rt.runDir, "egress.jsonl");
  const child = spawnSync(process.execPath, ["--test", "--test-reporter=tap"], {
    cwd: join(rt.home, cwdRel),
    env: {
      ...rt.env,
      PATH: process.env.PATH ?? "",
      ...egressChildEnv({ allowLoopbackPorts: [], reportFile }),
    },
    encoding: "utf8",
    timeout: 120_000,
  });
  if (child.error !== undefined) {
    throw new TestkitError("ERR_DEMO_TEST", `node --test could not start: ${child.error.message}`);
  }
  const raw = `${child.stdout}${child.stderr}`;
  const evidenceDir = join(rt.runDir, "evidence");
  mkdirSync(evidenceDir, { recursive: true });
  writeFileSync(join(evidenceDir, `${n}-tests.txt`), raw, "utf8");
  const lines = child.stdout
    .split("\n")
    .filter((line) => /^\s*(not )?ok \d+ - /.test(line) || /^# (pass|fail) \d+$/.test(line.trim()))
    .map((line) => line.trim());
  const passed = Number(/^# pass (\d+)$/m.exec(child.stdout)?.[1] ?? 0);
  const failed = Number(/^# fail (\d+)$/m.exec(child.stdout)?.[1] ?? 0);
  const status = child.status;
  return {
    ok: status === 0,
    status,
    passed,
    failed,
    text: `tests in ${cwdRel}: exit ${status === null ? "none" : status}\n${lines.join("\n")}`,
    summary: `node --test: pass ${passed}, fail ${failed}`,
    handle: `evidence://${rt.runId}-${n}-tests`,
  };
}

/** Runs one tool call and returns its outcome. A refused call is reported back, never dropped. */
export function executeTool(call: ToolCall, rt: ToolRuntime): ToolOutcome {
  try {
    return dispatch(call, rt);
  } catch (error) {
    if (!(error instanceof TestkitError)) throw error;
    return { ok: false, text: error.message, path: null, cwd: null, handle: null };
  }
}

function dispatch(call: ToolCall, rt: ToolRuntime): ToolOutcome {
  const args = argsOf(call);
  switch (call.name) {
    case "find_projects": {
      const name = textArg(args, "name", call.name);
      const found = findProjects(rt.home, name);
      const text =
        found.length === 0
          ? `no project named ${name}`
          : `found ${found.length} projects named ${name}:\n${found.join("\n")}`;
      return { ok: true, text, path: null, cwd: null, handle: null };
    }
    case "read_file": {
      const rel = resolveRel(rt, textArg(args, "path", call.name));
      const file = join(rt.home, rel);
      if (!existsSync(file)) throw new TestkitError("ERR_TOOL_READ", `there is no file ${rel}`);
      return {
        ok: true,
        text: `file: ${rel}\n${readFileSync(file, "utf8")}`,
        path: rel,
        cwd: null,
        handle: null,
      };
    }
    case "edit_file": {
      const rel = resolveRel(rt, textArg(args, "path", call.name));
      const oldText = textArg(args, "old_string", call.name);
      const newText = textArg(args, "new_string", call.name);
      const file = join(rt.home, rel);
      if (!existsSync(file)) throw new TestkitError("ERR_TOOL_READ", `there is no file ${rel}`);
      const content = readFileSync(file, "utf8");
      const count = content.split(oldText).length - 1;
      if (count !== 1) {
        throw new TestkitError(
          "ERR_TOOL_EDIT",
          `the old text occurs ${count} times in ${rel}; it must occur once`,
        );
      }
      writeFileSync(
        file,
        content.replace(oldText, () => newText),
        "utf8",
      );
      return { ok: true, text: `edited ${rel}: 1 replacement`, path: rel, cwd: null, handle: null };
    }
    case "run_tests": {
      const cwdArg = optionalTextArg(args, "cwd", call.name);
      let cwdRel: string;
      if (cwdArg !== null) {
        cwdRel = resolveRel(rt, cwdArg);
      } else {
        if (rt.projectRel === null)
          throw new TestkitError("ERR_TOOL_NO_PROJECT", "no project is fixed yet to run tests in");
        cwdRel = rt.projectRel;
      }
      const run = runAcceptance(rt, cwdRel);
      return { ok: run.ok, text: run.text, path: null, cwd: cwdRel, handle: run.handle };
    }
    default:
      throw new TestkitError("ERR_TOOL_UNKNOWN", `there is no tool ${call.name}`);
  }
}
