/**
 * What the kernel says about the code of a project (plan §7.5): lines with anchors, edits by anchors, who uses what, and the
 * language servers that the owner has set up. The kernel judges every question and asks programs in its sandbox. Nothing here
 * changes a file.
 */
import { type JsonValue, KernelClient, KernelError, type MethodResults } from "@harness/protocol";
import type { RunGrant } from "@harness/runtime";
import { ToolError } from "../errors.ts";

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

/** The two directions of a program that talks. */
export interface Line {
  send(bytes: Buffer): Promise<void>;
  /** What it has said, which can be nothing for a while. `why` is there when nothing more will come. */
  receive(): Promise<{ readonly bytes: Buffer; readonly why: string | null }>;
  /** Ends the program. */
  close(): Promise<void>;
}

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
const LISTEN_MS = 25_000;
/** One request carries so many bytes. */
const PIECE_BYTES = 256 << 10;

export class KernelCode implements CodeAccess {
  readonly #options: KernelCodeOptions;
  readonly #questions: KernelClient;
  readonly #lines = new Set<KernelClient>();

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
    for (const line of this.#lines) line.close();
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
    // A connection gives one answer after the other. The one that listens is busy all the time.
    const listener = await KernelClient.connect({ appHome, as: "system" });
    this.#lines.add(listener);
    const drop = () => {
      listener.close();
      this.#lines.delete(listener);
    };
    try {
      const { server_id } = await asTool(
        this.#questions.call("codeidx.open_server", { run_id, language }),
      );
      const about = { run_id, server_id };
      return {
        send: async (bytes) => {
          for (let at = 0; at < bytes.length; at += PIECE_BYTES) {
            const send_hex = bytes.subarray(at, at + PIECE_BYTES).toString("hex");
            await asTool(this.#questions.call("codeidx.talk_server", { ...about, send_hex }));
          }
        },
        receive: async () => {
          const params = { ...about, wait_ms: LISTEN_MS };
          const options = { deadlineMs: LISTEN_MS + 15_000 };
          const said = await asTool(listener.call("codeidx.talk_server", params, options));
          const why = said.has_ended ? (said.why ?? "it has ended") : null;
          if (why !== null) drop();
          return { bytes: Buffer.from(said.data_hex, "hex"), why };
        },
        close: async () => {
          await asTool(this.#questions.call("codeidx.talk_server", { ...about, stop: true }));
        },
      };
    } catch (error) {
      drop();
      throw error;
    }
  }
}

/** The refusal of the kernel as the error of a tool. No question here changes anything. */
async function asTool<T>(answer: Promise<T>): Promise<T> {
  try {
    return await answer;
  } catch (error) {
    if (!(error instanceof KernelError)) throw error;
    const { text } = error.details;
    throw new ToolError(error.code, typeof text === "string" ? text : error.message, "none");
  }
}
