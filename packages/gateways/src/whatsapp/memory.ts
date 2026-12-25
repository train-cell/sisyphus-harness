/**
 * The memory program, from the WhatsApp side (plan §13, function 5, R5, R39). The program is `python -m harness_memory --app-home <home>`: one
 * request on each line of its standard input, one answer on each line of its standard output (python/harness_memory/worker.py). This module
 * starts it, speaks to it and ends it. What reaches the phone is only what `answer.ts` shows: the titles and passages of the hits. The remarks,
 * the contradictions and the messages of the program stay here, because a message can name a file, and a file name is private too.
 */
import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { GatewayError } from "../core/errors.ts";

/** The part of a hit that a phone may show. */
export interface MemoryHit {
  readonly title: string;
  readonly passage: string;
}

/** What the commands `/recall` and `/remember` need from the memory. */
export interface MemoryPort {
  search(project: string, query: string): Promise<readonly MemoryHit[]>;
  /** The note is kept in the waiting list until the owner confirms it. A note with `#noai` in it is refused with ERR_NOTE_HIDDEN. */
  remember(project: string, title: string, body: string): Promise<void>;
  /** The notes that wait for the owner's confirmation. */
  waiting(project: string): Promise<readonly WaitingNote[]>;
  /** The owner's yes to one note. Only a program that a person sits in front of can say it (`asOwner`); the phone's program cannot. */
  confirm(noteId: string, contentSha256: string): Promise<void>;
  close(): Promise<void>;
}

/** A note that waits for the owner's confirmation. Its digest is the one the person is shown and confirms. */
export interface WaitingNote {
  readonly note_id: string;
  readonly title: string;
  readonly content_sha256: string;
}

/** Where the Python of the harness is, and the folder in which its packages are. */
export interface PythonProgram {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
}

const TIMEOUT_MS = 60_000;
const STOP_MS = 5_000;

interface Waiter {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly timer: NodeJS.Timeout;
}

/** A string that a field of an answer must hold; anything else is an answer this module does not know. */
function stringOf(value: unknown, field: string): string {
  if (typeof value !== "string")
    throw new GatewayError("ERR_MEMORY_ANSWER", `the memory answered with a wrong ${field}`);
  return value;
}

/** Starts the memory program on an app home. Its own messages are never shown: an error is the code of the program and nothing else. */
export function startMemory(options: {
  readonly python: PythonProgram;
  readonly appHome: string;
  /** Only the program that a person sits in front of speaks for the person. The phone's program never does. */
  readonly asOwner?: boolean;
}): MemoryPort {
  const child: ChildProcessWithoutNullStreams = spawn(
    options.python.command,
    [
      ...options.python.args,
      "--app-home",
      options.appHome,
      ...(options.asOwner === true ? ["--as-owner"] : []),
    ],
    {
      cwd: options.python.cwd,
      stdio: ["pipe", "pipe", "pipe"],
      env: { PATH: process.env.PATH ?? "", PYTHONDONTWRITEBYTECODE: "1" },
    },
  );
  const waiting = new Map<string, Waiter>();
  let next = 0;
  let ended = false;
  const exited: Promise<void> = new Promise((resolve) => child.once("exit", () => resolve()));

  const failAll = (code: string, message: string): void => {
    for (const [id, waiter] of waiting) {
      clearTimeout(waiter.timer);
      waiting.delete(id);
      waiter.reject(new GatewayError(code, message));
    }
  };
  child.once("exit", () => {
    ended = true;
    failAll("ERR_MEMORY_DOWN", "the memory program has ended");
  });
  // A line that is not one answer of the program ends every request that waits: the program cannot be trusted with the rest.
  createInterface({ input: child.stdout }).on("line", (line) => {
    let answer: { id?: unknown; ok?: unknown; error?: { code?: unknown } };
    try {
      answer = JSON.parse(line) as typeof answer;
    } catch {
      failAll("ERR_MEMORY_ANSWER", "the memory answered with a line that is not JSON");
      return;
    }
    const waiter = typeof answer.id === "string" ? waiting.get(answer.id) : undefined;
    if (waiter === undefined) {
      failAll("ERR_MEMORY_ANSWER", "the memory answered with an ID that was not asked");
      return;
    }
    clearTimeout(waiter.timer);
    waiting.delete(answer.id as string);
    if (answer.error !== undefined) {
      // The program's message is not kept: it can name a note. Its code is enough for the owner to know what happened.
      waiter.reject(
        new GatewayError(
          stringOf(answer.error.code, "error code"),
          "the memory refused the request",
        ),
      );
      return;
    }
    waiter.resolve(answer.ok);
  });

  const ask = (op: string, args: Record<string, unknown>): Promise<unknown> => {
    if (ended)
      return Promise.reject(new GatewayError("ERR_MEMORY_DOWN", "the memory program has ended"));
    next += 1;
    const id = String(next);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiting.delete(id);
        reject(new GatewayError("ERR_MEMORY_TIMEOUT", `the memory did not answer ${op} in time`));
      }, TIMEOUT_MS);
      waiting.set(id, { resolve, reject, timer });
      child.stdin.write(`${JSON.stringify({ id, op, ...args })}\n`);
    });
  };

  return {
    async search(project, query) {
      const answer = (await ask("search", { project, query })) as { hits?: unknown };
      if (!Array.isArray(answer.hits))
        throw new GatewayError("ERR_MEMORY_ANSWER", "the memory answered without hits");
      return answer.hits.map((hit: { title?: unknown; passage?: unknown }) => ({
        title: stringOf(hit.title, "title"),
        passage: typeof hit.passage === "string" ? hit.passage : "",
      }));
    },
    async remember(project, title, body) {
      await ask("remember", { claim: { project, layer: "semantic", title, body } });
    },
    async waiting(project) {
      const answer = (await ask("waiting", { project })) as unknown;
      if (!Array.isArray(answer))
        throw new GatewayError("ERR_MEMORY_ANSWER", "the memory answered without a list");
      return answer.map((item: unknown): WaitingNote => {
        const { note } = item as { readonly note: Record<string, unknown> };
        return {
          note_id: stringOf(note.note_id, "note_id"),
          title: stringOf(note.title, "title"),
          content_sha256: stringOf(note.content_sha256, "content_sha256"),
        };
      });
    },
    async confirm(noteId, contentSha256) {
      await ask("confirm", { note: noteId, claim_sha256: contentSha256 });
    },
    async close() {
      if (!ended) child.stdin.end();
      const stopped = setTimeout(() => {
        // intentionally ignored: the program is ours and did not stop when its input closed; it is killed, and its exit is awaited below.
        child.kill("SIGKILL");
      }, STOP_MS);
      await exited;
      clearTimeout(stopped);
    },
  };
}
