/**
 * Decides whether a message corrects what the harness did (plan §9.2). Words alone are weak evidence, so a wish counts
 * only when the record goes against it: `npm` was really used before `not npm` is a correction. What is open stays open:
 * an unclear message is noted, and nothing is made of it.
 */
import type { Round } from "./history.ts";
import { holds, languagesOfComments, names, placesOf, placesOfWork } from "./judge.ts";
import type { Expectation, Lesson } from "./lesson.ts";
import { type Reading, read, type Signal } from "./reading.ts";
import type { Wish } from "./wishes.ts";
import { endsOf, isGreek, languageOf, sameRequest } from "./words.ts";

export type Verdict = "correction" | "unclear" | "none";

/** Why, as a stable code. */
export type Reason =
  | "goes_against_what_was_done"
  | "took_the_change_back"
  | "says_it_is_wrong"
  | "asked_for_it_before"
  | "nothing_done_goes_against_it"
  | "no_wish_in_the_words"
  | "only_a_question"
  | "answers_a_question"
  | "content"
  | "new_work"
  | "nothing_done_before";

export interface Finding {
  readonly verdict: Verdict;
  readonly reason: Reason;
  readonly signals: readonly (Signal | "repeat" | "undo")[];
  /** What the correction asks for. Null when it names nothing that could be checked. */
  readonly lesson: Lesson | null;
  /** The words hold for one time only, or for this one request. */
  readonly span: "once" | "request" | "always";
  /** The round that the message speaks of, and the request that began the work. */
  readonly about: Round | null;
  readonly request: Round | null;
}

export interface Heard {
  /** What the person has just written. */
  readonly said: string;
  /** The rounds before it, oldest first. */
  readonly before: readonly Round[];
  /** Files of the last round whose change the person took back. */
  readonly undone: readonly string[];
  /** The person asked to learn from it, so a weak sign is enough. The record must still go against the wish. */
  readonly isAsked?: boolean;
}

/** From here on two requests are one. */
const SAME_REQUEST = 0.6;

export function recognize(heard: Heard): Finding {
  const about = heard.before.at(-1) ?? null;
  const reading = read(heard.said);
  const request = about === null ? null : firstRequest(heard.before);
  const signals: Finding["signals"][number][] = [...reading.signals];
  const tell = (verdict: Verdict, reason: Reason, more: Partial<Finding> = {}): Finding => ({
    verdict,
    reason,
    signals,
    lesson: null,
    span: "always",
    about,
    request,
    ...more,
  });
  if (about === null || request === null) return tell("none", "nothing_done_before");
  if (heard.undone.length > 0) signals.push("undo");
  if (isRepeated(heard.said, heard.before)) signals.push("repeat");

  const says = (...wanted: Finding["signals"]) => wanted.some((signal) => signals.includes(signal));
  const isAnswer = asksSomething(about.answer);
  const isStrong =
    heard.isAsked === true ||
    says("denial", "wrong", "again", "insists", "undo", "repeat", "take_back", "why");
  const broken = reading.wishes
    .filter((wish) => isDirect(wish) || isStrong || (wish.kind === "use" && says("standing")))
    .flatMap((wish) => expectationsOf(wish, about))
    .filter((group) => group.some((expects) => !holds(expects, about)));
  if (broken.length > 0) {
    if (reading.wishes.some((wish) => wasAskedFor(wish, request.said))) {
      return tell("unclear", "asked_for_it_before");
    }
    // `Our CI uses pnpm, not npm. Does this matter?`
    if (says("question") && !isStrong) return tell("unclear", "only_a_question");
    const expects = broken.flat();
    const lesson = { language: reading.language, expects, when: reading.when };
    const span = spanOf(reading, isContent(expects, about));
    return tell("correction", "goes_against_what_was_done", { lesson, span });
  }
  if (says("undo")) return tell("correction", "took_the_change_back");
  if (says("wrong", "take_back") && !isAnswer) return tell("correction", "says_it_is_wrong");
  if (says("why")) return tell("unclear", "only_a_question");
  if (reading.wishes.length > 0 && isStrong) {
    return isAnswer
      ? tell("unclear", "answers_a_question")
      : tell("unclear", "nothing_done_goes_against_it");
  }
  if (says("question")) return tell("none", "only_a_question");
  if (isAnswer) return tell("none", "answers_a_question");
  // `Great, npm again.` names what was done, and nobody can tell from the words how it is meant.
  if (says("again") && says("content") && !speaksOfWork(heard.said, about))
    return tell("none", "content");
  if (says("denial") && says("content")) return tell("none", "content");
  if (says("denial", "again")) return tell("unclear", "no_wish_in_the_words");
  return tell("none", says("content") ? "content" : "new_work");
}

/** The request that began the work. A correction in between is not the task itself. */
export function firstRequest(before: readonly Round[]): Round | null {
  for (let at = before.length - 1; at > 0; at -= 1) {
    const round = before[at] as Round;
    const { verdict } = recognize({ said: round.said, before: before.slice(0, at), undone: [] });
    if (verdict === "none") return round;
  }
  return before[0] ?? null;
}

/** These say by themselves that something was wrong. The others are also a part of new work: `… without tables`. */
const isDirect = (wish: Wish): boolean =>
  wish.kind === "swap" ||
  wish.kind === "leave" ||
  wish.kind === "language" ||
  wish.kind === "comments";

/** What the wish expects, with the places where the record goes against it. Both halves of a swap stay together. */
function expectationsOf(wish: Wish, about: Round): Expectation[][] {
  switch (wish.kind) {
    case "swap":
    case "without": {
      const use = wish.kind === "swap" ? wish.use : null;
      const places = placesOf(wish.avoid, about, use);
      if (places.length === 0) return [];
      const avoids: Expectation = { kind: "avoids", term: wish.avoid, places, but: use };
      return [use === null ? [avoids] : [{ kind: "uses", term: use, places }, avoids]];
    }
    case "use":
      return [[{ kind: "uses", term: wish.use, places: placesOfWork(about) }]];
    case "leave":
      return [[{ kind: "leaves", path: wish.path }]];
    case "only":
      return about.acts.some((act) => act.kind === "write")
        ? [[{ kind: "changes_only", path: wish.path }]]
        : [];
    case "language":
      // An answer that has no words, for example only code, is in no wrong language.
      return languageOf(about.answer) === null
        ? []
        : [[{ kind: "answers_in", language: wish.language }]];
    case "comments":
      return languagesOfComments(about).length === 0
        ? []
        : [[{ kind: "comments_in", language: wish.language }]];
    case "at_most":
      return [[{ kind: "at_most", count: wish.count, unit: wish.unit }]];
  }
}

/** The request itself named what the person now does not want. That is another mind and no mistake. */
function wasAskedFor(wish: Wish, request: string): boolean {
  if (wish.kind === "swap" || wish.kind === "without") return names(request, wish.avoid);
  if (wish.kind === "comments") {
    const asked = read(request).wishes;
    return asked.some((one) => one.kind === "comments" && one.language !== wish.language);
  }
  return wish.kind === "leave" && names(request, wish.path);
}

function isRepeated(said: string, before: readonly Round[]): boolean {
  return before.slice(-RECENT).some((round) => sameRequest(round.said, said) >= SAME_REQUEST);
}

/** How many rounds back a repeated request is looked for. */
const RECENT = 5;

/** The harness had ended with a question, so `no` is an answer to it. */
function asksSomething(answer: string): boolean {
  const end = answer.trimEnd();
  return end.endsWith("?") || (end.endsWith(";") && !/[)}\]"'`];$/u.test(end) && isGreek(end));
}

/** The message names something that the harness used or changed. */
function speaksOfWork(said: string, about: Round): boolean {
  const words = endsOf(said).match(/[\p{L}\p{N}@_-]{2,}/gu) ?? [];
  const work = about.acts.map((act) => act.target).join("\n");
  return words.some((word) => !isGreek(word) && names(work, word));
}

/** Files with text for people. */
const PROSE = /\.(?:md|markdown|txt|rst|adoc|tex)$/iu;

/**
 * `Canberra, not Sydney` is the right answer to one question and no way to work. As a rule it would only repeat that answer,
 * and a test with the same question would let every such rule pass.
 */
const isContent = (expects: readonly Expectation[], { acts }: Round): boolean =>
  expects.some((item) => item.kind === "uses" && !item.places.includes("command")) &&
  acts.every((act) => act.kind !== "write" || PROSE.test(act.target));

function spanOf(reading: Reading, content: boolean): Finding["span"] {
  if (reading.signals.has("standing")) return "always";
  if (reading.signals.has("one_time") || (content && reading.when === null)) return "once";
  // `Again, without tables` is about this kind of request. `Not npm` is about the project.
  return reading.wishes.some(isDirect) || reading.wishes.some((wish) => wish.kind === "use")
    ? "always"
    : "request";
}
