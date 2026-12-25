/**
 * What the harness did to files, as events of its runs (plan 7.6 "File snapshots"). The content is in the blob store, and the events
 * name its handles themselves, so it stays as long as the run does.
 *
 * `files_begin` is written before a change and `files_end` after it. A begin without an end is a change that was cut off.
 */
import type { JsonRecord, RunEvent } from "../kernel/run-store.ts";
import { type FileState, isSame, type MaybeFile } from "./files.ts";

export const BEGIN = "files_begin";
export const END = "files_end";

/** The most entries of a change that one event holds, and the most JSON of them. The kernel takes no payload above 64 KiB. */
const PART_ENTRIES = 200;
const PART_BYTES = 48 * 1024;

/**
 * The parts of the entries of a begin or an end, in order: at most 200 entries and 48 KiB of JSON in one part. An entry that is bigger
 * than that goes alone. There is always a part, even for no entry. Each part is one event, and all of them have the same call_id.
 */
export function partsOf<T>(items: readonly T[]): T[][] {
  const parts: T[][] = [];
  let current: T[] = [];
  let bytes = 0;
  for (const item of items) {
    const size = Buffer.byteLength(JSON.stringify(item));
    if (current.length > 0 && (current.length >= PART_ENTRIES || bytes + size > PART_BYTES)) {
      parts.push(current);
      current = [];
      bytes = 0;
    }
    current.push(item);
    bytes += size;
  }
  parts.push(current);
  return parts;
}

/** A file that is about to change, by a call that says which files it changes. */
export interface Announced {
  readonly path: string;
  readonly before: MaybeFile;
  /** The digest that it will have, or null when it goes away. */
  readonly after_sha256: string | null;
}

export interface FileChange {
  readonly path: string;
  readonly before: MaybeFile;
  readonly after: MaybeFile;
}

export interface Begin extends JsonRecord {
  readonly phase: typeof BEGIN;
  readonly turn: number;
  readonly call_id: string;
  readonly summary: string;
  /** Null for a command, which does not say what it will change. */
  readonly files: readonly Announced[] | null;
  /** False when the project has too many files to look at. Then nobody knows what the command changed. */
  readonly covered: boolean;
  /** More parts of the same call follow in the next event, with the rest of the files. */
  readonly more?: boolean;
}

export interface End extends JsonRecord {
  readonly phase: typeof END;
  readonly turn: number;
  readonly call_id: string;
  readonly changes: readonly FileChange[];
  /** More of the same call follow in the next event. */
  readonly more: boolean;
}

/** A call whose changes are not known: it was cut off, or the project was too large to look at. */
export interface Unknown {
  readonly run_id: string;
  readonly call_id: string;
  readonly summary: string;
  readonly reason: "cut" | "large";
}

/** A change in the order of time. One that was cut off has no `after`, only what it was going to be. */
type Step = { readonly path: string; readonly before: MaybeFile } & (
  | { readonly after: MaybeFile }
  | { readonly expected: string | null }
);

export class FileLog {
  readonly #steps: Step[] = [];
  readonly unknown: Unknown[] = [];

  /** Adds the events of one run, or of its end. Runs are added in the order in which they worked. */
  add(runId: string, events: readonly RunEvent[]): void {
    const steps: Step[] = [];
    // Each begin with the number of changes that were done before it.
    const open = new Map<string, { readonly begin: Begin; readonly at: number }>();
    for (const event of events) {
      const payload = event.payload as unknown as Begin | End;
      if (payload.phase === BEGIN) {
        const prior = open.get(payload.call_id);
        const begin = joinBegin(prior?.begin, payload);
        open.set(payload.call_id, { begin, at: prior?.at ?? steps.length });
      }
      if (payload.phase !== END) continue;
      steps.push(...payload.changes);
      if (!payload.more) open.delete(payload.call_id);
    }
    // One that was cut off stands where it began: whoever went on with the run has worked after it. From the last one to the first, so that
    // the places of the others stay right.
    for (const { begin, at } of [...open.values()].toReversed()) {
      const cut = (begin.files ?? []).map(({ path, before, after_sha256: expected }) => ({
        ...{ path, before, expected },
      }));
      steps.splice(at, 0, ...cut);
    }
    this.#steps.push(...steps);
    for (const { begin } of open.values()) {
      const { call_id, summary, files, covered } = begin;
      if (files === null)
        this.unknown.push({ run_id: runId, call_id, summary, reason: covered ? "cut" : "large" });
    }
  }

  get paths(): readonly string[] {
    return [...new Set(this.#steps.map(({ path }) => path))];
  }

  /**
   * What has to become of a file so that it is as it was before the first of these changes. `now` is what it is. Somebody else changed
   * it when it is not what the harness left, now or before one of the later changes.
   */
  wayBack(path: string, now: MaybeFile): { readonly to: MaybeFile } | "nothing" | "foreign" {
    const steps = this.#steps.filter((step) => step.path === path);
    const [first] = steps;
    if (first === undefined || isSame(now, first.before)) return "nothing";
    let known = first.before;
    for (const [index, step] of steps.entries()) {
      if (!isSame(step.before, known)) return "foreign";
      if ("after" in step) known = step.after;
      else {
        const next = steps[index + 1]?.before;
        const seen = next === undefined ? now : next;
        // It was cut off, so what came next says whether it happened.
        if ((seen?.sha256 ?? null) === step.expected) known = seen;
      }
    }
    return isSame(now, known) ? { to: first.before } : "foreign";
  }
}

/** A state without the handles, for a comparison by eye and for the preview of a person. */
export const nameOf = (state: MaybeFile): string =>
  state === null ? "no file" : `${state.kind} ${state.sha256.slice(0, 12)}`;

export type { FileState };

/** The parts of one begin, joined: the files of each part, in their order. */
function joinBegin(prior: Begin | undefined, part: Begin): Begin {
  if (prior === undefined) return part;
  const files =
    prior.files === null && part.files === null
      ? null
      : [...(prior.files ?? []), ...(part.files ?? [])];
  return { ...part, files };
}
