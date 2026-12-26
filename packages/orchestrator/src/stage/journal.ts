/**
 * What a join of a part changes in the folder of the lead, as the record of the lead keeps it (plan 7.6, "File snapshots"). The record
 * needs the state of the files before the join and the state that they will have after it, before the folder changes, so that a rewind can
 * take the join back also when the program was killed in the middle of it. The runtime writes it; this file only says what the crew needs.
 */

/** One join that the record knows. */
export interface JoinMark {
  /** The part is in the folder now, and nothing else has been written there yet. */
  arrived(): Promise<void>;
  /** The join is over, however it ended: the folder is what it is now. */
  end(): Promise<void>;
}

export interface JoinJournal {
  /** Before a part comes into the folder: what these files are there, and what they are in the copy of its worker. */
  beforeJoin(paths: readonly string[], copy: string): Promise<JoinMark>;
}
