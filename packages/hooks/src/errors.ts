import { ProgramError } from "@harness/protocol";

/** The error type of the hooks. The code is stable; the message is for people and never holds arguments or a secret. */
export class HookError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "HookError";
    this.code = code;
  }
}

/** Why a hook could not be started, in the words of a hook. Every other error stays what it is. */
export function hookErrorOf(error: unknown): unknown {
  if (!(error instanceof ProgramError)) return error;
  const { code, message, over } = error;
  switch (code) {
    case "ERR_PROGRAM_CONTRACT":
      return new HookError("ERR_HOOK_CONTRACT", `${message}, so no hook can run in it`);
    case "ERR_PROGRAM_INPUT":
      return new HookError(
        "ERR_HOOK_INPUT",
        `the request is ${over} bytes longer than what a hook can read. Do it in smaller steps`,
      );
    case "ERR_PROGRAM_OUTPUT":
      return new HookError("ERR_HOOK_ANSWER", message);
    case "ERR_PROGRAM_PLACE":
      return new HookError("ERR_HOOK_PROGRAM", `${message}, so no script can be a hook`);
    case "ERR_PROGRAM_STOPPED":
      return new HookError("ERR_HOOK_STOPPED", message);
  }
}

/** The stable code of any error of this project, else a general one. */
export function codeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && code.startsWith("ERR_") ? code : "ERR_INTERNAL";
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** True for a file or folder that is not there. */
export function isMissing(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}
