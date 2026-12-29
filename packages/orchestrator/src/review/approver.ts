/**
 * The automatic review (plan §6.2): it stands before the person and answers what fixed rules leave to it. A model says `allow`, `ask` or
 * `deny`. Everything that goes wrong on the way, and everything that cannot be read, is a question for the person. An `allow` counts only
 * when the kernel takes it, and the kernel judges the action itself.
 */
import type { Answer, Approver, Question } from "@harness/tools";
import { commandIn, whyAPerson } from "./command.ts";
import { decisionIn, type ReviewDecision } from "./decision.ts";
import { REVIEW_PROMPT, type ReadFile, reviewText } from "./words.ts";

/** What a model has answered, or why there is no answer. */
export type Said = { readonly model: string; readonly text: string } | { readonly problem: string };

/** How a question was answered without a person, or why it was not. */
export interface ReviewNote extends ReviewDecision {
  readonly summary: string;
  /** Null when no model has answered. */
  readonly model: string | null;
}

export interface Yes {
  readonly question: Question;
  readonly files: readonly ReadFile[];
  readonly model: string;
  readonly reason: string;
}

interface Known {
  readonly model: string;
  readonly reason: string;
  readonly isAllowed: boolean;
}

/** The way to the person. */
export interface PersonApprover extends Approver {
  /**
   * Why every question of this task is theirs now, or null. After their no, and as long as a question waits for them, nobody else answers anything:
   * the same thing can be written in too many ways to say what they have said no to.
   */
  readonly theirWord: string | null;
}

/** What a review needs from the program around it. */
export interface ReviewDesk {
  /** What the person wants, in their words and with nothing that an agent has written. */
  wish(question: Question): Promise<string>;
  /** The files that the command names. A text says why they cannot be judged. */
  files(question: Question, signal: AbortSignal): Promise<readonly ReadFile[] | string>;
  /** One answer of a model that sees these two texts and nothing else. */
  answer(prompt: string, text: string, signal: AbortSignal): Promise<Said>;
  /** Brings the yes to the kernel and gives the ID of the approval. It throws when the kernel does not take it. */
  allow(yes: Yes, signal: AbortSignal): Promise<string>;
  /** Writes down what was decided. */
  tell(note: ReviewNote): Promise<unknown>;
}

/** So many times in a row without a yes, and the person is asked for the rest of the run: one of the two models does not understand the task. */
const MOST_IN_A_ROW = 3;

/** The command and its folder. Whatever else a question says about it, a no is about these. */
const words = ({ request }: Question): string =>
  JSON.stringify([commandIn(request), request?.folder ?? "."]);

export class ReviewingApprover implements Approver {
  readonly #person: PersonApprover;
  readonly #desk: ReviewDesk;
  /** What was allowed or refused already, by all that the model saw. The same question has the same answer, so nobody asks until it is a yes. */
  readonly #known = new Map<string, Known>();
  /** What was left to the person and got no yes, also when nobody was there. No review is asked about it afterwards. */
  readonly #refused = new Set<string>();
  #withoutYes = 0;
  #denied = 0;
  /** One question after the other. A model on this computer answers them one after the other anyway. */
  #last: Promise<unknown> = Promise.resolve();

  constructor(person: PersonApprover, desk: ReviewDesk) {
    this.#person = person;
    this.#desk = desk;
  }

  /** So many times it has said no itself. No person was asked then. */
  get denied(): number {
    return this.#denied;
  }

  ask(question: Question, signal: AbortSignal): Promise<Answer> {
    if (whyAPerson(question) !== null) return this.#toPerson(question, signal);
    const mine = this.#last.then(() => {
      signal.throwIfAborted();
      const { theirWord } = this.#person;
      if (theirWord !== null) return this.#handOver(question, null, theirWord, signal);
      return this.#withoutYes >= MOST_IN_A_ROW || this.#refused.has(words(question))
        ? this.#toPerson(question, signal)
        : this.#review(question, signal);
    });
    this.#last = mine.catch(() => undefined); // intentionally ignored: `mine` reports it to its caller
    return mine;
  }

  async #toPerson(question: Question, signal: AbortSignal): Promise<Answer> {
    const answer = await this.#person.ask(question, signal);
    if (!answer.yes) this.#refused.add(words(question));
    return answer;
  }

  async #review(question: Question, signal: AbortSignal): Promise<Answer> {
    const files = await this.#desk.files(question, signal);
    if (typeof files === "string") return this.#leave(question, null, files, signal);
    const text = reviewText(await this.#desk.wish(question), question, files);
    const known = this.#known.get(text);
    if (known?.isAllowed === true) return this.#allow({ question, files, ...known }, text, signal);
    if (known !== undefined) return this.#deny(question, known);
    const said = await this.#desk.answer(REVIEW_PROMPT, text, signal);
    signal.throwIfAborted();
    if ("problem" in said) return this.#leave(question, null, said.problem, signal);
    const { model } = said;
    const decided = decisionIn(said.text);
    if (decided === null)
      return this.#leave(question, model, "the review gave no answer that can be read", signal);
    const { decision, reason } = decided;
    if (decision === "ask") return this.#leave(question, model, reason, signal);
    if (decision === "allow") return this.#allow({ question, files, model, reason }, text, signal);
    this.#known.set(text, { model, reason, isAllowed: false });
    return this.#deny(question, { model, reason });
  }

  /** It counts each time: an agent that insists gets to the person in the end. */
  async #deny(
    { summary }: Question,
    { model, reason }: Pick<Known, "model" | "reason">,
  ): Promise<Answer> {
    this.#withoutYes += 1;
    this.#denied += 1;
    await this.#desk.tell({ decision: "deny", reason, model, summary });
    return { yes: false, reason: `the automatic review said no: ${reason}` };
  }

  async #allow(yes: Yes, text: string, signal: AbortSignal): Promise<Answer> {
    const { question, model, reason } = yes;
    // The model has thought for a while. The kernel looks too, but it does not hear of a question about a change of a file.
    const { theirWord } = this.#person;
    if (theirWord !== null) return this.#handOver(question, model, theirWord, signal);
    let approvalId: string;
    try {
      approvalId = await this.#desk.allow(yes, signal);
    } catch (error) {
      // Rules, files or the switch may be other ones by now, and then a person decides.
      signal.throwIfAborted();
      const why = error instanceof Error ? error.message : String(error);
      return this.#leave(question, model, `the kernel did not take its yes: ${why}`, signal);
    }
    this.#withoutYes = 0;
    this.#known.set(text, { model, reason, isAllowed: true });
    await this.#desk.tell({ decision: "allow", reason, model, summary: question.summary });
    return { yes: true, approvalId };
  }

  /** The review has no answer. */
  #leave(
    question: Question,
    model: string | null,
    reason: string,
    signal: AbortSignal,
  ): Promise<Answer> {
    this.#withoutYes += 1;
    return this.#handOver(question, model, reason, signal);
  }

  /** The person answers. Where nobody is, that is a no. */
  async #handOver(
    question: Question,
    model: string | null,
    reason: string,
    signal: AbortSignal,
  ): Promise<Answer> {
    await this.#desk.tell({ decision: "ask", reason, model, summary: question.summary });
    const why = `${question.reason}. The automatic review leaves it to you: ${reason}`;
    // It has read this one only, so the later calls come to it at their turn.
    const { alike: _later, ...own } = question;
    return this.#toPerson({ ...own, reason: why }, signal);
  }
}
