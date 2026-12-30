/**
 * The summary of the older messages (plan H6). Who writes it is given from outside: the rules of this file, which need no
 * model, or a model (model-writer.ts). It may lose things, because the pinned state stands outside of it. Only the open
 * failures must be in it.
 */
import { MOST_WISH_LETTERS } from "@harness/runtime";
import { ContextError } from "../errors.ts";
import type { ContextMessage } from "../messages.ts";
import { isOfProgram, textOf } from "../messages.ts";
import type { ContextLanguage, PinnedState } from "../state.ts";
import { callsIn, lostFacts, type OpenFailure } from "./facts.ts";
import { isNewTaskNote } from "./new-task.ts";
import { readStateMessage } from "./state-message.ts";

export interface SummaryInput {
  /** The messages that the summary replaces, oldest first. */
  readonly messages: readonly ContextMessage[];
  readonly pinned: PinnedState;
  readonly failures: readonly OpenFailure[];
  /** Older open failures that are not among them. */
  readonly moreFailures: number;
  readonly maxChars: number;
  /** What the person asked to keep, in their own words (`/compact WORDS`). It is their wish about the summary, not a rule of the system. */
  readonly wish?: string;
}

export type SummaryWriter = (input: SummaryInput, signal: AbortSignal) => Promise<string>;

/** The limit of the contract `CompactionHandoff` is 20,000. The rest is for the line that says what it covers. */
export const MOST_SUMMARY_CHARS = 19_000;

const WORDS: Readonly<Record<"el" | "en", Readonly<Record<string, string>>>> = {
  el: {
    earlier: "Από πριν",
    failures: "Αποτυχίες που είναι ακόμη ανοιχτές",
    wished: "Τι ζήτησε ο χρήστης να μείνει",
    said: "Τι είπε ο χρήστης",
    noted: "Τι σημείωσε το πρόγραμμα, όχι ο χρήστης",
    done: "Τι έγινε",
    answer: "Η τελευταία απάντηση",
    model: "Περίληψη, γραμμένη από το μοντέλο",
    more: "ακόμη",
    failed: "απέτυχε",
  },
  en: {
    earlier: "From before",
    failures: "Failures that are still open",
    wished: "What the user asked to keep",
    said: "What the user said",
    noted: "What the program noted, not the user",
    done: "What was done",
    answer: "The last answer",
    model: "Summary, written by the model",
    more: "more",
    failed: "failed",
  },
};
const wordsOf = (language: ContextLanguage) => WORDS[language === "en" ? "en" : "el"];

/** The summary by rules. The same messages give the same text, so a repeat after a crash writes the same handoff. */
export const extractSummary: SummaryWriter = async (input) => {
  const { messages, pinned, failures, moreFailures, maxChars } = input;
  const words = wordsOf(pinned.language_preference);
  const before = messages
    .map((message) => readStateMessage(message))
    .findLast((state) => state !== null);
  const own = messages.filter(
    (message) => readStateMessage(message) === null && !isNewTaskNote(message),
  );
  const [notes, users] = [true, false].map((isNote) =>
    own
      .filter((message) => message.role === "user" && isOfProgram(message) === isNote)
      .map((message) => oneLine(textOf(message))),
  ) as [string[], string[]];
  const answer = own.findLast((message) => message.role === "assistant" && saidIn(message) !== "");

  const facts = section(words.failures, [
    ...(moreFailures === 0 ? [] : [`- (${moreFailures} ${words.more})`]),
    ...failures.map((failure) => `- ${failureLine(failure)}`),
  ]);
  const wished = section(words.wished, wishTextOf(input.wish));
  // The facts and the wish are whole. Everything else shares what is left.
  const room = Math.max(
    0,
    Math.min(maxChars, MOST_SUMMARY_CHARS) - facts.length - wished.length - 600,
  );
  const parts = [
    facts,
    wished,
    section(words.said, listed(users, room * 0.25, words.more ?? "")),
    section(words.noted, listed(notes, room * 0.1, words.more ?? "")),
    section(words.done, listed(doneIn(own, words.failed ?? ""), room * 0.25, words.more ?? "")),
    section(words.answer, answer === undefined ? [] : [cut(saidIn(answer), room * 0.2)]),
    section(
      words.earlier,
      before === undefined ? [] : [cut(withoutHeads(before.summary), room * 0.2)],
    ),
  ];
  const text = parts.filter((part) => part !== "").join("\n\n");
  return text === "" ? `${words.said}: —` : text;
};

/** The head of one of these sections, in one of the languages that a summary can have. */
const isHeadOf = (line: string, ...names: readonly string[]): boolean =>
  names.some((name) => line === `## ${WORDS.el[name]}` || line === `## ${WORDS.en[name]}`);

/** The words of the person in an earlier summary, each with its point. The other sections before them have lines of the program only. */
function saidBefore(summary: string): string[] {
  for (const part of summary.split(/^(?=## )/m)) {
    const [head = "", ...lines] = part.trimEnd().split("\n");
    if (isHeadOf(head, "said")) return lines.join("\n").split(/\n(?=- )/);
    if (head.startsWith("## ") && !isHeadOf(head, "failures", "wished")) return [];
  }
  return [];
}

/**
 * What the person said, letter by letter, also what an earlier summary has of it. The newest ones that fit into the room are whole, and the others
 * are counted: words that somebody has made shorter are not theirs any more.
 */
function saidWhole(messages: readonly ContextMessage[], room: number, more: string): string[] {
  let missing = 0;
  const said: string[] = [];
  for (const message of messages) {
    const before = readStateMessage(message);
    for (const item of before === null ? [] : saidBefore(before.summary)) {
      const missed = /^- \((\d{1,9}) \p{L}+\)$/u.exec(item)?.[1];
      if (missed === undefined) said.push(item);
      else missing += Number(missed);
    }
    if (before !== null || message.role !== "user" || isOfProgram(message)) continue;
    // A line of one item never begins like the next one.
    said.push(`- ${textOf(message).trim().replaceAll("\n", "\n  ")}`);
  }
  const shown: string[] = [];
  let left = room;
  for (const item of said.toReversed()) {
    left -= item.length + 1;
    if (left < 0) break;
    shown.unshift(item);
  }
  missing += said.length - shown.length;
  return missing === 0 ? shown : [`- (${missing} ${more})`, ...shown];
}

/** Whoever writes a summary in fewer letters says nothing. */
const LEAST_LETTERS = 200;

/**
 * The summary by a model with what no model may write anew: what the person said stands in front of it as they said it. The model gets the room
 * that is left. It throws when there is no summary to use, and says why.
 */
export async function withWordsOfPerson(
  write: SummaryWriter,
  input: SummaryInput,
  signal: AbortSignal,
): Promise<string> {
  const words = wordsOf(input.pinned.language_preference);
  // Half as long as the messages at most: a longer one would save little, and each request would pay for it.
  const letters = input.messages.reduce((sum, message) => sum + textOf(message).length, 0);
  const most = Math.min(input.maxChars, MOST_SUMMARY_CHARS, Math.floor(letters / 2));
  const said = section(words.said, saidWhole(input.messages, most / 2, words.more ?? ""));
  const maxChars = Math.floor(most - said.length - 100);
  if (maxChars < LEAST_LETTERS)
    throw new ContextError("ERR_NO_GAIN", "the messages are as short as a summary of them");
  const text = await write({ ...input, maxChars }, signal);
  if (text.trim() === "") throw new ContextError("ERR_SUMMARY_EMPTY", "the summary has no words");
  if (text.length > maxChars)
    throw new ContextError("ERR_SUMMARY_TOO_LONG", `the summary has ${text.length} letters`);
  const lost = lostFacts(text, input.failures);
  if (lost.length > 0)
    throw new ContextError("ERR_SUMMARY_LOST", `the summary has lost ${lost.join(", ")}`);
  // Only the program writes heads of this size, so no words of a model can stand where those of the person do.
  const told = text.replace(/^#{1,2}(?=\s)/gm, "###");
  return [said, section(words.model, [told])].filter((part) => part !== "").join("\n\n");
}

/** What the person wants kept, as one line of their own words, cut to the most letters. Nothing when there is no wish. */
export function wishTextOf(wish: string | undefined): string[] {
  if (wish === undefined) return [];
  const text = cut(wish.replace(/\s+/g, " ").trim(), MOST_WISH_LETTERS);
  return text === "" ? [] : [`- ${text}`];
}

function section(head: string | undefined, lines: readonly string[]): string {
  return lines.length === 0 ? "" : `## ${head}\n${lines.join("\n")}`;
}

export const failureLine = ({ tool, target, required }: OpenFailure): string =>
  [`${tool} ${target}`.trim(), ...required].join(" · ");

/** The newest lines that fit, in their order, and how many are missing. */
function listed(lines: readonly string[], room: number, more: string): string[] {
  const shown: string[] = [];
  let left = room;
  for (const line of lines.toReversed()) {
    const item = `- ${line}`;
    if (item.length + 1 > left) break;
    left -= item.length + 1;
    shown.unshift(item);
  }
  const missing = lines.length - shown.length;
  return missing === 0 ? shown : [`- (${missing} ${more})`, ...shown];
}

/** Each call once, with how often it was made. */
function doneIn(messages: readonly ContextMessage[], failed: string): string[] {
  const counts = new Map<string, { times: number; failures: number }>();
  for (const [message, { tool, target }] of callsIn(messages)) {
    const name = `${tool} ${target}`.trim();
    const count = counts.get(name) ?? { times: 0, failures: 0 };
    count.times += 1;
    if (message.isError === true) count.failures += 1;
    counts.delete(name);
    counts.set(name, count);
  }
  return [...counts].map(([name, { times, failures }]) =>
    [name, times > 1 ? `×${times}` : "", failures > 0 ? `(${failed} ×${failures})` : ""]
      .filter((part) => part !== "")
      .join(" "),
  );
}

const saidIn = (message: ContextMessage): string =>
  typeof message.content === "string"
    ? message.content
    : message.content
        .flatMap(({ type, text }) => (type === "text" && text ? [text] : []))
        .join("\n");

const LONGEST_LINE = 400;
const oneLine = (text: string) => cut(text.replace(/\s+/g, " ").trim(), LONGEST_LINE);
/** An old summary goes on as text of the new one, so its heads become lines. */
const withoutHeads = (text: string) =>
  text.replace(/^<!--.*-->\n/, "").replace(/^#+ (.*)$/gm, "$1:");

function cut(text: string, room: number): string {
  const most = Math.max(0, Math.floor(room));
  return text.length <= most ? text : `${text.slice(0, Math.max(0, most - 1)).toWellFormed()}…`;
}
