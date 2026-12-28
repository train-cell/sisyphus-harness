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
  /** `look` changes nothing. `other` is neither a command nor a file. `check` is a required check at the end. */
  readonly kind: "command" | "write" | "look" | "other" | "check";
  readonly tool: string;
  /** The command, the path of the file, or the ID of the check. */
  readonly target: string;
  /** What was written into the file. */
  readonly text: string;
  /** The old text that an edit named as its place. What stands in it too was there before, and nobody wrote it now. */
  readonly old?: string;
  readonly ok: boolean;
  /** The code of a failure. */
  readonly code?: string;
  /** Refused only because nobody could say yes. The model chose the command, so `uses` and `didWork` count it (D47). */
  readonly unasked?: true;
  /** The person was asked and said no. The model chose it, and it was never done. */
  readonly refused?: true;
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
