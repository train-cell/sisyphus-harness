/** The error type of the tools. The code is stable. The message is for the model and for people, and never holds a secret. */

/** What became of a change: done, certainly not done, or nobody knows. */
export type Fate = "done" | "none" | "unknown";

export class ToolError extends Error {
  readonly code: string;
  /** Without it a failure says nothing about what a change did. */
  readonly effect: Fate | undefined;

  constructor(code: string, message: string, effect?: Fate) {
    super(message);
    this.name = "ToolError";
    this.code = code;
    this.effect = effect;
  }
}

/** The stable code of any error of this project, else the given one. */
export function codeOf(error: unknown, fallback: string): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && code.startsWith("ERR_") ? code : fallback;
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The code of a failed call of the file system, for example `ENOENT`. */
export function systemCodeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : "";
}
