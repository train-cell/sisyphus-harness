/** The error type of the hooks. The code is stable; the message is for people and never holds arguments or a secret. */
export class HookError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "HookError";
    this.code = code;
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
