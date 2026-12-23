/** Looks through programs such as git, which only read for the screen. */
import { messageOf } from "../cause.ts";

/**
 * Ctrl-C in a terminal reaches every program that was started there. What was cut off like this says nothing about the files, so the look
 * is taken once more. Only looks may do that, never something that changes a thing.
 */
export async function onceMore<T>(look: () => Promise<T>): Promise<T> {
  try {
    return await look();
  } catch (error) {
    if ((error as { signal?: unknown }).signal !== "SIGINT") throw error;
    return look();
  }
}

/** The last words of the program that failed say more than the command that started it. */
export function whyOf(error: unknown): string {
  const { stderr } = (error ?? {}) as { stderr?: unknown };
  const said = typeof stderr === "string" ? stderr.trim().split("\n").at(-1) : undefined;
  return said || messageOf(error);
}
