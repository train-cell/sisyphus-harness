/**
 * What the kernel says about the code of a project (plan §7.5): lines with anchors, edits by anchors, who uses what, and the
 * language servers that the owner has set up. The kernel judges every question and asks programs in its sandbox. Nothing here
 * changes a file.
 */
import { type JsonValue, KernelClient, type MethodResults } from "@harness/protocol";
import type { RunGrant } from "@harness/runtime";
import { asTool, type KernelLine, type Line, lineTo } from "../kernel/line.ts";

export type AnchoredLines = MethodResults["codeidx.read"];
export type PatchProposal = MethodResults["codeidx.propose_patch"];
export type CodeImpact = MethodResults["codeidx.impact"];
export type CodeFound = MethodResults["codeidx.search"];
export type CodeChanges = MethodResults["codeidx.changes"];

/** What a question about users is about. */
export interface ImpactQuestion {
  readonly paths?: readonly string[];
  readonly symbols?: readonly string[];
  /** What these files had before a change. Whoever used something that the change took away is found only by it. */
  readonly before?: readonly { readonly path: string; readonly text: string }[];
}

export type { Line };

export interface CodeAccess {
  read(path: string, from: number, count: number, signal: AbortSignal): Promise<AnchoredLines>;
  propose(
    path: string,
    base: string,
    edits: readonly JsonValue[],
    signal: AbortSignal,
  ): Promise<PatchProposal>;
  impact(about: ImpactQuestion, hops: number, signal: AbortSignal): Promise<CodeImpact>;
  search(text: string, limit: number, signal: AbortSignal): Promise<CodeFound>;
  /** Which files are different since the answer with this mark. */
  changes(since: string | null, signal: AbortSignal): Promise<CodeChanges>;
  /** Starts the language server for a language. Refused where the owner has set up none or does not trust the project. */
  openServer(language: string): Promise<Line>;
}

export interface KernelCodeOptions {
  readonly appHome: string;
  readonly run: RunGrant["run"];
}

/** Longer than the kernel waits for its code program, which reads a large project at the first question. */
const QUESTION_MS = 130_000;

export class KernelCode implements CodeAccess {
  readonly #options: KernelCodeOptions;
  readonly #questions: KernelClient;
  readonly #lines = new Set<KernelLine>();

  private constructor(options: KernelCodeOptions, questions: KernelClient) {
    this.#options = options;
    this.#questions = questions;
  }

  static async connect(options: KernelCodeOptions): Promise<KernelCode> {
    const { appHome } = options;
    return new KernelCode(options, await KernelClient.connect({ appHome, as: "system" }));
  }

  /** The programs end with the run in the kernel, or a while after nobody has asked them anything. */
  close(): void {
    this.#questions.close();
    for (const line of this.#lines) line.drop();
    this.#lines.clear();
  }

  read(path: string, from: number, count: number, signal: AbortSignal): Promise<AnchoredLines> {
    const { run_id } = this.#options.run;
    const options = { deadlineMs: QUESTION_MS, signal };
    return asTool(this.#questions.call("codeidx.read", { run_id, path, from, count }, options));
  }

  propose(
    path: string,
    base_sha256: string,
    edits: readonly JsonValue[],
    signal: AbortSignal,
  ): Promise<PatchProposal> {
    const { run_id } = this.#options.run;
    const params = { run_id, path, base_sha256, edits: [...edits] };
    const options = { deadlineMs: QUESTION_MS, signal };
    return asTool(this.#questions.call("codeidx.propose_patch", params, options));
  }

  impact(about: ImpactQuestion, hops: number, signal: AbortSignal): Promise<CodeImpact> {
    const { run_id } = this.#options.run;
    const { paths = [], symbols = [], before = [] } = about;
    const params = {
      ...{ run_id, paths: [...paths], symbols: [...symbols], hops },
      ...(before.length === 0 ? {} : { before: [...before] }),
    };
    const options = { deadlineMs: QUESTION_MS, signal };
    return asTool(this.#questions.call("codeidx.impact", params, options));
  }

  search(text: string, limit: number, signal: AbortSignal): Promise<CodeFound> {
    const { run_id } = this.#options.run;
    const options = { deadlineMs: QUESTION_MS, signal };
    return asTool(this.#questions.call("codeidx.search", { run_id, text, limit }, options));
  }

  changes(since: string | null, signal: AbortSignal): Promise<CodeChanges> {
    const { run_id } = this.#options.run;
    const params = { run_id, ...(since === null ? {} : { since }) };
    const options = { deadlineMs: QUESTION_MS, signal };
    return asTool(this.#questions.call("codeidx.changes", params, options));
  }

  async openServer(language: string): Promise<Line> {
    const { appHome, run } = this.#options;
    const { run_id } = run;
    const line = await lineTo({
      ...{ appHome, runId: run_id, speaker: this.#questions },
      begin: (speaker) => speaker.call("codeidx.open_server", { run_id, language }),
    });
    this.#lines.add(line);
    return line;
  }
}
