/**
 * What a join of a part changes in the folder of the task's lead, written into the record of the lead (plan 7.6, "File snapshots").
 * A join is the moment in which a part that a worker has made comes into the folder. The state of each file before it is kept
 * before the folder is touched, and the state after it is named before the checks of the part can change anything. So a rewind of
 * the lead takes the join back, also when the program was killed in the middle of it: the begin without an end is a change that was
 * cut off, and `FileLog` reads it as the change that it is.
 */
import { randomUUID } from "node:crypto";
import type { RunStore } from "../kernel/run-store.ts";
import { type Announced, BEGIN, END, type FileChange, partsOf } from "./file-log.ts";
import { isSame, look, type MaybeFile } from "./files.ts";
import { keptOf } from "./snapshots.ts";

/**
 * A join gets no turn of its own: the lead asks no model, so it has no turn to rewind to. Its events say turn 0, so that `rewind`
 * takes a join back when the whole task is undone, and not when a turn of it is.
 */
const JOIN_TURN = 0;
const SUMMARY = "a part of the task comes into the folder";

export interface JoinMark {
  /** The part is in the folder now. The record says what each file will be. */
  begin(): Promise<void>;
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

  /** Before a part is tried in the folder: the state of each of these files now, with its content kept. */
  async before(paths: readonly string[]): Promise<JoinMark> {
    const callId = `join-${randomUUID()}`;
    const befores = new Map<string, MaybeFile>();
    for (const path of paths) {
      befores.set(path, await keptOf(this.#record, await look(this.#root, path)));
    }
    return {
      begin: async () => {
        const files: Announced[] = [];
        for (const [path, before] of befores) {
          const after = (await look(this.#root, path))?.state.sha256 ?? null;
          files.push({ path, before, after_sha256: after });
        }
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
      },
      end: async () => {
        const changes: FileChange[] = [];
        for (const [path, was] of befores) {
          const after = await keptOf(this.#record, await look(this.#root, path));
          if (!isSame(was, after)) changes.push({ path, before: was, after });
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
      },
    };
  }
}
