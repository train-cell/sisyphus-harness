/**
 * The command text of a program that the kernel starts for us, and the Node that a script runs on. The kernel takes one command text and
 * gives it no input of its own, and the sandbox can read neither the home of the harness nor what lies outside the project. So the input
 * of the program stands in the command too, as one quoted word, and a shell passes it on through a pipe.
 */
import { realpathSync } from "node:fs";

/** Why a program could not be started, or gave nothing that can be read. */
export type ProgramErrorCode =
  | "ERR_PROGRAM_CONTRACT"
  | "ERR_PROGRAM_INPUT"
  | "ERR_PROGRAM_OUTPUT"
  | "ERR_PROGRAM_PLACE"
  | "ERR_PROGRAM_STOPPED";

/** The message is for people and never holds the input or the output of the program. */
export class ProgramError extends Error {
  readonly code: ProgramErrorCode;
  /** So many bytes the command has too many. It is 0 for every other reason. */
  readonly over: number;

  constructor(code: ProgramErrorCode, message: string, over = 0) {
    super(message);
    this.name = "ProgramError";
    this.code = code;
    this.over = over;
  }
}

/** Longer commands are not read by the rules of the kernel (`MAX_TEXT`). */
export const MAX_COMMAND_BYTES = 64 * 1024;

/** Programs of the system. The sandbox can start them, and no run can change them. */
export const SYSTEM_FOLDERS = ["/usr/", "/bin/", "/sbin/", "/opt/homebrew/", "/opt/local/"];

/** Every place where the program that runs us may have a name that stays the same after an update. */
const NODES = [
  "/opt/homebrew/bin/node",
  "/usr/local/bin/node",
  "/usr/bin/node",
  "/opt/local/bin/node",
];

/** The Node that this program runs on, by a name that the sandbox can start. */
export function systemNode(running: string = process.execPath): string {
  const real = realOf(running);
  const known = NODES.find((name) => real !== null && realOf(name) === real);
  if (known !== undefined) return known;
  if (SYSTEM_FOLDERS.some((place) => running.startsWith(place))) return running;
  const text = `${running} lies where the sandbox starts no program`;
  throw new ProgramError("ERR_PROGRAM_PLACE", text);
}

function realOf(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    // intentionally ignored: a name that is not there is just not the one
    return null;
  }
}

/** One word for a shell, whatever is in it. */
export function quoted(word: string): string {
  return `'${word.replaceAll("'", `'\\''`)}'`;
}

/** The words as one line for a shell, each of them quoted. */
export const commandLine = (words: readonly string[]): string => words.map(quoted).join(" ");

/** The whole command: the input goes in front, and the exit code is the one of the program. */
export function commandText(words: readonly string[], input: string): string {
  const text = `printf %s ${quoted(input)} | ${commandLine(words)}`;
  const over = Buffer.byteLength(text) - MAX_COMMAND_BYTES;
  if (over > 0) {
    const why = `the request is ${over} bytes longer than what a program can read`;
    throw new ProgramError("ERR_PROGRAM_INPUT", why, over);
  }
  return text;
}
