/** What a correction asks for, in a form that a program can check. The words around it are never kept. */

/** Where a name was found in what the harness did. */
export type Place = "command" | "path" | "written" | "answer";

export type Expectation =
  | { readonly kind: "uses"; readonly term: string; readonly places: readonly Place[] }
  | {
      readonly kind: "avoids";
      readonly term: string;
      readonly places: readonly Place[];
      /** What to use in its place. The avoided name may be a part of it, as `test` is of `test:ci`. */
      readonly but: string | null;
    }
  | { readonly kind: "leaves"; readonly path: string }
  | { readonly kind: "changes_only"; readonly path: string }
  | { readonly kind: "answers_in"; readonly language: Language }
  /** No comment that was written is in another language. */
  | { readonly kind: "comments_in"; readonly language: Language }
  | { readonly kind: "at_most"; readonly count: number; readonly unit: Unit }
  /** The work is done with no failed attempt. */
  | { readonly kind: "works_at_once" };

export type Language = "el" | "en";
export type Unit = "lines" | "sentences" | "words";

export interface Lesson {
  /** The language of the person, in which the rule is written. */
  readonly language: Language;
  readonly expects: readonly Expectation[];
  /** The case that the rule is for, in the words of the person. Null when none was named. */
  readonly when: string | null;
}
