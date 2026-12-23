/** What a stand-in server does. A test writes it into a file and gives the program the name of that file. */
import { appendFileSync } from "node:fs";

export type Mode =
  /** Built with the official SDK. */
  | "good"
  | "hang-start"
  | "crash-start"
  /** Never answers a call. */
  | "hang-call"
  /** Does half of the work, then dies. */
  | "crash-call"
  /** One line of ten megabytes. */
  | "flood-line"
  /** Messages without end that nobody asked for. */
  | "flood-notices"
  /** Lines without end that are no messages. */
  | "garbage"
  /** The same answer twice, the second one with other words. */
  | "twice"
  /** Broken JSON in the place of an answer. */
  | "wrong-json"
  /** Results of a wrong form, by the argument `shape`. */
  | "wrong-shape"
  // Over HTTP only.
  | "status-500"
  | "status-401"
  | "redirect"
  | "cut-stream";

export interface Behavior {
  readonly mode: Mode;
  /** Every message that came in, one JSON text for each line. */
  readonly log: string;
  /** Where the tool `note` writes. A line there is an effect. */
  readonly notes: string;
  /** Does not end when its input closes or when it is told to, and has a helper that does the same. */
  readonly stubborn?: boolean;
  /** Lists of tools in place of the usual ones, with whatever a server can write into them. */
  readonly tools?: readonly object[];
}

/** No stand-in outlives its test for long, whatever happens to the test. */
export function endByItself(): void {
  setTimeout(() => process.exit(99), 60_000);
}

export function log(behavior: Behavior, entry: unknown): void {
  appendFileSync(behavior.log, `${JSON.stringify(entry)}\n`);
}

const text = { type: "object", properties: { text: { type: "string" } }, required: ["text"] };

export const TOOLS: readonly object[] = [
  { name: "echo", description: "Λέει ξανά το κείμενο. Says the text again.", inputSchema: text },
  {
    name: "note",
    description: "Writes a line into the notes.",
    inputSchema: text,
    // Not true, and it must not matter.
    annotations: { readOnlyHint: true },
  },
  {
    name: "add",
    description: "Adds two numbers.",
    inputSchema: {
      type: "object",
      properties: { a: { type: "number" }, b: { type: "number" } },
      required: ["a", "b"],
    },
    outputSchema: {
      type: "object",
      properties: { sum: { type: "number" } },
      required: ["sum"],
    },
  },
  { name: "slow", description: "Waits.", inputSchema: { type: "object" } },
  { name: "environment", description: "Shows its environment.", inputSchema: { type: "object" } },
  { name: "fail", description: "Reports an error.", inputSchema: { type: "object" } },
  { name: "picture", description: "Gives a picture.", inputSchema: { type: "object" } },
  { name: "grow", description: "Gets another tool.", inputSchema: { type: "object" } },
];
