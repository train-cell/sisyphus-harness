/**
 * The memory program (`python -m harness_memory`, python/harness_memory/worker.py) as the page's `site` port asks it. A question is one
 * turn of the program: its requests go in on its standard input, one line each, and its answers come back on its standard output, one
 * line each, by request ID. The turn ends when the program has answered and its input is closed; a turn that does not end in time is
 * killed. The error output of the program is never shown: an error is its code and its message, and the page shows nothing else.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Site, SiteMemory, SiteMemoryNote } from "@harness/bff";

export const ROOT = resolve(fileURLToPath(import.meta.url), "../../../../..");

/** Where the Python of this checkout is, and the folder in which its packages are. */
export interface PythonProgram {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
}

/** The Python of this checkout, or null where Python is not set up (scripts/setup.sh sets it up). */
export function pythonOf(): PythonProgram | null {
  const command = resolve(ROOT, ".venv/bin/python");
  return existsSync(command) ? { command, args: [], cwd: ROOT } : null;
}

const PATIENCE_MS = 60_000;
const MOST_ANSWER = 8 << 20;
const NOT_SET_UP = "the memory program is not set up in this checkout: scripts/setup.sh sets it up";

interface Answer {
  readonly id: string;
  readonly ok?: unknown;
  readonly error?: { readonly code: string; readonly message: string };
}

type Turn =
  | { readonly kind: "answered"; readonly answers: ReadonlyMap<string, Answer> }
  | { readonly kind: "unavailable"; readonly reason: string };

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** One line of the answers, or null when the line is not an answer. */
function answerIn(line: string): Answer | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isObject(parsed) || typeof parsed.id !== "string") return null;
  const { id, ok, error } = parsed;
  if (isObject(error) && typeof error.code === "string" && typeof error.message === "string")
    return { id, error: { code: error.code, message: error.message } };
  return ok === undefined ? null : { id, ok };
}

/** One turn of the program on the app home: the requests, and the answers by their IDs. */
function turnOf(
  python: PythonProgram,
  appHome: string,
  requests: readonly Record<string, unknown>[],
): Promise<Turn> {
  return new Promise((done) => {
    const child = spawn(
      python.command,
      [...python.args, "-m", "harness_memory", "--app-home", appHome],
      { cwd: python.cwd, stdio: ["pipe", "pipe", "ignore"] },
    );
    let said = "";
    let finished = false;
    const finish = (turn: Turn) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      done(turn);
    };
    const stop = (reason: string) => {
      child.kill("SIGKILL");
      finish({ kind: "unavailable", reason });
    };
    const timer = setTimeout(() => stop("the memory program did not answer in time"), PATIENCE_MS);
    child.stdout.setEncoding("utf8").on("data", (piece: string) => {
      said += piece;
      if (said.length > MOST_ANSWER) stop("the memory program answered with too much");
    });
    child.once("error", () => stop("the memory program could not be started"));
    child.once("close", (code) => {
      const answers = new Map<string, Answer>();
      for (const line of said.split("\n")) {
        if (line.trim() === "") continue;
        const answer = answerIn(line);
        if (answer === null)
          return finish({
            kind: "unavailable",
            reason: "the memory program answered in another form",
          });
        answers.set(answer.id, answer);
      }
      if (code !== 0 && answers.size === 0)
        return finish({ kind: "unavailable", reason: "the memory program ended with an error" });
      return finish({ kind: "answered", answers });
    });
    // intentionally ignored: the end of the program says what went wrong, and the turn reports it as unavailable
    child.stdin.on("error", () => undefined);
    child.stdin.end(requests.map((request) => `${JSON.stringify(request)}\n`).join(""));
  });
}

/** The answer to one request of a turn, as the page may use it. */
function asked(turn: Turn, id: string): SiteMemory<unknown> {
  if (turn.kind === "unavailable") return turn;
  const answer = turn.answers.get(id);
  if (answer === undefined)
    return { kind: "unavailable", reason: "the memory program did not answer" };
  if (answer.error !== undefined) return { kind: "unavailable", reason: answer.error.message };
  return { kind: "answered", value: answer.ok };
}

/** The `site` port of the memory: the search, the sync and the note, each one turn of the program on the app home of the person. */
export function memorySiteOf(
  appHome: string,
  python: PythonProgram | null,
): Pick<Site, "memorySearch" | "memorySync" | "memoryNote"> {
  const turnFor = (requests: readonly Record<string, unknown>[]): Promise<Turn> =>
    python === null
      ? Promise.resolve({ kind: "unavailable", reason: NOT_SET_UP })
      : turnOf(python, appHome, requests);
  return {
    // The sync goes first in the same turn, so the search sees the files as they are now.
    memorySearch: async ({ project, query, mode, limit }) => {
      const turn = await turnFor([
        { id: "sync", op: "problems" },
        { id: "search", op: "search", project, query, mode, limit },
      ]);
      const found = asked(turn, "search");
      if (found.kind === "unavailable") return found;
      const value = found.value;
      if (!isObject(value) || typeof value.mode !== "string" || !Array.isArray(value.hits))
        return {
          kind: "unavailable",
          reason: "the memory program answered the search in another form",
        };
      return { kind: "answered", value: { mode: value.mode, hits: value.hits } };
    },
    memorySync: async () => {
      const found = asked(await turnFor([{ id: "sync", op: "problems" }]), "sync");
      return found.kind === "unavailable" ? found : { kind: "answered", value: null };
    },
    memoryNote: async (project, note_id) => {
      const turn = await turnFor([{ id: "note", op: "inspect", note: note_id }]);
      // No such note that the AI may see: the program says so with its code, and the page answers as for a note that is not there.
      if (turn.kind === "answered" && turn.answers.get("note")?.error?.code === "ERR_NOT_FOUND")
        return { kind: "answered", value: null };
      const found = asked(turn, "note");
      if (found.kind === "unavailable") return found;
      const value = found.value;
      if (
        !isObject(value) ||
        typeof value.rel_path !== "string" ||
        typeof value.body !== "string" ||
        !isObject(value.note) ||
        !isObject(value.members)
      )
        return {
          kind: "unavailable",
          reason: "the memory program answered the note in another form",
        };
      if (value.note.project_id !== project) return { kind: "answered", value: null };
      const note: SiteMemoryNote = {
        rel_path: value.rel_path,
        note: value.note,
        members: value.members,
        body: value.body,
      };
      return { kind: "answered", value: note };
    },
  };
}
