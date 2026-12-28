/**
 * What a fork from a turn of a conversation has, and what it has not (plan H13 "fork"). The program that starts the server reads it, with
 * the same functions as its command `fork`, so the page and the terminal say the same. A gap is a code with its values, and the page has the
 * words for it in both languages. What was not kept is said so; it is never shown as 0.
 */

export type Gap =
  | { readonly code: "folder_gone"; readonly root: string }
  | { readonly code: "context_not_kept" }
  | {
      readonly code: "base_moved";
      readonly was: string | null;
      readonly now: string | null;
      /** The files of that turn go into a copy, so only those that the conversation did not change are the ones of now. */
      readonly copied: boolean;
    }
  | { readonly code: "files_moved"; readonly was: number; readonly now: number }
  /** The runs of the conversation have changed files, and were told to keep no copies of them. */
  | { readonly code: "files_not_kept" }
  | { readonly code: "others_changed"; readonly paths: readonly string[] }
  | { readonly code: "model_differs"; readonly was: string; readonly now: string }
  | { readonly code: "parts_not_kept" };

/** One way to fork, with what it leaves behind. */
export interface Way {
  readonly is_partial: boolean;
  readonly gaps: readonly Gap[];
}

/** A file that does not come back as it was, with the reason in the words of the record. */
export interface LeftFile {
  readonly path: string;
  readonly why: string;
}

/** What the record has of a turn. Null: it was not kept. */
export interface Pins {
  readonly commit: string | null;
  /** How many files had changes that no commit has. */
  readonly changed: number | null;
  readonly model: string | null;
  readonly tools: readonly string[] | null;
  /** The parts of the harness that the run worked with, each by its version. Without a version it worked without the part. */
  readonly parts: readonly { readonly id: string; readonly sha256: string | null }[] | null;
}

export interface Look {
  /** The words of the conversation go on in a new one, and the files stay as they are now. */
  readonly words: Way;
  /**
   * The files of that turn come along, in a copy of the project on a branch of its own. `back` is how many of them are brought back there.
   * Null: the folder of the project is not there, so there is nothing to copy.
   */
  readonly files: (Way & { readonly back: number; readonly left: readonly LeftFile[] }) | null;
  readonly pins: Pins;
}

/** A place in a conversation: the number of the turn counts through all of its runs. */
export interface ForkPlace {
  readonly session_id: string;
  readonly turn: number;
}

/** The new conversation, whose files stand in a copy. */
export interface ForkedFiles extends Way {
  readonly session_id: string;
  readonly copy: {
    readonly folder: string;
    readonly branch: string;
    readonly left: readonly LeftFile[];
  };
}

export interface Forks {
  /** Null: nothing of such a turn was kept. It changes nothing. */
  readonly look: (at: ForkPlace) => Promise<Look | null>;
  readonly withFiles: (at: ForkPlace) => Promise<ForkedFiles>;
  /** What stands beside a conversation and not in the record of the kernel, such as its goal, goes along to a copy that the server has made. */
  readonly carry: (from: string, to: string) => Promise<void>;
}
