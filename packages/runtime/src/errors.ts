/** The error type of the runtime. The code is stable; the message is for people and never holds a secret. */
export class RuntimeError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "RuntimeError";
    this.code = code;
  }
}

/** The stable code of any error of this project (runtime, kernel client, contracts), else a general one. */
export function codeOf(error: unknown, fallback = "ERR_INTERNAL"): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && code.startsWith("ERR_") ? code : fallback;
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
