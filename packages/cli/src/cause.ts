/** The code and the words of an error of any origin. */

export function codeOf(error: unknown): string {
  const { code } = (error ?? {}) as { code?: unknown };
  return typeof code === "string" ? code : "ERR_INTERNAL";
}

export const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
