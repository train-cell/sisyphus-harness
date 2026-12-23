/** Looks at what an edit has broken (plan §7.1 step 6). `code-intel/watch.ts` does it with language servers. */
export interface Change {
  /** In the project. */
  readonly path: string;
  /** Null for a new file. */
  readonly before: string | null;
  readonly after: string;
}

export interface EditWatch {
  /**
   * The problems that a change has caused, in words for the model, or null when there is nothing to say. The files have their
   * new content already, so it never throws, it has a time limit of its own, and after the signal it ends at once.
   */
  after(changes: readonly Change[], signal: AbortSignal): Promise<string | null>;
}
