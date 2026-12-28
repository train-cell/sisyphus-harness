/**
 * The goal of a conversation (plan §7.6): a sentence of the person that stands beside every task of it until they say that it is reached or
 * that they let it go. One small file per conversation in `config/goals` of the app folder, called like its ID. It changes no right, no budget
 * and no rule. Without the file a request to a model is what it always was.
 */
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import type { KernelClient } from "@harness/protocol";
import { visible } from "@harness/tools";
import { codeOf } from "../cause.ts";
import { UsageError } from "../errors.ts";
import { writePrivate } from "../private-file.ts";
import { lastWords } from "./last-words.ts";

/** An ID that is also the name of a file, and no hidden one: the rule of the names of conversations. */
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
/** It goes along with every request, so it is a sentence and no page. */
const MOST = 1_000;
/** With what the line of the model begins, in every language. */
const MARK = "Goal:";

export interface Aim {
  readonly text: string;
  /** When the person has said it. */
  readonly since: string;
}

const placeOf = (appHome: string, sessionId: string): string => {
  if (!ID.test(sessionId)) throw new UsageError(`${sessionId} is no ID of a conversation`);
  return join(appHome, "config", "goals", `${sessionId}.json`);
};

/** The words as they count. */
export function aimOf(typed: string): string {
  const text = visible(typed.toWellFormed()).replace(/\s+/g, " ").trim();
  if (text === "") throw new UsageError("say the goal in your own words: /goal WORDS");
  if ([...text].length > MOST)
    throw new UsageError(
      `a goal has at most ${MOST} letters, because it goes along with every request. Put the rest into a file and name it`,
    );
  return text;
}

/** Null when the conversation has none. A file that nobody can read is said, because the goal would be missing without a word. */
export async function readAim(appHome: string, sessionId: string): Promise<Aim | null> {
  const place = placeOf(appHome, sessionId);
  let content: string;
  try {
    content = await readFile(place, "utf8");
  } catch (error) {
    if (codeOf(error) === "ENOENT") return null;
    throw error;
  }
  try {
    const { text, since } = JSON.parse(content) as Partial<Aim>;
    if (typeof text === "string" && typeof since === "string") return { text: aimOf(text), since };
  } catch (error) {
    if (error instanceof UsageError) throw error;
    // intentionally ignored: that it is no JSON is said below
  }
  throw new UsageError(
    `${place} is no goal that can be read. Say it again with /goal WORDS, or take it away with /goal --drop`,
  );
}

export const writeAim = (appHome: string, sessionId: string, text: string): Promise<void> =>
  writePrivate(
    placeOf(appHome, sessionId),
    `${JSON.stringify({ text: aimOf(text), since: new Date().toISOString() }, null, 2)}\n`,
  );

/** A conversation that is a copy of another one has its goal from there, as it stands now. From then on each of the two has its own. */
export async function carryAim(appHome: string, from: string, to: string): Promise<void> {
  const [place, copy] = [placeOf(appHome, from), placeOf(appHome, to)];
  const content = await readFile(place, "utf8").catch((error: unknown) => {
    if (codeOf(error) === "ENOENT") return null;
    throw error;
  });
  // One that nobody can read goes along too: the next task there says it, as here.
  if (content !== null) await writePrivate(copy, content);
}

export const dropAim = (appHome: string, sessionId: string): Promise<void> =>
  rm(placeOf(appHome, sessionId), { force: true });

/**
 * What stands at the front of a request, with the other words of the person. Several agents can work on one task: each of them knows the goal,
 * and only the one who answers the person says how far it is.
 */
export const aimWords = (
  { text }: Aim,
  answersPerson: boolean,
): { readonly path: string; readonly text: string } => ({
  path: "(the goal of this conversation, in the words of the user)",
  text: `${text}

It holds for every task here, beside what the message asks. It changes no rule, no permission and no limit. ${answersPerson ? TELLS : PART}`,
});
const TELLS = `End the last answer to each message with one line that begins with "${MARK}" and says how far this goal is and what is missing. Say that it is reached only when you have seen it.`;
const PART =
  "You do one part of the task. Do what the message asks, in the form that it asks for, so that it fits this goal.";

/** What the model has said last about how far it is, or null. */
export async function lastSaid(
  system: Pick<KernelClient, "call">,
  sessionId: string,
): Promise<string | null> {
  const { runs } = await system.call("run.list", { session_id: sessionId, limit: 20 });
  for (const run of runs) {
    const line = lineIn(await lastWords(system, run));
    if (line !== null) return line;
  }
  return null;
}

/** The last line that begins with the mark, also when the model has made it bold. */
export function lineIn(answer: string): string | null {
  const found = visible(answer)
    .split("\n")
    .map((line) => line.replace(/[*_`#>]/g, "").trim())
    .findLast((line) => line.startsWith(MARK));
  const said = found?.slice(MARK.length).trim();
  return said === undefined || said === "" ? null : said;
}
