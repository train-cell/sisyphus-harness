/** Why a hook could not be started: the starter belongs to the kernel client, the codes and the words are the ones of a hook. */
import {
  commandText,
  KernelError,
  MAX_COMMAND_BYTES,
  ProgramError,
  systemNode,
} from "@harness/protocol";
import { expect, it } from "vitest";
import { HookError, hookErrorOf } from "../src/errors.ts";

function reasonOf(act: () => unknown): unknown {
  try {
    act();
  } catch (error) {
    return error;
  }
  throw new Error("it was not refused");
}

it.each<[string, () => unknown, string, string]>([
  [
    "too long",
    () => commandText(["/usr/bin/true"], "a".repeat(MAX_COMMAND_BYTES)),
    "ERR_HOOK_INPUT",
    "the request is 30 bytes longer than what a hook can read. Do it in smaller steps",
  ],
  [
    "a Node that the sandbox cannot start",
    () => systemNode("/Users/example/.nvm/node"),
    "ERR_HOOK_PROGRAM",
    "/Users/example/.nvm/node lies where the sandbox starts no program, so no script can be a hook",
  ],
  [
    "a run that may start nothing",
    () => {
      throw new ProgramError("ERR_PROGRAM_CONTRACT", "the contract has no such class");
    },
    "ERR_HOOK_CONTRACT",
    "the contract has no such class, so no hook can run in it",
  ],
  [
    "a stop",
    () => {
      throw new ProgramError("ERR_PROGRAM_STOPPED", "it was stopped before it began");
    },
    "ERR_HOOK_STOPPED",
    "it was stopped before it began",
  ],
  [
    "an answer that is no text",
    () => {
      throw new ProgramError("ERR_PROGRAM_OUTPUT", "the answer is no UTF-8 text");
    },
    "ERR_HOOK_ANSWER",
    "the answer is no UTF-8 text",
  ],
])("%s has the code and the words of a hook", (_what, act, code, message) => {
  const error = hookErrorOf(reasonOf(act));
  expect(error).toBeInstanceOf(HookError);
  expect(error).toMatchObject({ code, message });
});

it("an error of the kernel stays what it is", () => {
  const init = { code: "ERR_LEASE_LOST", message: "x", outcome: "answered" } as const;
  const error = new KernelError(init);
  expect(hookErrorOf(error)).toBe(error);
});
