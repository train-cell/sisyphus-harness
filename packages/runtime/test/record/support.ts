/** Recorded events for the tests. A file with recorded events is the only source: nothing here looks at a screen. */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { RecordedEvent, RecordingHeader } from "../../src/record/events.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = join(HERE, "../../../..");
export const recorded = (name: string): string => join(HERE, "recordings", `${name}.jsonl`);
export const textOf = (name: string): string => readFileSync(recorded(name), "utf8");

/** The memory program has the rules for skills, and it is asked, not copied. */
export const python = {
  command: join(ROOT, ".venv/bin/python"),
  args: [],
  cwd: join(ROOT, "python"),
};

export const START = Date.parse("2026-03-02T10:00:00.000Z");
export const HEADER: RecordingHeader = {
  record: 1,
  recording_id: "rec-test",
  started_at: new Date(START).toISOString(),
  title: "Test the thing",
  language: "en",
  inputs: [],
};

type Bare<T> = T extends unknown ? Omit<T, "at"> & { readonly after?: number } : never;
/** An event without its time. `after` are the milliseconds since the one before; two seconds when nothing is said. */
export type Told = Bare<RecordedEvent>;

export function events(...told: Told[]): RecordedEvent[] {
  let now = START;
  return told.map(({ after = 2_000, ...event }) => {
    now += after;
    return { ...event, at: new Date(now).toISOString() } as RecordedEvent;
  });
}

export const inApp = (name: string, title: string | null, id = `com.example.${name}`): Told[] => [
  { type: "app", id, name },
  { type: "window", title, private: null, after: 0 },
];
export const click = (name: string, role = "button", after = 2_000): Told => ({
  type: "click",
  role,
  name,
  after,
});
export const typed = (field: string, value: string | null = null): Told => ({
  type: "text",
  field,
  kind: "text",
  value,
});
export const END: Told = { type: "end" };

export const fileOf = (header: RecordingHeader, all: readonly RecordedEvent[]): string =>
  `${[header, ...all].map((line) => JSON.stringify(line)).join("\n")}\n`;
