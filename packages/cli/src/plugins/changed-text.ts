/** What is different in a new version of a plugin, as lines for the person who decides about it (`what-changed.ts`). */
import { type AddWords, aFact, grantText } from "./add-words.ts";
import type { GetWords } from "./get-words.ts";
import type { Changed } from "./what-changed.ts";

/** So many files, tools and words are named. Whoever wants all of them reads the folder. */
const MOST = 30;

/** `notGiven`: rights that the new version asks for, and that an update does not give. */
export function changedText(
  words: GetWords,
  adding: AddWords,
  changed: Changed,
  notGiven: readonly string[],
  width: number,
): string {
  const { versions, files, tools, texts, more, gone, others } = changed;
  const [was, is] = versions;
  const rights = [
    ...others.map((what) => adding.other(what, changed.was[what], changed.is[what])),
    ...more.map((one) => adding.more(grantText(adding, one))),
    ...gone.map((one) => adding.gone(grantText(adding, one))),
  ];
  return [
    words.changedHead(was),
    aFact(`${was} → ${is}`, width),
    ...part(
      words,
      words.files,
      files.map(({ path, how }) => `${words.how[how]} ${path}`),
      width,
    ),
    ...part(
      words,
      words.tools,
      tools.map((tool) =>
        [
          `${words.how[tool.how]} ${tool.name}`,
          ...(tool.arguments ? [words.argumentsChanged] : []),
          ...(tool.writes_now ? [words.writesNow] : []),
        ].join(" · "),
      ),
      width,
    ),
    ...part(
      words,
      words.words,
      [
        ...changed.words.flatMap(({ where, was: before, is: now }) => [
          where === "" ? words.purpose : words.toolWords(where),
          ...(before === null ? [] : [`  ${words.was(adding.said(before))}`]),
          ...(now === null ? [] : [`  ${words.is(adding.said(now))}`]),
        ]),
        ...texts.map((one) => words.lines(one.path, one.more, one.less)),
      ],
      width,
    ),
    ...(rights.length === 0
      ? [aFact(`${words.rights} ${words.sameRights}`, width)]
      : part(words, words.rights, rights, width)),
    ...(notGiven.length === 0
      ? []
      : [aFact(words.notGiven(notGiven.map((name) => adding.right(name)).join(", ")), width)]),
  ].join("\n");
}

function part(words: GetWords, head: string, lines: readonly string[], width: number): string[] {
  if (lines.length === 0) return [];
  const rest = lines.length - MOST;
  return [
    aFact(head, width),
    ...lines.slice(0, MOST).map((line) => `  ${aFact(line, width - 2)}`),
    ...(rest > 0 ? [`  ${aFact(words.moreOf(rest), width - 2)}`] : []),
  ];
}
