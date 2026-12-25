/**
 * What only a person can say about a reply (plan §13): whether it arrived when the channel cannot tell, and what to do with one that the
 * channel refused. The question waits in the kernel, the answer is written there too, and the worker of the channel acts on it. So an
 * answer counts also when the worker is not running at that moment.
 */
import type { Clock } from "@harness/cron";
import { type JsonValue, type KernelClient, KernelError } from "@harness/protocol";
import { GatewayError } from "./errors.ts";
import { closeRow, dueRows, type Row } from "./outbox.ts";

/** The outbox target of the questions that the owner must answer. */
export const QUESTIONS = "owner/question";
const answersOf = (channel: string): string => `gateway-answer/${channel}`;

export type QuestionReason = "unsure_delivery" | "refused" | "malformed";
/** It has arrived; send it once more; or leave it, and go on with what waits behind it. */
export type OwnerAnswer = "arrived" | "again" | "drop";

/** What the question is about. Each attempt to send is a question of its own, and so is each reason. */
export interface QuestionAbout {
  readonly reason: QuestionReason;
  readonly channel: string;
  readonly chat_id: string;
  readonly reply_key: string;
  /** The part, and the attempt to send it. */
  readonly index: number;
  readonly attempt: number;
}
export interface OpenQuestion extends QuestionAbout {
  readonly outbox_id: string;
  /** The first words of the part, so that the person can look for it. */
  readonly begins: string;
  readonly choices: readonly OwnerAnswer[];
}
export interface GivenAnswer extends QuestionAbout {
  readonly outbox_id: string;
  readonly question_id: string;
  readonly answer: OwnerAnswer;
}

/** A reply that nobody can read cannot be sent, however often. */
const choicesOf = (reason: QuestionReason): readonly OwnerAnswer[] =>
  reason === "malformed" ? ["drop"] : ["arrived", "again", "drop"];

const keyOf = (about: QuestionAbout): string =>
  `ask:${about.reply_key}:${about.reason}:${about.index}:${about.attempt}`;

const BEGINNING = 80;

/** Asks the owner one question. It goes once, however often the worker meets the same trouble. */
export async function askOwner(
  kernel: KernelClient,
  about: QuestionAbout,
  text: string,
  clock: Clock,
): Promise<boolean> {
  const letters = [...text.replace(/\s+/gu, " ").trim()];
  const begins = letters.slice(0, BEGINNING).join("") + (letters.length > BEGINNING ? "…" : "");
  const { created } = await kernel.call("ledger.outbox_enqueue", {
    target: QUESTIONS,
    key: keyOf(about),
    payload: { ...about, begins },
    next_retry_utc: clock.now().toISOString(),
  });
  return created;
}

const REASONS: readonly string[] = ["unsure_delivery", "refused", "malformed"];

function aboutOf(payload: JsonValue): (QuestionAbout & { [key: string]: unknown }) | undefined {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return undefined;
  const row = payload as Record<string, JsonValue>;
  const isOne =
    typeof row.reason === "string" &&
    REASONS.includes(row.reason) &&
    ["channel", "chat_id", "reply_key"].every((name) => typeof row[name] === "string") &&
    ["index", "attempt"].every((name) => Number.isInteger(row[name]));
  return isOne ? (row as unknown as QuestionAbout & { [key: string]: unknown }) : undefined;
}

/** The questions about replies that wait for the owner. Other parts of the harness may ask at the same place, and theirs are left out. */
export async function openQuestions(kernel: KernelClient, clock: Clock): Promise<OpenQuestion[]> {
  return (await dueRows(kernel, QUESTIONS, clock)).flatMap((row) => {
    const about = aboutOf(row.payload);
    if (about === undefined || row.idempotency_key !== keyOf(about)) return [];
    const { reason, channel, chat_id, reply_key, index, attempt } = about;
    const begins = typeof about.begins === "string" ? about.begins : "";
    const { outbox_id } = row;
    const choices = choicesOf(reason);
    return [{ outbox_id, reason, channel, chat_id, reply_key, index, attempt, begins, choices }];
  });
}

/** Writes the answer of the owner down. The first answer counts. The worker acts on it in its next pass. */
export async function answerQuestion(
  kernel: KernelClient,
  questionId: string,
  answer: OwnerAnswer,
  clock: Clock,
): Promise<OpenQuestion> {
  const question = (await openQuestions(kernel, clock)).find((one) => one.outbox_id === questionId);
  if (question === undefined)
    throw new GatewayError("ERR_QUESTION", "no such question waits for an answer");
  if (!question.choices.includes(answer))
    throw new GatewayError(
      "ERR_QUESTION",
      `this question can be answered with ${question.choices.join(", ")}`,
    );
  const { reason, channel, chat_id, reply_key, index, attempt } = question;
  const about = { reason, channel, chat_id, reply_key, index, attempt };
  try {
    await kernel.call("ledger.outbox_enqueue", {
      target: answersOf(channel),
      key: `answer:${keyOf(question)}`,
      payload: { ...about, question_id: questionId, answer },
      next_retry_utc: clock.now().toISOString(),
    });
  } catch (error) {
    if (error instanceof KernelError && error.code === "ERR_COMMAND_CONFLICT")
      throw new GatewayError("ERR_QUESTION", "this question has another answer already");
    throw error;
  }
  await closeRow(kernel, questionId);
  return question;
}

/** The answers that the worker of a channel has not acted on yet. */
export async function givenAnswers(
  kernel: KernelClient,
  channel: string,
  clock: Clock,
): Promise<GivenAnswer[]> {
  return (await dueRows(kernel, answersOf(channel), clock)).flatMap((row: Row) => {
    const about = aboutOf(row.payload);
    if (about === undefined || about.channel !== channel) return [];
    const { question_id, answer } = about;
    if (typeof question_id !== "string") return [];
    if (answer !== "arrived" && answer !== "again" && answer !== "drop") return [];
    return [{ ...(about as QuestionAbout), outbox_id: row.outbox_id, question_id, answer }];
  });
}
