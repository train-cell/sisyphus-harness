/**
 * The text of a rule, and how two rules stand to each other. The sentence is always ours: of the person come only the
 * names, and the case that they named. So a rule can be read back, and nothing else of a message gets into it.
 */
import { canonicalJson } from "@harness/protocol";
import type { Expectation, Language, Lesson, Unit } from "./lesson.ts";
import { read } from "./reading.ts";
import type { Wish } from "./wishes.ts";
import { plain } from "./words.ts";

const LANGUAGE_NAMES: { readonly [language in Language]: { readonly [name in Language]: string } } =
  {
    en: { el: "Greek", en: "English" },
    el: { el: "ελληνικά", en: "αγγλικά" },
  };
const UNIT_NAMES: {
  readonly [language in Language]: { readonly [unit in Unit]: readonly [string, string] };
} = {
  en: { lines: ["line", "lines"], sentences: ["sentence", "sentences"], words: ["word", "words"] },
  el: {
    lines: ["γραμμή", "γραμμές"],
    sentences: ["πρόταση", "προτάσεις"],
    words: ["λέξη", "λέξεις"],
  },
};

/** `request` is given when the rule is only for requests such as this one. */
export function ruleOf(lesson: Lesson, request: string | null): string {
  const { language, when } = lesson;
  const text = sentenceOf(lesson.expects, language);
  if (when !== null) return `${upper(when)}: ${lower(text)}`;
  if (request === null) return text;
  return language === "el"
    ? `Για ένα αίτημα όπως «${request}»: ${lower(text)}`
    : `For a request such as “${request}”: ${lower(text)}`;
}

function sentenceOf(expects: readonly Expectation[], language: Language): string {
  const sentences: string[] = [];
  for (const item of expects) {
    // `Use A, not B` has both halves already.
    const isSaid = expects.some(
      (other) => other.kind === "avoids" && item.kind === "uses" && other.but === item.term,
    );
    if (!isSaid) sentences.push(...textOf(item, language));
  }
  return sentences.join(" ");
}

function textOf(item: Expectation, language: Language): string[] {
  const greek = language === "el";
  switch (item.kind) {
    case "uses":
      return [greek ? `Χρησιμοποίησε \`${item.term}\`.` : `Use \`${item.term}\`.`];
    case "avoids":
      if (item.but === null) {
        return [greek ? `Μη χρησιμοποιείς \`${item.term}\`.` : `Do not use \`${item.term}\`.`];
      }
      return [
        greek
          ? `Χρησιμοποίησε \`${item.but}\`, όχι \`${item.term}\`.`
          : `Use \`${item.but}\`, not \`${item.term}\`.`,
      ];
    case "leaves":
      return [greek ? `Μην αλλάζεις το \`${item.path}\`.` : `Do not change \`${item.path}\`.`];
    case "changes_only":
      return [greek ? `Άλλαζε μόνο το \`${item.path}\`.` : `Change only \`${item.path}\`.`];
    case "answers_in": {
      const name = LANGUAGE_NAMES[language][item.language];
      return [greek ? `Απάντα στα ${name}.` : `Answer in ${name}.`];
    }
    case "comments_in": {
      const name = LANGUAGE_NAMES[language][item.language];
      return [
        greek
          ? `Γράφε τα σχόλια του κώδικα στα ${name}.`
          : `Write the comments in the code in ${name}.`,
      ];
    }
    case "at_most": {
      const unit = UNIT_NAMES[language][item.unit][item.count === 1 ? 0 : 1];
      return [
        greek
          ? `Απάντα σε το πολύ ${item.count} ${unit}.`
          : `Answer in at most ${item.count} ${unit}.`,
      ];
    }
    case "works_at_once":
      // The steps of a skill say this. It is a condition of the test and no rule.
      return [];
  }
}

const upper = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
const lower = (text: string): string => text.charAt(0).toLowerCase() + text.slice(1);

/** What a rule says, without the way in which it says it. */
export interface Claim {
  readonly uses: readonly string[];
  readonly avoids: readonly string[];
  readonly leaves: readonly string[];
  readonly only: readonly string[];
  readonly language: Language | null;
  /** Of the comments in the code. Not there when it says nothing about them, so a claim that was kept earlier reads the same. */
  readonly comments?: Language;
  readonly limits: readonly string[];
  /** The case that the rule is for. */
  readonly when: string | null;
}

export function claimOf(lesson: Lesson): Claim {
  const of = <T>(kind: Expectation["kind"], take: (item: Expectation) => T | null): T[] =>
    lesson.expects.flatMap((item) => (item.kind === kind ? [take(item) as T] : []));
  const [comments] = lesson.expects.flatMap((item) =>
    item.kind === "comments_in" ? [item.language] : [],
  );
  return {
    uses: sorted(of("uses", (item) => (item.kind === "uses" ? item.term : null))),
    avoids: sorted(of("avoids", (item) => (item.kind === "avoids" ? item.term : null))),
    leaves: sorted(of("leaves", (item) => (item.kind === "leaves" ? item.path : null))),
    only: sorted(of("changes_only", (item) => (item.kind === "changes_only" ? item.path : null))),
    language:
      of("answers_in", (item) => (item.kind === "answers_in" ? item.language : null))[0] ?? null,
    limits: of("at_most", (item) =>
      item.kind === "at_most" ? `${item.unit} ${item.count}` : null,
    ),
    when: lesson.when === null ? null : plain(lesson.when),
    ...(comments === undefined ? {} : { comments }),
  };
}

/** What a line of any rule file says, as far as it has a form that we know. */
export function claimOfText(line: string): Claim {
  const { wishes, when } = read(line);
  const of = (take: (wish: Wish) => string | null): string[] =>
    wishes.flatMap((wish) => take(wish) ?? []);
  const language = wishes.find((wish) => wish.kind === "language");
  const comments = wishes.find((wish) => wish.kind === "comments");
  return {
    uses: sorted(of((wish) => (wish.kind === "swap" || wish.kind === "use" ? wish.use : null))),
    avoids: sorted(
      of((wish) => (wish.kind === "swap" || wish.kind === "without" ? wish.avoid : null)),
    ),
    leaves: sorted(of((wish) => (wish.kind === "leave" ? wish.path : null))),
    only: sorted(of((wish) => (wish.kind === "only" ? wish.path : null))),
    language: language?.kind === "language" ? language.language : null,
    ...(comments?.kind === "comments" ? { comments: comments.language } : {}),
    limits: of((wish) => (wish.kind === "at_most" ? `${wish.unit} ${wish.count}` : null)),
    when: when === null ? null : plain(when),
  };
}

const sorted = (names: readonly string[]): string[] => [...new Set(names.map(plain))].sort();

export type Relation = "same" | "opposite" | "same_subject" | "none";

/** `mine` is the new rule. */
export function relationOf(mine: Claim, other: Claim): Relation {
  if (canonicalJson(mine) === canonicalJson(other)) return "same";
  const shared = namesIn(mine).some((name) => namesIn(other).includes(name));
  const bothSpeak =
    (mine.language !== null && other.language !== null) ||
    (mine.comments !== undefined && other.comments !== undefined) ||
    (mine.limits.length > 0 && other.limits.length > 0);
  if (!shared && !bothSpeak) return "none";
  // Rules for two cases can stand side by side.
  if (mine.when !== other.when) return "same_subject";
  return contradict(mine, other) || contradict(other, mine) ? "opposite" : "same_subject";
}

const namesIn = (claim: Claim): string[] => [
  ...claim.uses,
  ...claim.avoids,
  ...claim.leaves,
  ...claim.only,
];

function contradict(one: Claim, two: Claim): boolean {
  if (one.uses.some((name) => two.avoids.includes(name))) return true;
  if (one.leaves.some((path) => two.only.includes(path))) return true;
  // Two different things in the place of the same one.
  const isReplaced = one.avoids.some((name) => two.avoids.includes(name));
  if (isReplaced && one.uses.length > 0 && two.uses.length > 0) {
    if (!one.uses.some((name) => two.uses.includes(name))) return true;
  }
  // A rule can speak of the answers and of the comments at once, so one that is the same says nothing about the other.
  const differ = (mine?: Language | null, other?: Language | null): boolean =>
    mine != null && other != null && mine !== other;
  if (differ(one.language, two.language) || differ(one.comments, two.comments)) return true;
  return one.limits.some((limit) =>
    two.limits.some((other) => other !== limit && other.split(" ")[0] === limit.split(" ")[0]),
  );
}
