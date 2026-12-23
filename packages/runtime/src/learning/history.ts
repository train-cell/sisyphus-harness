/**
 * What happened, as the learning reads it: one round for each time that a person wrote something, with what the harness
 * did after it. Only `said` is the word of a person. Everything else is what the harness did itself.
 */

/** Where the words of a round stand in the record. */
export interface Source {
  readonly session: string;
  readonly turn: number;
  /** The entry of the session, or null when the record has none. */
  readonly entry: string | null;
}

/** One thing that the harness did with a tool. The output of the tool is not here, and nothing is learned from it. */
export interface Act {
  /** `look` changes nothing. `other` is a tool that is neither a command nor a file. */
  readonly kind: "command" | "write" | "look" | "other";
  readonly tool: string;
  /** The command, or the path of the file. */
  readonly target: string;
  /** What was written into the file. */
  readonly text: string;
  readonly ok: boolean;
  /** The code of a failure. */
  readonly code?: string;
  readonly turn: number;
}

export interface Round {
  readonly run_id: string;
  readonly said: string;
  readonly source: Source;
  readonly acts: readonly Act[];
  readonly answer: string;
  /** Files whose change the person took back afterwards. */
  readonly undone: readonly string[];
  /** Tools and checks that failed. */
  readonly failures: number;
  /** True when at least one required check decided that the work is done. */
  readonly checked: boolean;
  /** The state of the run, for example `succeeded`. */
  readonly ended: string;
}
