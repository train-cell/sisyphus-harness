/** A finding of the doctor with what its sentence is about, for the pages in another language. */
export interface Told {
  readonly id: string;
  readonly key: string;
  readonly says: string;
  readonly next?: string;
  readonly values?: object;
}

/** What the sentence says in other words: "today", the name of an exercise, the kind of a mistake. */
const IN_WORDS = new Set(["days", "reason", "held_by", "system", "why"]);

/** The values that stand neither in the sentence nor in its next step: then the page in another language would say something else. */
export function unsaidIn({ key, says, next = "", values = {} }: Told): readonly string[] {
  const leaves = (value: unknown): readonly unknown[] =>
    typeof value === "object" && value !== null ? Object.values(value).flatMap(leaves) : [value];
  return Object.entries(values)
    .filter(([name]) => !IN_WORDS.has(name))
    .flatMap(([name, value]) => leaves(value).map((leaf) => [name, leaf] as const))
    .filter(([, leaf]) => typeof leaf === "string" || typeof leaf === "number")
    .filter(([, leaf]) => !`${says} ${next}`.includes(String(leaf)))
    .map(([name, leaf]) => `${key} ${name}: ${leaf}`);
}
