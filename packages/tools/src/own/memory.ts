/**
 * What the tools of the harness ask the memory program (`python -m harness_memory`), and how its words reach the model (plan §7.2, §9.1).
 * Notes and past conversations are data. Each piece is one line of JSON, so no word in it can end its frame or begin a line of its own.
 */
import type { JsonValue } from "@harness/protocol";
import { codeOf, messageOf, ToolError } from "../errors.ts";
import { visible } from "../text.ts";

/** One client of the program (`MemoryProgram` in the runtime). A refusal has the code that the program gave. */
export interface MemoryDesk {
  ask(op: string, members: object): Promise<unknown>;
}

/** Who made the tools. */
export const HARNESS = "harness";
export const NOT_THERE =
  "the memory program is not set up in this installation, so nobody can look there. That says nothing about what is in the notes and conversations";
/** A little longer than the program itself takes before it gives up on a question. */
export const ASK_TIMEOUT_MS = 90_000;

/** The answer of the program, or the reason why there is none. Nothing was changed by a question that only reads. */
export async function askMemory(
  desk: MemoryDesk | null,
  op: string,
  members: object,
  signal: AbortSignal,
): Promise<unknown> {
  if (desk === null) throw new ToolError("ERR_UNAVAILABLE", NOT_THERE, "none");
  const stopped = Promise.withResolvers<never>();
  const stop = () =>
    stopped.reject(new ToolError("ERR_TOOL_STOPPED", "nobody waits for the answer", "none"));
  if (signal.aborted) stop();
  signal.addEventListener("abort", stop, { once: true });
  try {
    return await Promise.race([desk.ask(op, members), stopped.promise]);
  } catch (error) {
    if (error instanceof ToolError) throw error;
    throw new ToolError(codeOf(error, "ERR_MEMORY_PROGRAM"), messageOf(error), "none");
  } finally {
    signal.removeEventListener("abort", stop);
    stopped.promise.catch(() => undefined); // intentionally ignored: it is only for whoever still waits
  }
}

export const strange = (op: string): ToolError =>
  new ToolError("ERR_MEMORY_PROGRAM", `the memory program answered ${op} in another form`, "none");

/** One piece as a line for the model. Every text in it is without signs that nobody sees. */
export const lineOfData = (piece: { readonly [name: string]: JsonValue | undefined }): string =>
  JSON.stringify(piece, (_name, value: unknown) =>
    typeof value === "string" ? visible(value) : value,
  );

/** The day of a moment. */
export const dayOf = (moment: string): string => moment.slice(0, 10);
