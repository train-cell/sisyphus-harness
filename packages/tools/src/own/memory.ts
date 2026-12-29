/**
 * What the tools of the harness ask the memory program (`python -m harness_memory`), and how its words reach the model (plan §7.2, §9.1).
 * Notes and past conversations are data. Each piece is one line of JSON, so no word in it can end its frame or begin a line of its own.
 */
import type { JsonValue } from "@harness/protocol";
import { codeOf, messageOf, ToolError } from "../errors.ts";
import { visible, writtenInText } from "../text.ts";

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

/** With one of these nobody has heard what the program did. Every other code is its own no. */
const UNHEARD: ReadonlySet<string> = new Set(["ERR_MEMORY_PROGRAM", "ERR_TIMEOUT"]);

/** The answer of the program, or the reason why there is none. `changes`: when nobody hears the answer, the change can have happened. */
export async function askMemory(
  desk: MemoryDesk | null,
  op: string,
  members: object,
  signal: AbortSignal,
  { changes = false }: { readonly changes?: boolean } = {},
): Promise<unknown> {
  const unheard = changes ? "unknown" : "none";
  if (desk === null) throw new ToolError("ERR_UNAVAILABLE", NOT_THERE, "none");
  const stopped = Promise.withResolvers<never>();
  const stop = () =>
    stopped.reject(new ToolError("ERR_TOOL_STOPPED", "nobody waits for the answer", unheard));
  if (signal.aborted) stop();
  signal.addEventListener("abort", stop, { once: true });
  try {
    return await Promise.race([desk.ask(op, members), stopped.promise]);
  } catch (error) {
    if (error instanceof ToolError) throw error;
    const code = codeOf(error, "ERR_MEMORY_PROGRAM");
    throw new ToolError(code, messageOf(error), UNHEARD.has(code) ? unheard : "none");
  } finally {
    signal.removeEventListener("abort", stop);
    stopped.promise.catch(() => undefined); // intentionally ignored: it is only for whoever still waits
  }
}

export const strange = (op: string, fate: "none" | "unknown" = "none"): ToolError =>
  new ToolError("ERR_MEMORY_PROGRAM", `the memory program answered ${op} in another form`, fate);

/** A sign that nobody sees, by its number. The end of a line and the tabulator stay what they are. */
export const numbered = (sign: string): string =>
  sign === "\n" || sign === "\t"
    ? sign
    : `‹U+${(sign.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}›`;

/**
 * One piece as a line for the model, with no sign in it that nobody sees: what never belongs to a text is taken out, and whatever else could
 * hide words from a person is written out.
 */
export const lineOfData = (piece: { readonly [name: string]: JsonValue | undefined }): string =>
  JSON.stringify(piece, (_name, value: unknown) =>
    typeof value === "string" ? writtenInText(visible(value), numbered) : value,
  );

/** The day of a moment. */
export const dayOf = (moment: string): string => moment.slice(0, 10);
