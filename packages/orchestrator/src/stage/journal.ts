/**
 * What a join of a part changes in the folder of the lead, as the record of the lead keeps it (plan 7.6, "File snapshots"). The
 * record needs the state of the files before the join, and the state that they will have after it, so that a rewind can take the
 * join back even when the program was killed in the middle of it. The runtime writes it; this file only says what the crew needs.
 */

/** One join: the state of the files before it, from `before`. The mark keeps it until the join is over. */
export interface JoinMark {
  /** The part is in the folder now, and nothing else has been written there yet. */
  begin(): Promise<void>;
  /** The join is over, however it ended: the folder is what it is now. */
  end(): Promise<void>;
}

export interface JoinJournal {
  /** Before a part is tried in the folder: the state of each of these files, as it is now. */
  before(paths: readonly string[]): Promise<JoinMark>;
}
