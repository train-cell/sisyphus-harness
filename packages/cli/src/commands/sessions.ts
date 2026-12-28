/** `sessions`: the conversations of this computer, and which of them needs the person (extras §2). With `--watch` the list stays and changes. */
import { basename } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { BRAND, type KernelClient } from "@harness/protocol";
import type { AskedWords } from "@harness/tools";
import { readTakenOut } from "../archive.ts";
import { textOf } from "../arguments.ts";
import { codeOf } from "../cause.ts";
import type { Command, Invocation } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { foldedWords, readNames } from "../names.ts";
import { everyRun, shortId, stateWords } from "../runs.ts";
import { duration, fit, type Look, localTime, table } from "../show/look.ts";
import { everySignInALine } from "../show/signs.ts";
import { type Conversations, conversations, type OpenQuestion } from "../show/standing.ts";
import { empty, LIST, limitOf, signOf, USUAL } from "./history.ts";

const LOOK_EVERY_MS = 2_000;
/** Of one conversation. The rest is counted. */
const MOST_QUESTIONS = 3;
/** The runs of one page. `everyRun` goes on to the next page until none is left. */
const RUNS_AT_ONCE = 500;

export const sessions: Command = {
  name: "sessions",
  places: ["WORDS..."],
  options: { ...LIST, watch: { type: "boolean" }, archived: { type: "boolean" } },
  summary: "the conversations of this computer. Those that wait for you come first",
  help: `  --project ID    only this project
  --limit N       at most N sessions (${USUAL})
  --archived      only the conversations that were taken out of this list (sessions archive). They stay in the history
  --watch         keeps the list new until Ctrl-C. With --jsonl one line for each change
WORDS           only the conversations whose name, or whose asked words, have all of them. Case and accents do not count
Answer a question with: ${BRAND.command} approve CODE, or deny CODE. When the model asks you in words: ${BRAND.command} tell SESSION "WORDS". Go on with a conversation: ${BRAND.command} tui --session ID or its name (sessions name)
"quiet" says that nothing was heard of a run for some minutes: it may think, or its program may be gone. ${BRAND.command} resume RUN finds out.`,
  async run(invocation) {
    const { given, output, kernel, look } = invocation;
    const limit = limitOf(invocation);
    const isWatched = given.options.watch === true;
    if (isWatched && output.form === "json")
      throw new UsageError("--json gives one result. With --watch use --jsonl");
    if (!kernel.hasHome) return empty(invocation, { sessions: [] });
    const project = textOf(given, "project");
    const view = given.options.archived === true ? "archived" : "usual";
    const words = wordsOf(given.places);
    const system = await kernel.system();
    const listed = async () => {
      const archive = { taken: await readTakenOut(kernel.appHome), view } as const;
      const all = await conversations(
        system,
        project,
        Date.now(),
        await readNames(kernel.appHome),
        archive,
      );
      const found =
        words.length === 0
          ? all
          : { sessions: await matching(system, all.sessions, words), questions: [] };
      return { ...found, sessions: found.sessions.slice(0, limit) };
    };
    if (isWatched) return watched(invocation, listed);
    const found = await listed();
    if (found.sessions.length + found.questions.length === 0)
      return words.length === 0 ? empty(invocation, found) : none(invocation, found, given.places);
    output.result(found, () => conversationsText(found, look, Date.now()).join("\n"));
    return EXIT.success;
  },
};

/** The words that were typed, folded the way a name is compared: no case, no accents. */
export const wordsOf = (places: readonly string[]): string[] =>
  places
    .join(" ")
    .split(/\s+/u)
    .map(foldedWords)
    .filter((word) => word !== "");

/** The conversations whose name, or the goal of any of their runs, has every one of the words. */
async function matching<One extends { readonly session_id: string; readonly name: string | null }>(
  system: Pick<KernelClient, "call">,
  rows: readonly One[],
  words: readonly string[],
): Promise<One[]> {
  const runs = await everyRun(system, { limit: RUNS_AT_ONCE });
  const asked = new Map<string, string[]>();
  for (const run of runs)
    asked.set(run.session_id, [...(asked.get(run.session_id) ?? []), run.goal]);
  return rows.filter(({ session_id, name }) => {
    const said = [name ?? "", ...(asked.get(session_id) ?? [])].map(foldedWords).join(" ");
    return words.every((word) => said.includes(word));
  });
}

function none({ output }: Invocation, found: Conversations, places: readonly string[]): ExitCode {
  output.result(
    found,
    () =>
      `No conversation has the words "${places.join(" ")}" in its name or in what the person asked.`,
  );
  return EXIT.success;
}

/** On a terminal the list stands where it stood. Elsewhere it comes again when a conversation stands in another way. */
async function watched(
  { given, io, output, kernel, look }: Invocation,
  listed: () => Promise<Conversations>,
): Promise<ExitCode> {
  const signal = AbortSignal.any([io.interrupted, output.closed.signal]);
  const out: typeof io.stdout & { readonly rows?: number } = io.stdout;
  const isDrawn = out.isTTY === true && !given.plain && io.env.TERM !== "dumb";
  let before = "";
  let height = 0;
  let isGone = false;
  while (!signal.aborted) {
    try {
      const found = await listed();
      if (isGone) output.note(look.quiet("· the kernel answers again"));
      isGone = false;
      const lines = conversationsText(found, look, Date.now());
      const shown = lines.slice(0, Math.max(1, (out.rows ?? 24) - 2));
      const key = isDrawn ? shown.join("\n") : JSON.stringify(standOf(found));
      if (key !== before) {
        if (output.form === "human") {
          // Up to the first line of the last list, and away with everything below.
          if (isDrawn && height > 0) output.piece(`\u001b[${height}A\u001b[J`);
          output.text((isDrawn ? shown : lines).join("\n") || "Nothing here yet.");
          height = Math.max(1, shown.length);
        } else output.event(found);
        before = key;
      }
    } catch (error) {
      if (signal.aborted) break;
      if (!isGone)
        output.note(look.warn(`! the kernel does not answer (${codeOf(error)}). Trying again`));
      [isGone, before, height] = [true, "", 0];
      // intentionally ignored: the next look says whether it is there again
      await kernel.wake().catch(() => undefined);
    }
    // intentionally ignored: Ctrl-C ends the pause with an error, and the loop looks at the signal itself
    await sleep(LOOK_EVERY_MS, undefined, { signal }).catch(() => undefined);
  }
  return EXIT.success;
}

/** What has to be another one before a list that is not drawn in its place comes again: the time alone is none. */
const standOf = ({ sessions, questions }: Conversations) => [
  sessions.map(({ session_id, now }) => [
    session_id,
    now.state === "quiet" ? "works" : now.state,
    now.run?.run_id,
    now.questions.map(({ code }) => code),
    now.asks?.question,
  ]),
  questions.map(({ code }) => code),
];

type Row = Conversations["sessions"][number];

export function conversationsText(
  { sessions, questions }: Conversations,
  look: Look,
  nowMs: number,
): string[] {
  const rows = sessions.map((one) => [
    one.session_id.slice(0, 20),
    wordOf(one, nowMs),
    localTime(one.updated_at),
    basename(one.repo_root ?? one.project_id ?? "") || "no project",
    [one.name, one.now.run?.goal].filter((words) => words != null).join(": "),
  ]);
  const lines = rows.length === 0 ? [] : table(rows, look.width).split("\n");
  // On a narrow terminal each row has a second line for the words of the task.
  const each = lines.length / Math.max(1, rows.length);
  const told = sessions.flatMap((one, at) => [
    ...lines.slice(at * each, (at + 1) * each),
    ...questionLines(one, look),
  ]);
  if (questions.length === 0) return told;
  return [...told, "Of no conversation here:", ...asked(questions, look)];
}

function wordOf({ now: { state, run } }: Row, nowMs: number): string {
  if (state === "waits") return "? waits for you";
  if (state === "empty" || run === null) return "  nothing yet";
  if (state === "works") return `· works, ${duration(nowMs - Date.parse(run.created_at))}`;
  if (state === "quiet") return `· quiet, ${duration(nowMs - Date.parse(run.updated_at))}`;
  if (state === "paused") return "- paused";
  return `${signOf(run)}${stateWords(run)}`;
}

function questionLines({ session_id, now }: Row, look: Look): string[] {
  const { state, run, questions, asks } = now;
  if (state === "gone" && run !== null)
    return [
      `    ${fit(`to go on with it: ${BRAND.command} resume ${shortId(run)}`, look.width - 4)}`,
    ];
  if (asks !== null) return asksLines(session_id, asks, look);
  if (state !== "waits" || run === null) return [];
  if (questions.length > 0) return asked(questions, look);
  const why =
    run.state === "reconciling"
      ? "nobody knows how one of its actions has ended"
      : "it cannot go on without you";
  return [`    ${fit(`${why}: ${BRAND.command} explain ${shortId(run)}`, look.width - 4)}`];
}

function asksLines(session_id: string, { question, choices }: AskedWords, look: Look): string[] {
  const words = [question, ...choices.map((choice, at) => `(${at + 1}) ${choice}`)].join(" ");
  const answer = `${BRAND.command} tell ${session_id.slice(0, 20)} "…"`;
  return [everySignInALine(words), answer].map((line) => `    ${fit(line, look.width - 4)}`);
}

function asked(questions: readonly OpenQuestion[], look: Look): string[] {
  const more = questions.length - MOST_QUESTIONS;
  return [
    ...questions
      .slice(0, MOST_QUESTIONS)
      .map(({ code, summary }) => `    ${fit(`${code} ${summary}`, look.width - 4)}`),
    ...(more > 0 ? [`    and ${more} more`] : []),
  ];
}
