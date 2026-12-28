/** Starts `python -m harness_documents` for one document: its bytes go in, and one line of JSON comes back. The program puts itself behind a wall. */
import { spawn } from "node:child_process";
import { ToolError } from "../errors.ts";
import { Turns } from "../run/turns.ts";
import type { DocumentReader, DocumentText } from "./document.ts";

/** What takes longer is a file that was made to take long. */
const LONGEST_MS = 60_000;
/** The program gives at most 4 MiB of text, and JSON writes each byte of it with three letters at most. */
const MOST_ANSWER = 16 << 20;
/** One that was made to need much takes 2 GB before it is ended, and a model asks for four files at once. */
const AT_ONCE = 2;
const CODE = /^ERR_DOCUMENT_[A-Z_]{1,40}$/;

const failed = (code: string, why: string) =>
  new ToolError(code, `this document cannot be read: ${why}`, "none");

export function documentsBy(
  [program, ...words]: readonly [string, ...string[]],
  longestMs = LONGEST_MS,
): DocumentReader {
  const turns = new Turns(AT_ONCE);
  return (bytes, signal) => turns.run(false, () => textBy(bytes, signal));

  async function textBy(bytes: Buffer, signal: AbortSignal): Promise<DocumentText> {
    signal.throwIfAborted();
    // It gets nothing of ours: no environment, no folder, no word of what it says for people, and with a session of its own no terminal
    // into which it could type.
    const child = spawn(program, words, {
      env: {},
      cwd: "/",
      detached: true,
      stdio: ["pipe", "pipe", "ignore"],
    });
    let why: ToolError | null = null;
    const end = (error: ToolError | null) => {
      why ??= error;
      child.kill("SIGKILL");
    };
    const stop = () => end(null);
    const timer = setTimeout(
      () => end(failed("ERR_DOCUMENT_TIME", `it takes more than ${longestMs / 1_000} s`)),
      longestMs,
    );
    signal.addEventListener("abort", stop, { once: true });
    const pieces: Buffer[] = [];
    let length = 0;
    child.stdout.on("data", (piece: Buffer) => {
      length += piece.length;
      pieces.push(piece);
      if (length > MOST_ANSWER) end(failed("ERR_DOCUMENT_TOO_LARGE", "it has too much text"));
    });
    // intentionally ignored: a program that says no does not read to the end, and its answer says why
    child.stdin.on("error", () => undefined);
    try {
      await new Promise<void>((done, fail) => {
        child.once("error", (error) =>
          fail(failed("ERR_DOCUMENT_PROGRAM", `its reader does not start (${error.message})`)),
        );
        child.once("close", () => done());
        child.stdin.end(bytes);
      });
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
    }
    signal.throwIfAborted();
    if (why !== null) throw why;
    return answerIn(Buffer.concat(pieces).toString("utf8"));
  }
}

function answerIn(line: string): DocumentText {
  let said: { ok?: unknown; text?: unknown; notes?: unknown; code?: unknown; why?: unknown };
  try {
    said = JSON.parse(line);
  } catch {
    // intentionally ignored: a program that was ended, by the system for its memory too, has no whole answer
    throw failed("ERR_DOCUMENT_PROGRAM", "its reader ended without an answer");
  }
  const { ok, text, notes, code, why } = said ?? {};
  const isList = Array.isArray(notes) && notes.every((one) => typeof one === "string");
  if (ok === true && typeof text === "string" && isList) return { text, notes };
  if (ok === false && typeof code === "string" && CODE.test(code) && typeof why === "string")
    throw failed(code, why);
  throw failed("ERR_DOCUMENT_PROGRAM", "its reader has said something else");
}
