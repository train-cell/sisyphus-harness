/**
 * How a hook is started. The sandbox can read neither the folder of a hook nor the home of the harness, so the text of a script stands in
 * the command, like the input of the hook (`commandText` of the kernel client).
 */
import { commandLine, systemNode as nodeOfSystem } from "@harness/protocol";
import { HookError, hookErrorOf } from "./errors.ts";
import type { HookSource } from "./source.ts";

/** So the input of the hook has at least 24 KiB of the 64 KiB that the kernel reads of one command. */
const MAX_LINE_BYTES = 40 * 1024;

/**
 * What Node may do in a hook: nothing but read its input and answer. It has no file, no network, no other program. So a script
 * has fewer rights than the run, which the sandbox alone would not give it. After `--` every word is an argument.
 */
const BEFORE_SCRIPT = ["--permission", "--input-type=module", "-e"];
const AFTER_SCRIPT = "--";

/** The Node that this program runs on, by a name that the sandbox can start. */
export function systemNode(running?: string): string {
  try {
    return nodeOfSystem(running);
  } catch (error) {
    throw hookErrorOf(error);
  }
}

/** The program and its arguments. The rule that the owner adds with an approval names exactly these. */
export function wordsOf({ manifest, script }: HookSource, node: () => string): readonly string[] {
  const words =
    script === null
      ? manifest.command
      : [node(), ...BEFORE_SCRIPT, script, AFTER_SCRIPT, ...manifest.command.slice(2)];
  if (Buffer.byteLength(commandLine(words)) > MAX_LINE_BYTES) {
    const text = `the command of ${manifest.hook_id} is longer than ${MAX_LINE_BYTES} bytes`;
    throw new HookError("ERR_HOOK_PROGRAM", text);
  }
  return words;
}
