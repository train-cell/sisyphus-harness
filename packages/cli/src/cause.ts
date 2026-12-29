/** The code and the words of an error of any origin. */
import { BRAND, DEFAULT_IDLE_EXIT_SECONDS } from "@harness/protocol";

export function codeOf(error: unknown): string {
  const { code } = (error ?? {}) as { code?: unknown };
  return typeof code === "string" ? code : "ERR_INTERNAL";
}

/**
 * An answer of the kernel that this program does not know: most often the program was renewed, and the kernel from before still works for the
 * home. Nothing ends it at once, because another terminal can work with it.
 */
export const OLDER_KERNEL = `An older kernel may still work for this home, from before the program was renewed. It ends by itself ${DEFAULT_IDLE_EXIT_SECONDS / 60} minutes after the last ${BRAND.command} has ended, the lasting one too (${BRAND.command} daemon stop), and the next command starts the new one`;

export function messageOf(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return codeOf(error) === "ERR_ANSWER_INVALID" ? `${message}. ${OLDER_KERNEL}` : message;
}
