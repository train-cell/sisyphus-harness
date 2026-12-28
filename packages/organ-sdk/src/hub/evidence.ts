/** The numbers of the kit that somebody claims for a plugin, beside the ones that the kit has counted here (plan §16.5). */
import type { Conformance } from "../check.ts";

export const EVIDENCE = [
  "negative_refused",
  "negative_total",
  "positive_accepted",
  "prompt_tokens",
] as const;

export type Evidence = Readonly<Pick<Conformance, (typeof EVIDENCE)[number]>>;

export interface Compared {
  readonly name: (typeof EVIDENCE)[number];
  /** Null: nobody has claimed a number. */
  readonly claimed: number | null;
  readonly here: number;
}

/** Each number of here with the claimed one. The claim decides nothing: it is only shown. */
export const compared = (claimed: Evidence | null, here: Conformance): Compared[] =>
  EVIDENCE.map((name) => ({ name, claimed: claimed?.[name] ?? null, here: here[name] }));
