/** A tool that the person has asked for on the page of the gaps (plan §10.7, Appendix C `POST /evolve/grow`), as the page reads it. */
export interface Growing {
  /** What was asked for. Empty: the engine looks itself for a tool that was missing again and again. */
  readonly capability: string;
  /** `made`: a tool waits for its trial and for a yes. `nothing`: it ended well, and nothing was made. `failed`: it broke off. */
  readonly state: "works" | "made" | "nothing" | "failed" | "stopped";
  /** What the engine has told so far, the newest last, in the language of whoever asked. */
  readonly steps: readonly string[];
  /** How it ended, in the same language. Null while it works. */
  readonly said: string | null;
  /** The change that waits, once there is one. */
  readonly candidate_id: string | null;
  /** The engine has found something that does it already, and the person can still ask for a new tool. */
  readonly is_found: boolean;
}

export interface GrowthWish {
  readonly capability: string;
  readonly language: "el" | "en";
  /** What was found is not what the person means. */
  readonly is_new: boolean;
}
