/** What a stand-in server does. A test writes it into a file and gives the program the name of that file. */
import { appendFileSync } from "node:fs";
import type { Writable } from "node:stream";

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
  /** Nobody has called it, and it writes empty lines or words on its other stream without end. */
  | "flood-blank"
  | "flood-stderr"
  // Over HTTP only.
  /** The stream for its own messages is full of comments, or ends at once and wants to be opened again. */
  | "flood-comments"
  | "reconnect"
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
  /** What a crash at the start leaves on the other stream. */
  readonly lastWords?: string;
  /** Lists of tools in place of the usual ones, with whatever a server can write into them. */
  readonly tools?: readonly object[];
  /** What the server offers beside its tools. Without it, both: resources and prompts. */
  readonly offers?: readonly ("resources" | "prompts")[];
  /** Prompts in place of the usual ones, one page for each list. After the last page a list ends, or it begins anew with `endless`. */
  readonly promptPages?: readonly (readonly object[])[];
  readonly endless?: boolean;
  /** Resources beside the usual ones, by their address, with the text of each. */
  readonly more?: { readonly [uri: string]: string };
  /** Whatever a server can send as its whole result, by the method that it answers. */
  readonly results?: { readonly [method: string]: unknown };
}

/** Resources of the stand-ins: their list, and the text that each one has when it is read. */
export const RESOURCES: readonly object[] = [
  { uri: "demo://notes", name: "notes", mimeType: "text/plain", description: "Σημειώσεις. Notes." },
  { uri: "demo://config", name: "config", mimeType: "text/plain" },
  { uri: "demo://long", name: "long", mimeType: "text/plain", description: "A long one." },
];

export const RESOURCE_TEXTS: Readonly<Record<string, string>> = {
  "demo://notes": "Καλημέρα\nsecond line",
  // A word that a credential has in front of it. The text is made of pieces, so that no secret stands in the file.
  "demo://config": ["auth:", "Bearer", "abcd".repeat(4)].join(" "),
  "demo://long": "abc ".repeat(400),
};

/** Prompts of the stand-ins: their list. `review` needs the argument `code`. */
export const PROMPTS: readonly object[] = [
  {
    name: "review",
    description: "Asks for a review. Asks for a review of some code.",
    arguments: [{ name: "code", description: "The code", required: true }],
  },
];

/** No stand-in outlives its test for long, whatever happens to the test. */
export function endByItself(): void {
  setTimeout(() => process.exit(99), 60_000);
}

/** The same words without end, as fast as the other side reads. */
export function pour(stream: Writable, words: string): void {
  const piece = words.repeat(Math.ceil(65_536 / words.length));
  const more = () => {
    while (stream.write(piece)) if (stream.destroyed) return;
    stream.once("drain", more);
  };
  more();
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
  { name: "far", description: "Tells how far it is.", inputSchema: { type: "object" } },
  { name: "environment", description: "Shows its environment.", inputSchema: { type: "object" } },
  { name: "fail", description: "Reports an error.", inputSchema: { type: "object" } },
  { name: "picture", description: "Gives a picture.", inputSchema: { type: "object" } },
  { name: "grow", description: "Gets another tool.", inputSchema: { type: "object" } },
];
