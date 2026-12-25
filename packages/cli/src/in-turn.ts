/**
 * One change of a file of the person after the other, also when the terminal and two pages make them. Each change reads the file and writes
 * it as a whole, so without a turn the second one would write over what the first one has just said it did. The turn is a lock in the
 * kernel, which ends with the connection: a program that dies in between keeps nobody out.
 */
import { locked } from "@harness/runtime";
import type { KernelDoor } from "./kernel.ts";

export const inTurn = async <T>(
  kernel: Pick<KernelDoor, "system">,
  file: string,
  change: () => Promise<T>,
): Promise<T> => locked(await kernel.system(), file, new AbortController().signal, change);
