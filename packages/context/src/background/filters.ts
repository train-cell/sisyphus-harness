/**
 * Shorter outputs for the model (plan 8.4). The kernel shortens them, in the process that also counts tokens and has the limits:
 * the text of a command belongs to somebody else. Here is what the model reads around it, and what happens when there is no
 * short text: then the output is left to whoever cuts it, so the model always gets something.
 *
 * A filter that leaves out the wrong things shows itself: the model asks for the rest again and again. That is written into the
 * record of the run, as evidence against this filter.
 */
import type { PlannedCall, ToolHost, ToolOutcome } from "@harness/runtime";
import { codeOf } from "../errors.ts";
import { type EvidenceStore, handlesIn, PIECE_BYTES } from "../evidence/store.ts";
import type { ContextFlags } from "../flags.ts";

/** An output as the kernel gives it back (`harness_tokenizer::filters::Filtered`). */
export interface ShortOutput {
  /** What it is: `pytest`, `diff`, `text` when nobody knows it. */
  readonly format: string;
  readonly text: string;
  readonly is_whole: boolean;
  readonly lines: number;
  readonly shown: number;
  readonly left_out: readonly { readonly what: string; readonly count: number }[];
}

/** Asks the kernel for one stored output of a run, within so many bytes. */
export type FilterKernel = (params: {
  readonly run_id: string;
  readonly sha256: string;
  readonly room: number;
}) => Promise<unknown>;

/** What a run writes down about its filters. */
export type FilterRecord = {
  readonly phase: "filter_asked";
  readonly filter: string;
  /** How often the model wanted to see more of an output of this filter, and of how many outputs. */
  readonly asked: number;
  readonly outputs: number;
  /** The last one of them. */
  readonly evidence: string;
  readonly lines: number;
  readonly shown: number;
};

export interface OutputFiltersOptions {
  readonly kernel: FilterKernel;
  readonly runId: string;
  readonly flags: ContextFlags;
  readonly note: (text: string) => void;
  readonly record: (payload: FilterRecord) => Promise<unknown>;
}

/** An output below this is short enough for everybody. The filters leave it whole too. */
const WORTH = 2_000;
/** The first line has no more than this, and the filter gets the rest of the room. Its handle costs more than other letters. */
const LEAD = 400;
/** The smallest room that a filter takes. */
const LEAST_ROOM = 400;
const MOST_KINDS = 4;
/** After so many failures in a row the filters are off for this run. Each one costs time. */
const MOST_FAILURES = 3;
const UNKNOWN_METHOD = "ERR_UNKNOWN_METHOD";
/** What the kernel calls texts that were written over, or that stand in an order without an end (`filters::HIDDEN`). */
const HIDDEN = "texts that a terminal does not show";

interface Shown {
  readonly filter: string;
  readonly lines: number;
  readonly shown: number;
}

export class OutputFilters {
  readonly #options: OutputFiltersOptions;
  /** By the handle of the whole output. */
  readonly #shown = new Map<string, Shown>();
  readonly #asked = new Map<string, { times: number; readonly handles: Set<string> }>();
  #failures = 0;

  constructor(options: OutputFiltersOptions) {
    this.#options = options;
  }

  /** A stored output within `room` bytes. Null: there is no short text, and somebody else has to cut it. It never throws. */
  async shorten(
    { sha256, bytes }: { readonly sha256: string; readonly bytes: number },
    room: number,
  ): Promise<string | null> {
    if (bytes <= WORTH || room - LEAD < LEAST_ROOM || this.#failures >= MOST_FAILURES) return null;
    const { kernel, runId, flags } = this.#options;
    let short: ShortOutput | null;
    try {
      short = shortOutput(await kernel({ run_id: runId, sha256, room: room - LEAD }));
      if (short === null || Buffer.byteLength(short.text) > bytes)
        throw new Error("the kernel gave no short output");
    } catch (error) {
      this.#failed(error);
      return null;
    }
    this.#failures = 0;
    if (short.is_whole) return short.text;
    // The model can read all of it for the same price, but for what is hidden: whoever cuts it drops that and says nothing.
    const hides = short.left_out.some(({ what }) => what === HIDDEN);
    if (!hides && bytes <= room && Buffer.byteLength(short.text) + LEAD > bytes) return null;
    flags.fired("output_filters");
    const { format: filter, lines, shown } = short;
    const handle = `evidence://${sha256}`;
    this.#shown.set(handle, { filter, lines, shown });
    return `${leadOf(short, handle)}\n${short.text}`;
  }

  /** The model has read what a call names. An output from here among it says that the short one was not enough. */
  async hasRead(values: unknown): Promise<void> {
    if (this.#shown.size === 0) return;
    for (const evidence of handlesIn(JSON.stringify(values) ?? "")) {
      const known = this.#shown.get(evidence);
      if (known === undefined) continue;
      const asked = this.#asked.get(known.filter) ?? { times: 0, handles: new Set() };
      this.#asked.set(known.filter, asked);
      asked.times += 1;
      asked.handles.add(evidence);
      // Once is what the handle is for. After that only each doubling, because a long output is read page by page.
      if (asked.times < 2 || !Number.isInteger(Math.log2(asked.times))) continue;
      const counted = { asked: asked.times, outputs: asked.handles.size };
      try {
        await this.#options.record({ phase: "filter_asked", ...known, ...counted, evidence });
      } catch (error) {
        // The call has done its work. What is lost is a remark about a filter.
        this.#options.note(`a remark about a filter was not written: ${(error as Error).message}`);
      }
    }
  }

  #failed(error: unknown): void {
    const { note } = this.#options;
    if (codeOf(error) === UNKNOWN_METHOD) {
      this.#failures = MOST_FAILURES;
      note(
        "this kernel cannot shorten outputs, so of a long one its beginning and its end are shown",
      );
      return;
    }
    this.#failures += 1;
    if (this.#failures === 1)
      note(
        `an output could not be shortened (${(error as Error).message}), so its beginning and its end are shown`,
      );
    if (this.#failures === MOST_FAILURES)
      note(`no output is shortened any more in this run, after ${MOST_FAILURES} failures`);
  }
}

function shortOutput(value: unknown): ShortOutput | null {
  if (typeof value !== "object" || value === null) return null;
  const { format, text, is_whole, lines, shown, left_out } = value as Partial<ShortOutput>;
  // An output of which only empty lines are left says nothing, and nobody would see that something is missing.
  if (typeof format !== "string" || typeof text !== "string" || text.trim() === "") return null;
  if (typeof is_whole !== "boolean" || typeof lines !== "number" || typeof shown !== "number")
    return null;
  return Array.isArray(left_out) ? (value as ShortOutput) : null;
}

/** What the output is, what is missing, and where all of it is. */
function leadOf({ format, lines, shown, left_out }: ShortOutput, handle: string): string {
  const what = format === "text" ? "an unknown format" : format;
  const unit = format === "json" ? "values" : "lines";
  const kinds = left_out
    .slice(0, MOST_KINDS)
    .map(({ what: kind, count }) => `${count} ${kind.slice(0, 40)}`);
  if (left_out.length > MOST_KINDS) kinds.push("and more");
  const missing = kinds.length === 0 ? "" : ` Left out: ${kinds.join(", ")}.`;
  return `[${what}: ${shown} of ${lines} ${unit}.${missing} All of it: read ${handle}]`;
}

/** Sees which of the short outputs the model wants to read whole. It stands in front of every cache, because a repeat counts too. */
export function withFilterWatch(host: ToolHost, filters: OutputFilters): ToolHost {
  return around(host, async (call, signal) => {
    const outcome = await host.run(call, signal);
    if (outcome.ok) await filters.hasRead(call.values);
    return outcome;
  });
}

export interface FiltersHostOptions {
  readonly host: ToolHost;
  readonly filters: OutputFilters;
  readonly evidence: EvidenceStore;
  /** What the model reads of one output, at most. */
  readonly maxBytes: number;
}

/** The long outputs of tools that do not cut them themselves, for example those of a server. */
export function withFilters({ host, filters, evidence, maxBytes }: FiltersHostOptions): ToolHost {
  return around(host, async (call, signal) => {
    const outcome = await host.run(call, signal);
    const whole = outcome.text.toWellFormed();
    const bytes = Buffer.byteLength(whole);
    // A longer one would have several handles, and the kernel shortens what is behind one.
    if (bytes <= maxBytes || bytes > PIECE_BYTES) return outcome;
    const [handle] = await evidence.keep(call.contract.project.project_id, whole);
    const sha256 = handle?.slice("evidence://".length) ?? "";
    const text = await filters.shorten({ sha256, bytes }, maxBytes);
    if (text === null || handle === undefined) return outcome;
    return { ...outcome, text, facts: { outputBytes: bytes, handle, ...outcome.facts } };
  });
}

function around(
  host: ToolHost,
  run: (call: PlannedCall, signal: AbortSignal) => Promise<ToolOutcome>,
): ToolHost {
  return {
    tools: host.tools,
    plan: (call, signal) => host.plan(call, signal),
    run,
    ...(host.probe === undefined
      ? {}
      : { probe: (effect, signal) => host.probe?.(effect, signal) ?? Promise.resolve("unknown") }),
  };
}
