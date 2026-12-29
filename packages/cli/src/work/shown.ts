/** What a person types to change the steps of a workflow that they have shown, as an edit of the draft. The numbers are those on the screen. */
import type { Draft, DraftEdit } from "@harness/runtime";

export type Typed =
  | { readonly is: "edit"; readonly edit: DraftEdit }
  /** The end of the workflow in words. How one makes sure of it is asked for next. */
  | { readonly is: "end"; readonly result: string }
  | { readonly is: "yes" }
  | { readonly is: "no" }
  | { readonly is: "help" }
  /** Nothing on the screen has this number, or it is no form that is known. */
  | { readonly is: "unknown" };

const UNKNOWN: Typed = { is: "unknown" };
const WORDS: readonly (readonly [RegExp, Typed])[] = [
  [/^(?:y|yes|ν|ναι)$/iu, { is: "yes" }],
  [/^(?:n|no|ο|όχι|οχι)$/iu, { is: "no" }],
  [/^(?:\?|;|help|βοήθεια)$/iu, { is: "help" }],
];

/** `like` are the skills of which the draft has said that they do something like this. */
export function typedIn(line: string, draft: Draft, like: readonly string[]): Typed {
  const text = line.normalize("NFC").trim();
  const word = WORDS.find(([form]) => form.test(text))?.[1];
  if (word !== undefined) return word;
  const step = (number: string | undefined) => draft.steps[Number(number) - 1]?.id;
  const as = (edit: DraftEdit | null): Typed => (edit === null ? UNKNOWN : { is: "edit", edit });
  const of = (number: string | undefined, make: (id: string) => DraftEdit): Typed => {
    const id = step(number);
    return id === undefined ? UNKNOWN : as(make(id));
  };

  const removed = /^[-−–]\s*(\d+)$/u.exec(text);
  if (removed) return of(removed[1], (id) => ({ edit: "remove", step: id }));
  const moved = /^(\d+)\s*>\s*(\d+)$/u.exec(text);
  if (moved) return of(moved[1], (id) => ({ edit: "move", step: id, to: Number(moved[2]) }));
  const added = /^\+\s*(\d+)\s+(.+)$/u.exec(text);
  if (added) {
    const [, after, words = ""] = added;
    if (after === "0") return as({ edit: "add", after: null, text: words });
    return of(after, (id) => ({ edit: "add", after: id, text: words }));
  }
  const input = /^(\d+)\s*=\s*\{([^{}]+)\}$/u.exec(text);
  if (input) return of(input[1], (id) => ({ edit: "input", step: id, name: input[2] ?? "" }));
  const fixed = /^(\d+)\s*=\s*(.+)$/u.exec(text);
  if (fixed) {
    const [, number, words = ""] = fixed;
    const bare = /^["“«](.+)["”»]$/u.exec(words)?.[1] ?? words;
    return of(number, (id) => ({ edit: "fixed", step: id, text: bare }));
  }
  const renamed = /^\{([^{}]+)\}\s*=\s*\{([^{}]+)\}$/u.exec(text);
  if (renamed) return as({ edit: "rename", input: renamed[1] ?? "", name: renamed[2] ?? "" });
  const value = /^(.+?)\s*=\s*\{([^{}]+)\}$/u.exec(text);
  if (value) return as({ edit: "value", text: value[1] ?? "", name: value[2] ?? "" });

  const title = /^(?:title|τίτλος|τιτλος)\s+(.+)$/iu.exec(text);
  if (title) return as({ edit: "describe", title: title[1] ?? "" });
  const end = /^(?:end|τέλος|τελος)\s+(.+)$/iu.exec(text);
  if (end) return { is: "end", result: end[1] ?? "" };
  const kept = /^(?:ok|οκ|εντάξει)\s+(\d+)$/iu.exec(text);
  if (kept) {
    const question = draft.questions[Number(kept[1]) - 1];
    return question === undefined ? UNKNOWN : as({ edit: "keep", question: question.id });
  }
  if (/^(?:new|νέα|νεα)$/iu.test(text))
    return like.length === 0 ? UNKNOWN : as({ edit: "beside", skills: like });
  const updated = /^(?:update|ανανέωση|ανανεωση)\s+(\S+)$/iu.exec(text);
  if (updated) return as({ edit: "update", skill: updated[1] ?? "" });
  const reworded = /^(\d+)[.:)]?\s+(.+)$/u.exec(text);
  if (reworded)
    return of(reworded[1], (id) => ({ edit: "reword", step: id, text: reworded[2] ?? "" }));
  return UNKNOWN;
}

/** The numbers of the groups of steps that the person has chosen, or null. */
export function partsIn(line: string, most: number): readonly number[] | null {
  const numbers = line
    .split(/[\s,+]+/u)
    .filter((word) => word !== "")
    .map(Number);
  const isGood = numbers.every((one) => Number.isInteger(one) && one >= 1 && one <= most);
  return numbers.length === 0 || !isGood ? null : [...new Set(numbers)];
}
