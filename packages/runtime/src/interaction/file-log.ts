/**
 * What the harness did to files, as events of its runs (plan 7.6 "File snapshots"). The content is in the blob store, and the events
 * name its handles themselves, so it stays as long as the run does.
 *
 * `files_begin` is written before a change and `files_end` after it. A begin without an end is a change that was cut off.
 */
import type { JsonRecord, RunEvent } from "../kernel/run-store.ts";
import { type FileState, isSame, type MaybeFile } from "./files.ts";
import type { KeyOf } from "./spelling.ts";

export const BEGIN = "files_begin";
export const END = "files_end";

/** Whether an event tells of files, by its payload. */
export const isOfFiles = (payload: unknown): boolean => {
  const { phase } = payload as { readonly phase?: unknown };
  return phase === BEGIN || phase === END;
};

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
  /** False when the project, a repository in it or the command itself has too many files to look at. Then nobody knows all that it changed. */
  readonly covered: boolean;
  /** The command goes on as a job when its call has ended. Such a begin never gets an end. */
  readonly background?: boolean;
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

/** A call whose changes are not known: it was cut off, the project or the command had too many files to look at, or it was a job in the background. */
export interface Unknown {
  readonly run_id: string;
  readonly call_id: string;
  readonly summary: string;
  readonly reason: "cut" | "large" | "background";
}

/** A change in the order of time. One that was cut off has no `after`, only what it was going to be. */
type Step = { readonly path: string; readonly before: MaybeFile } & (
  | { readonly after: MaybeFile }
  | { readonly expected: string | null }
);

export class FileLog {
  /** The steps of each file, by the key of its path: a disk can take two spellings for one file. */
  readonly #files = new Map<string, Step[]>();
  readonly #keyOf: KeyOf;
  readonly unknown: Unknown[] = [];
  /** The files of the changes that were cut off and had named them. */
  readonly cut: { readonly call_id: string; readonly path: string }[] = [];

  constructor(keyOf: KeyOf = (path) => path) {
    this.#keyOf = keyOf;
  }

  /** Adds the events of one run, or of its end. Runs are added in the order in which they worked. */
  add(runId: string, events: readonly Pick<RunEvent, "payload">[]): void {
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
      const isLarge = open.get(payload.call_id)?.begin.covered === false;
      // What was seen of it stands above. The rest stays unknown, so this begin stays open.
      if (!payload.more && !isLarge) open.delete(payload.call_id);
    }
    // One that was cut off stands where it began: whoever went on with the run has worked after it. From the last one to the first, so that
    // the places of the others stay right.
    for (const { begin, at } of [...open.values()].toReversed()) {
      const cut = (begin.files ?? []).map(({ path, before, after_sha256: expected }) => ({
        ...{ path, before, expected },
      }));
      steps.splice(at, 0, ...cut);
    }
    for (const step of steps) this.#push(step);
    for (const { begin } of open.values()) {
      const { call_id, summary, files, covered, background } = begin;
      if (files !== null) {
        this.cut.push(...files.map(({ path }) => ({ call_id, path })));
        continue;
      }
      const reason = background === true ? "background" : covered ? "cut" : "large";
      this.unknown.push({ run_id: runId, call_id, summary, reason });
    }
  }

  #push(step: Step): void {
    const key = this.#keyOf(step.path);
    const steps = this.#files.get(key) ?? [];
    this.#files.set(key, steps);
    // Git can list one file under both of its spellings, and then each change of it is there twice.
    const last = steps.at(-1);
    const isTwice =
      last !== undefined &&
      last.path !== step.path &&
      isSame(last.before, step.before) &&
      ("after" in last && "after" in step ? isSame(last.after, step.after) : false);
    if (!isTwice) steps.push(step);
  }

  /** Each file once, under the first name that it had. */
  get paths(): readonly string[] {
    return [...this.#files.values()].flatMap(([first]) => first?.path ?? []);
  }

  /** Whether the harness has seen this file under more than one name. */
  hasNames(path: string): boolean {
    const steps = this.#files.get(this.#keyOf(path)) ?? [];
    return steps.some((step) => step.path.normalize("NFC") !== path.normalize("NFC"));
  }

  /**
   * What has to become of a file so that it is as it was before the first of these changes. `now` is what it is. Somebody else changed
   * it when it is not what the harness left, now or before one of the later changes. `left` is `now` with the handles of its content, as
   * far as the harness has kept it.
   */
  wayBack(
    path: string,
    now: MaybeFile,
  ): { readonly to: MaybeFile; readonly left: MaybeFile } | "nothing" | "foreign" {
    const steps = this.#files.get(this.#keyOf(path)) ?? [];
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
    return isSame(now, known) ? { to: first.before, left: known } : "foreign";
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
