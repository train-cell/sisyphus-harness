/**
 * What a recorder sends, and the file that keeps it for a while: one line of JSON for the recording, then one line for each
 * event. A file whose last line is no `end` was cut off, and what stands in it is still good.
 */
import { type JsonValue, parseStrict } from "@harness/protocol";
import { RuntimeError } from "../errors.ts";

export const FIELD_KINDS = ["text", "number", "date", "password", "payment", "unknown"] as const;
export type FieldKind = (typeof FIELD_KINDS)[number];
export const FILE_ACTIONS = ["open", "save", "create", "rename", "move", "copy", "delete"] as const;
export type FileAction = (typeof FILE_ACTIONS)[number];
export const LANGUAGES = ["en", "el"] as const;
export type Language = (typeof LANGUAGES)[number];

export interface RecordingHeader {
  readonly record: 1;
  readonly recording_id: string;
  readonly started_at: string;
  /** What the person said that they would show. */
  readonly title: string | null;
  readonly language: Language;
  /** The fields that the person marked as inputs of the workflow. Only what is typed into these is kept. */
  readonly inputs: readonly string[];
}

/** Each event belongs to the application and the window that were named last before it. */
export type RecordedEvent = { readonly at: string } & (
  | { readonly type: "app"; readonly id: string; readonly name: string }
  /** `private`: null when the recorder cannot tell. `title`: null when nobody can read it. */
  | { readonly type: "window"; readonly title: string | null; readonly private: boolean | null }
  | { readonly type: "click"; readonly role: string; readonly name: string }
  /** Sent when the field is left. `value` is null when the text was dropped. */
  | {
      readonly type: "text";
      readonly field: string;
      readonly kind: FieldKind;
      readonly value: string | null;
    }
  | {
      readonly type: "file";
      readonly action: FileAction;
      readonly path: string;
      readonly to?: string;
    }
  /** Taken back or done again outside of a field that is still being written. */
  | { readonly type: "undo" | "redo" }
  /** The system hides the keyboard from other programs, as it does for passwords. */
  | { readonly type: "secure_input"; readonly on: boolean }
  /** Something here is never recorded. Nothing tells what it was. */
  | { readonly type: "withheld" }
  /** The person has stopped the recording. */
  | { readonly type: "end" }
);

export interface Recording {
  readonly header: RecordingHeader;
  readonly events: readonly RecordedEvent[];
  /** False when the recording was cut off. */
  readonly isWhole: boolean;
}

export const MAX_EVENTS = 5_000;
export const MAX_BYTES = 4 * 1024 * 1024;

type Members = { readonly [name: string]: JsonValue };
type Check = (value: JsonValue | undefined) => boolean;

const isText: Check = (value) => typeof value === "string";
const isTextOrNull: Check = (value) => value === null || typeof value === "string";
const isFlag: Check = (value) => typeof value === "boolean";
const oneOf =
  (names: readonly string[]): Check =>
  (value) =>
    typeof value === "string" && names.includes(value);
const isTime: Check = (value) =>
  typeof value === "string" &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(value) &&
  !Number.isNaN(Date.parse(value));

const MEMBERS: { readonly [type in RecordedEvent["type"]]: { readonly [name: string]: Check } } = {
  app: { id: isText, name: isText },
  window: { title: isTextOrNull, private: (value) => value === null || isFlag(value) },
  click: { role: isText, name: isText },
  text: { field: isText, kind: oneOf(FIELD_KINDS), value: isTextOrNull },
  file: {
    action: oneOf(FILE_ACTIONS),
    path: isText,
    to: (value) => value === undefined || isText(value),
  },
  undo: {},
  redo: {},
  secure_input: { on: isFlag },
  withheld: {},
  end: {},
};
const HEADER: { readonly [name: string]: Check } = {
  record: (value) => value === 1,
  recording_id: (value) => typeof value === "string" && isRecordingId(value),
  started_at: isTime,
  title: isTextOrNull,
  language: oneOf(LANGUAGES),
  inputs: (value) => Array.isArray(value) && value.every(isText),
};

/** It is the name of a file too. */
export const isRecordingId = (id: string): boolean => /^rec-[a-z0-9-]{1,64}$/.test(id);

/** One event in the form of the file, or null when it has another one. */
export function eventOf(value: JsonValue): RecordedEvent | null {
  const type = isMembers(value) ? value.type : undefined;
  if (typeof type !== "string" || !Object.hasOwn(MEMBERS, type)) return null;
  const members = MEMBERS[type as RecordedEvent["type"]];
  return fits(value, { type: isText, at: isTime, ...members }) ? (value as RecordedEvent) : null;
}

/** The first line of a recording, or null when it is none. */
export function headerOf(line: string | undefined): RecordingHeader | null {
  const value = jsonOf(line);
  return fits(value, HEADER) ? (value as unknown as RecordingHeader) : null;
}

export function readRecording(text: string): Recording {
  if (Buffer.byteLength(text) > MAX_BYTES) throw tooLong();
  const lines = text.split("\n");
  // The file ends with the end of a line. What stands behind the last one was not written to its end.
  const rest = lines.pop();
  const header = headerOf(lines[0]);
  if (header === null) throw wrongForm(1);
  if (lines.length - 1 > MAX_EVENTS) throw tooLong();
  const events = lines.slice(1).map((line, index) => {
    const event = eventOf(jsonOf(line));
    if (event === null) throw wrongForm(index + 2);
    return event;
  });
  return { header, events, isWhole: rest === "" && events.at(-1)?.type === "end" };
}

function jsonOf(line: string | undefined): JsonValue {
  try {
    return parseStrict(line ?? "");
  } catch {
    // intentionally ignored: a line that is no JSON has the wrong form, and its words are not repeated
    return null;
  }
}

const isMembers = (value: JsonValue): value is Members =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function fits(value: JsonValue, checks: { readonly [name: string]: Check }): boolean {
  if (!isMembers(value)) return false;
  const isKnown = Object.keys(value).every((name) => Object.hasOwn(checks, name));
  return isKnown && Object.entries(checks).every(([name, check]) => check(value[name]));
}

const wrongForm = (line: number) =>
  new RuntimeError("ERR_RECORD_FORM", `line ${line} of the recording has another form`);
export const tooLong = () =>
  new RuntimeError(
    "ERR_RECORD_TOO_LONG",
    `a recording has at most ${MAX_EVENTS} events and ${MAX_BYTES / 1024 / 1024} MiB`,
  );
