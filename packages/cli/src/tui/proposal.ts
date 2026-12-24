/**
 * What a question about a file would write. The question itself has only the name of the file, and the answer of the model in the record
 * of the run has the words. The change is worked out in the same way as the tool does it, and nothing is written.
 */
import { KernelEvidence } from "@harness/context";
import { isPrivateFile } from "@harness/importers";
import type { KernelClient } from "@harness/protocol";
import { lineNumbers, type Place, placeOf, readTextFile } from "@harness/tools";
import type { RunEvent } from "../show/events.ts";
import { everySign } from "../show/signs.ts";
import { compared, type FileChange } from "./changes.ts";

export interface ProposalOf {
  readonly root: string;
  /** An empty folder that only this program can read. */
  readonly keep: string;
  readonly tool: string;
  /** The real places that the question names. */
  readonly paths: readonly string[];
  /** The parts of the last answer of the model. */
  readonly calls: readonly unknown[];
  /** The IDs of the calls that have a result. */
  readonly done: ReadonlySet<string>;
}

export interface Proposal {
  readonly change: FileChange | null;
  /** The words of the call, when they cannot be shown as lines. Both null: the record says nothing about it. */
  readonly text: string | null;
}

interface Call {
  readonly type: string;
  readonly id: string;
  readonly name: string;
  readonly arguments: { readonly [name: string]: unknown };
}

export async function proposed(given: ProposalOf): Promise<Proposal> {
  const { root, keep, tool, paths, done } = given;
  for (const call of (given.calls as readonly Call[]).filter(isCall)) {
    if (call.name !== tool || done.has(call.id)) continue;
    // intentionally ignored: a path that is none belongs to another call than the one that is asked about
    const place = await placeOf(root, String(call.arguments.path ?? "")).catch(() => null);
    if (place === null || !paths.includes(place.absolute)) continue;
    // The lines around a change could be keys of the person. The words of the call are the ones of the model.
    const isPrivate = isPrivateFile(place.relative);
    // intentionally ignored: what cannot be shown as lines is shown in the words of the call
    const lines = isPrivate ? null : changeOf(tool, place, call.arguments, keep).catch(() => null);
    const change = await lines;
    const text = change === null ? everySign(JSON.stringify(call.arguments, null, 2)) : null;
    return { change, text };
  }
  return { change: null, text: null };
}

const isCall = (part: Partial<Call>): part is Call =>
  part.type === "toolCall" && typeof part.arguments === "object" && part.arguments !== null;

/** Null, or an error: this edit has another form, or it does not fit to the file any more. */
async function changeOf(
  tool: string,
  place: Place,
  values: Call["arguments"],
  keep: string,
): Promise<FileChange | null> {
  const file = await readTextFile(place);
  if (tool === "write" && typeof values.text === "string")
    return compared(keep, place.relative, file?.text ?? null, values.text);
  if (tool !== "edit" || file === null || !Array.isArray(values.edits)) return null;
  const { text } = lineNumbers.apply(file, values as Parameters<typeof lineNumbers.apply>[1]);
  return compared(keep, place.relative, file.text, text);
}

/** The last answer of the model in the record of a run, and which of its calls are over. */
export class LastAnswer {
  #seq = 0;
  #handles: readonly string[] = [];
  #done = new Set<string>();

  take({ run_seq, event_type, payload: given }: RunEvent): void {
    if (run_seq <= this.#seq) return;
    this.#seq = run_seq;
    const payload = given as { phase?: unknown; message?: unknown; call_id?: unknown };
    if (event_type === "tool_result" && typeof payload.call_id === "string")
      this.#done.add(payload.call_id);
    if (event_type !== "status" || payload.phase !== "answer") return;
    this.#handles = Array.isArray(payload.message) ? payload.message.map(String) : [];
    this.#done = new Set();
  }

  /** The screen may be behind the record, so what is missing is read first. */
  async proposal(
    system: Pick<KernelClient, "call">,
    run: { readonly runId: string; readonly projectId: string },
    about: Omit<ProposalOf, "calls" | "done">,
  ): Promise<Proposal> {
    for (let isAll = false; !isAll; ) {
      const params = { run_id: run.runId, after_seq: this.#seq, limit: 500 };
      const { events, head_seq } = await system.call("run.events", params);
      for (const event of events) this.take(event);
      isAll = events.length === 0 || this.#seq >= head_seq;
    }
    if (this.#handles.length === 0) return { change: null, text: null };
    const text = await new KernelEvidence(system).read(run.projectId, this.#handles);
    const { content } = JSON.parse(text) as { content?: unknown };
    const calls = Array.isArray(content) ? content : [];
    return proposed({ ...about, calls, done: this.#done });
  }
}
