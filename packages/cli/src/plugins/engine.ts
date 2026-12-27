/** What the engine says about the plugins. The accounts and the rules are `python/harness_evolve/homeostasis`; nothing is counted here. */
import type { Invocation } from "../command.ts";
import { Interrupted, NotAvailable, Refused } from "../errors.ts";
import { askPython, refusalIn } from "../trials/python.ts";
import type { Numbers } from "./words.ts";

export interface Plugin {
  readonly organ_id: string;
  /** Null for a learned rule, and for files that nobody can read. */
  readonly kind: string | null;
  readonly state: string;
  readonly ring: string | null;
  readonly pinned: boolean;
  /** A run may be working with it. */
  readonly at_work: boolean;
  readonly action: string;
  readonly reason: string;
  readonly numbers: Numbers;
  readonly purpose: string;
}

export interface Reviewed {
  readonly switched_on: boolean;
  /** The kill switch lets evolution run. */
  readonly evolves: boolean;
  readonly automatic: boolean;
  readonly accounts: readonly Plugin[];
  readonly steps: readonly {
    readonly organ_id: string;
    readonly before: string;
    readonly after: string;
    readonly reason: string;
    readonly numbers: Numbers;
  }[];
  readonly proposals: readonly {
    readonly organ_id: string;
    readonly kind: string;
    readonly reason: string;
    readonly numbers: Numbers;
    readonly with_: readonly string[];
  }[];
  /** What could not be looked at. `error` is the code of whoever refused. */
  readonly problems: readonly {
    readonly code: string;
    readonly about: string;
    readonly error: string | null;
  }[];
}

export interface Moved {
  readonly organ_id: string;
  readonly before: string;
  readonly after: string;
}

/** The engine works on the same home, and its answer is one JSON value. */
export async function engineSays<T>(
  { io, kernel }: Pick<Invocation, "io" | "kernel">,
  ...words: string[]
): Promise<T> {
  // It finds a kernel that runs.
  await kernel.system();
  const args = ["-m", "harness_evolve", "homeostasis", ...words, "--app-home", kernel.appHome];
  const { code, out, err } = await askPython({ args, io });
  if (io.interrupted.aborted) throw new Interrupted("stopped");
  if (code === 0) return JSON.parse(out) as T;
  const refused = refusalIn("homeostasis", err);
  if (refused === null)
    throw new NotAvailable(`the review broke off: ${err.trim().split("\n").at(-1) ?? code}`);
  throw new Refused(refused.code, refused.words);
}
