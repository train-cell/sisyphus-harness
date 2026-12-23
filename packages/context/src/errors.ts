/** The error type of this package. The code is stable, and the message is for people and never holds a secret. */
export class ContextError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "ContextError";
    this.code = code;
  }
}

/** The stable code of any error of this project (kernel client, contracts, this package), else a general one. */
export function codeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && code.startsWith("ERR_") ? code : "ERR_INTERNAL";
}
