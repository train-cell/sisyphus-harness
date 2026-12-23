/**
 * How a hook is started. The kernel takes one command text and gives it no input of its own, and the sandbox can read neither
 * the folder of a hook nor the home of the harness. So the text of a script and the input of the hook both stand in the
 * command, each as one quoted word, and a shell passes the input on through a pipe.
 */
import { realpathSync } from "node:fs";
import { HookError } from "./errors.ts";
import { type HookSource, SYSTEM_FOLDERS } from "./source.ts";

/** Longer commands are not read by the rules of the kernel (`MAX_TEXT`). */
export const MAX_COMMAND_BYTES = 64 * 1024;
/** So the input of the hook has at least 24 KiB. */
const MAX_LINE_BYTES = 40 * 1024;

/**
 * What Node may do in a hook: nothing but read its input and answer. It has no file, no network, no other program. So a script
 * has fewer rights than the run, which the sandbox alone would not give it. After `--` every word is an argument.
 */
const BEFORE_SCRIPT = ["--permission", "--input-type=module", "-e"];
const AFTER_SCRIPT = "--";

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
  const text = `${running} lies where the sandbox starts no program, so no script can be a hook`;
  throw new HookError("ERR_HOOK_PROGRAM", text);
}

function realOf(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    // intentionally ignored: a name that is not there is just not the one
    return null;
  }
}

/** The program and its arguments. The rule that the owner adds with an approval names exactly these. */
export function wordsOf({ manifest, script }: HookSource, node: () => string): readonly string[] {
  const words =
    script === null
      ? manifest.command
      : [node(), ...BEFORE_SCRIPT, script, AFTER_SCRIPT, ...manifest.command.slice(2)];
  if (Buffer.byteLength(lineOf(words)) > MAX_LINE_BYTES) {
    const text = `the command of ${manifest.hook_id} is longer than ${MAX_LINE_BYTES} bytes`;
    throw new HookError("ERR_HOOK_PROGRAM", text);
  }
  return words;
}

/** One word for a shell, whatever is in it. */
export function quoted(word: string): string {
  return `'${word.replaceAll("'", `'\\''`)}'`;
}

export const lineOf = (words: readonly string[]): string => words.map(quoted).join(" ");

/** The whole command: the input goes in front, and the exit code is the one of the hook. */
export function commandText(words: readonly string[], input: string): string {
  const text = `printf %s ${quoted(input)} | ${lineOf(words)}`;
  const size = Buffer.byteLength(text);
  if (size > MAX_COMMAND_BYTES) {
    const over = size - MAX_COMMAND_BYTES;
    throw new HookError(
      "ERR_HOOK_INPUT",
      `the request is ${over} bytes longer than what a hook can read. Do it in smaller steps`,
    );
  }
  return text;
}
