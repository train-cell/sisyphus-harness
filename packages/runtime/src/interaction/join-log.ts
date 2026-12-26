/**
 * What a join of a part changes in the folder of the task's lead, written into the record of the lead (plan 7.6, "File snapshots").
 * The state of each file before the join and the one that it will have are in the record before the folder changes. So a rewind of the lead
 * takes the join back, also when the program was killed in the middle of it: a begin without an end is a change that was cut off, and
 * `FileLog` finds in the files whether it happened.
 */
import { randomUUID } from "node:crypto";
import type { RunStore } from "../kernel/run-store.ts";
import { type Announced, BEGIN, END, type FileChange, partsOf } from "./file-log.ts";
import { isSame, look, type MaybeFile } from "./files.ts";
import { keptOf } from "./snapshots.ts";

/** The lead of parts asks no model, so it has no turns: no turn of it can be undone, only all of it. */
export const JOIN_TURN = 0;
const SUMMARY = "a part of the task comes into the folder";

export interface JoinMark {
  /** The part is in the folder now, and nothing else has been written there yet. */
  arrived(): Promise<void>;
  /** The join is over. The record says what each file is now. */
  end(): Promise<void>;
}

export class JoinLog {
  readonly #record: Pick<RunStore, "append" | "keep">;
  readonly #root: string;

  /** `root` is the folder of the lead. `record` is the lead's own run. */
  constructor(record: Pick<RunStore, "append" | "keep">, root: string) {
    this.#record = record;
    this.#root = root;
  }

  /** Before a part comes into the folder. `copy` is where its worker has worked: what the files are there, they will be here. */
  async beforeJoin(paths: readonly string[], copy: string): Promise<JoinMark> {
    const callId = `join-${randomUUID()}`;
    const was: Announced[] = [];
    for (const path of paths) {
      const before = await keptOf(this.#record, await look(this.#root, path));
      was.push({ path, before, after_sha256: await digestIn(copy, path) });
    }
    await this.#announce(callId, was);
    return { arrived: () => this.#arrived(callId, was), end: () => this.#end(callId, was) };
  }

  /** A file that another part has changed too is a mixture now. It is announced once more, as what it is. */
  async #arrived(callId: string, was: readonly Announced[]): Promise<void> {
    const others: Announced[] = [];
    for (const one of was) {
      const after_sha256 = await digestIn(this.#root, one.path);
      if (after_sha256 !== one.after_sha256) others.push({ ...one, after_sha256 });
    }
    if (others.length > 0) await this.#announce(callId, others);
  }

  async #announce(callId: string, files: readonly Announced[]): Promise<void> {
    const parts = partsOf(files);
    for (const [index, part] of parts.entries()) {
      await this.#record.append({
        type: "status",
        payload: {
          phase: BEGIN,
          turn: JOIN_TURN,
          call_id: callId,
          summary: SUMMARY,
          files: part,
          covered: true,
          more: index < parts.length - 1,
        },
      });
    }
  }

  async #end(callId: string, was: readonly Announced[]): Promise<void> {
    const changes: FileChange[] = [];
    for (const { path, before } of was) {
      const after: MaybeFile = await keptOf(this.#record, await look(this.#root, path));
      if (!isSame(before, after)) changes.push({ path, before, after });
    }
    const parts = partsOf(changes);
    for (const [index, part] of parts.entries()) {
      await this.#record.append({
        type: "status",
        payload: {
          phase: END,
          turn: JOIN_TURN,
          call_id: callId,
          changes: part,
          more: index < parts.length - 1,
        },
      });
    }
  }
}

const digestIn = async (root: string, path: string): Promise<string | null> =>
  (await look(root, path))?.state.sha256 ?? null;
