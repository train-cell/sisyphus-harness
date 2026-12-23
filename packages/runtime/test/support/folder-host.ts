/**
 * Tools over a real folder: `read` and `edit`. Every write is also a line in a log, so that a write that happened twice
 * shows, whoever made it.
 */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalSha256 } from "@harness/protocol";
import { RuntimeError } from "../../src/errors.ts";
import type { EffectRef } from "../../src/kernel/run-store.ts";
import type {
  PlannedCall,
  ToolCall,
  ToolHost,
  ToolOutcome,
  ToolPlan,
} from "../../src/loop/ports.ts";
import { EDIT, READ } from "./task.ts";

/** Around a write, or before a look at an effect. */
export type Point = "before" | "after" | "look";

export class FolderHost implements ToolHost {
  readonly tools = [READ, EDIT];
  readonly #folder: string;
  readonly #log: string;
  readonly #at: (point: Point, signal: AbortSignal) => Promise<void>;

  /** `at` is called around each write and before each look. A test stops or holds the worker there. */
  constructor(
    folder: string,
    log: string,
    at: (point: Point, signal: AbortSignal) => Promise<void> = async () => {},
  ) {
    this.#folder = folder;
    this.#log = log;
    this.#at = at;
  }

  async plan(call: ToolCall): Promise<ToolPlan> {
    const target = String(call.values.path);
    const effect = {
      kind: "file_write",
      target,
      after_sha256: canonicalSha256(call.values.text ?? ""),
    };
    return { summary: `${call.tool.name} ${target}`, effects: call.tool.changes ? [effect] : [] };
  }

  async run(call: PlannedCall, signal: AbortSignal): Promise<ToolOutcome> {
    const name = String(call.values.path);
    if (!call.tool.changes) return { ok: true, text: this.#read(name) };
    await this.#at("before", signal);
    signal.throwIfAborted();
    writeFileSync(join(this.#folder, name), String(call.values.text));
    appendFileSync(this.#log, `write ${name} by ${process.pid}\n`);
    await this.#at("after", signal);
    return { ok: true, text: `wrote ${name}` };
  }

  async probe(effect: EffectRef, signal: AbortSignal): Promise<"applied" | "not_applied"> {
    await this.#at("look", signal);
    try {
      const now = canonicalSha256(this.#read(effect.target));
      return now === effect.expected_after_sha256 ? "applied" : "not_applied";
    } catch {
      // No file: the write did not happen.
      return "not_applied";
    }
  }

  #read(name: string): string {
    try {
      return readFileSync(join(this.#folder, name), "utf8");
    } catch {
      throw new RuntimeError("ERR_FILE_MISSING", `there is no file ${name}`);
    }
  }
}
