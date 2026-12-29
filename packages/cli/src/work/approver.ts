/**
 * Answers for a run that asks (plan §6.2, H12). The question about a command is kept by the kernel, so any surface can answer it: the
 * person here, or `approve` in another terminal. Whoever is first has answered. Where nobody can answer, the answer is no, and the run says
 * at its end that a person was missing.
 */

import { setTimeout as pause } from "node:timers/promises";
import type { PersonApprover } from "@harness/orchestrator";
import {
  type ApprovalQuestion,
  BRAND,
  type ContractTypes,
  type KernelClient,
} from "@harness/protocol";
import type { NewEvent, RunGrant } from "@harness/runtime";
import {
  type Answer,
  type AskedWords,
  type FileAsked,
  filesAsked,
  type Question,
} from "@harness/tools";
import { visible } from "@harness/tools/text";
import { messageOf } from "../cause.ts";
import { FIRST_LINES, filesText } from "../show/asked-files.ts";
import { NOT_ALLOWED } from "../show/events.ts";
import { type Look, wrapped } from "../show/look.ts";
import { questionText } from "../show/question.ts";
import { everySign } from "../show/signs.ts";
import { type Draft, kindOf, kindText } from "./always.ts";
import { alwaysWordsOf } from "./always-words.ts";
import { decisionOn } from "./decision.ts";
import { filesHere, withoutPrivate } from "./files-here.ts";

export type Reply = boolean | "always" | null;

/** What the person decides when it is not whether one act may happen once. Each row has a name and its text, in the language of the person. */
export interface ToDecide {
  readonly title: string;
  readonly rows: readonly (readonly [name: string, text: string])[];
}

/** Whoever sits at this surface. */
export interface Sitting {
  /**
   * Shows the text and asks for a yes. Null: nobody has answered. `always`: they want to see what a yes to all commands like this would be, and that is
   * no yes yet. A surface that draws takes `about` instead of the text.
   */
  ask(text: string, signal: AbortSignal, about: Asked): Promise<Reply>;
  /**
   * Shows a question of the model and reads the answer here, in words. Null or nothing: they give none. Without it the surface shows the question
   * from the record, and its answer comes as a message.
   */
  words?(asked: AskedWords, signal: AbortSignal): Promise<string | null>;
  /** Asks for something that counts from now on. Only a surface has it where nobody but the person can answer. */
  decide?(asked: ToDecide, signal: AbortSignal): Promise<boolean | null>;
  /**
   * The surface, when it is a program that shows the question to somebody, such as an editor. Nothing proves who answers there, and such a
   * program can answer by itself. So a no from there counts and a yes does not (plan §6.2: a client cannot create a right).
   */
  readonly through?: ContractTypes["Surface"];
}

/** Whether somebody sits here whose yes counts. */
export const mayAllow = (sitting: Sitting | null): sitting is Sitting =>
  sitting !== null && sitting.through === undefined;

/** What the text of a question is made of. `kept` is the record of the kernel, or null when the question lives only in this program. */
export interface Asked {
  readonly question: Question;
  readonly kept: ApprovalQuestion | null;
  /** The files that would change, with every line, or null when it is about something else. */
  readonly files: readonly FileAsked[] | null;
  /** The kind of command that the person can allow for good, in words. Without it there is only a yes for this one time. */
  readonly always?: string;
}

/** Where a yes for all commands like this is made and kept (`always.ts`). */
export interface AlwaysDesk {
  /** What it would be, judged by the kernel. It throws the reason when it cannot be. */
  draft(shell: string, signal: AbortSignal): Promise<Draft>;
  /** From here on it counts. */
  keep(draft: Draft): Promise<void>;
}

/** What the person has said and is asked in one task. All runs of the task that this program works on have the same one. */
export class PersonsWord {
  saidNo = false;
  /** So many questions wait for them. */
  waiting = 0;
}

export interface RunApproverOptions {
  readonly system: Pick<KernelClient, "call">;
  /** A connection of the person. Only the answer of somebody who sits here goes over it. */
  readonly owner: () => Promise<Pick<KernelClient, "call">>;
  readonly run: RunGrant["run"];
  readonly sitting: Sitting | null;
  readonly look: Look;
  readonly note: (text: string) => void;
  /** Tells everybody who follows the run. */
  readonly tell: (event: NewEvent) => Promise<unknown>;
  /** How long a question of the kernel waits for another surface when nobody sits here. 0: not at all. */
  readonly patienceMs: number;
  /** That of the task. Without one the run is the whole task. */
  readonly word?: PersonsWord;
  /**
   * A trial (D47): nobody answers, and a question that nobody answers is refused as one for want of a yes, so that the record
   * says the model chose the command.
   */
  readonly trial?: boolean;
  /** Without it a yes is always for one time. */
  readonly always?: AlwaysDesk;
}

const LOOK_EVERY_MS = 400;
/** A question on a screen waits as long as somebody may be away from it. The limits of the run end it earlier. */
const SITTING_MS = 4 * 3_600_000;
/** The shortest life of a question in the kernel. */
const SHORTEST_MS = 1_000;
export const SAID_NO = "the person said no";
const NOBODY = "nobody is here who could allow it";
/**
 * From this question on the model hears that the next way ends as the last one did. A real one has asked for 61 commands in a row, each
 * a little different, because each no spoke of one command. The words stay the same, so that a repeated failure is still the same one.
 */
const FEW = 4;
const NOBODY_COMES = `${NOBODY}, and nobody comes while this run lasts. Every other way to the same thing needs the same yes. Do what needs no yes, or end now and say what you could not do and why.`;

export class RunApprover implements PersonApprover {
  readonly #options: RunApproverOptions;
  readonly #word: PersonsWord;
  /** One question after the other: a person cannot answer two at once. */
  #last: Promise<unknown> = Promise.resolve();
  #unanswered = 0;

  constructor(options: RunApproverOptions) {
    this.#options = options;
    this.#word = options.word ?? new PersonsWord();
  }

  get theirWord(): string | null {
    const { saidNo, waiting } = this.#word;
    if (saidNo)
      return "you have said no in this task, so every command that no rule allows comes to you until your next message";
    return waiting > 0 ? "another question of this task waits for you" : null;
  }

  /** Questions that no person has answered. */
  get unanswered(): number {
    return this.#unanswered;
  }

  ask(question: Question, signal: AbortSignal): Promise<Answer> {
    this.#word.waiting += 1;
    const asked = this.#last.then(() => {
      signal.throwIfAborted();
      const isKept =
        question.inKernel || (question.files !== undefined && question.request !== null);
      return isKept ? this.#inKernel(question, signal) : this.#here(question, signal);
    });
    const mine = asked.finally(() => {
      this.#word.waiting -= 1;
    });
    this.#last = mine.catch(() => undefined); // intentionally ignored: `mine` reports it to its caller
    return mine;
  }

  /** A question that lives only here, for example about an address, or one of a hook. `nobody`: it is refused because nobody can answer it. */
  async #here(question: Question, signal: AbortSignal, nobody = false): Promise<Answer> {
    const { sitting, tell } = this.#options;
    await tell({
      type: "approval_needed",
      payload: {
        ...{ summary: question.summary, reason: question.reason },
        ...(nobody ? { nobody_here: true } : {}),
      },
    });
    if (!mayAllow(sitting)) return this.#answer(null, undefined, signal);
    const { files: told, contract } = question;
    const files =
      told?.change === undefined
        ? null
        : await filesHere(contract.project.root, told.paths, told.change);
    const text = [
      this.#textOf(question),
      ...(files === null ? [] : [filesText(files, this.#options.look, FIRST_LINES)]),
    ].join("\n");
    const yes = await sitting.ask(text, signal, { question, kept: null, files });
    return this.#answer(yes === true || (yes === false ? false : null), undefined, signal);
  }

  async #inKernel(question: Question, signal: AbortSignal): Promise<Answer> {
    const { sitting, tell, note, look, patienceMs } = this.#options;
    const isProven = mayAllow(sitting);
    if (!isProven && patienceMs === 0) {
      // A person can have said yes before this program began, for example to the last question of a run that was cut off.
      const given = await this.#yesFromBefore(question, signal);
      if (given !== null) return given;
      note(look.warn(`? ${NOT_ALLOWED}: ${visible(question.summary)}`));
      // Nothing waits in the kernel for an answer that this run would not hear any more.
      return this.#here(question, signal, true);
    }
    const asked = await this.#create(question);
    const { approval, short_code } = asked;
    const { approval_id } = approval;
    if (approval.status === "approved") return { yes: true, approvalId: approval_id };
    const files = await filesAsked(this.#options.system, approval);
    await tell({
      type: "approval_needed",
      payload: { approval_id, short_code, summary: approval.summary, reason: question.reason },
    });
    if (!isProven) {
      note(look.warn(`? it waits for you: ${BRAND.command} approve ${short_code}`));
      // `approve` shows every line of a change before it asks.
      if (sitting === null) note(questionText(asked, look, files, FIRST_LINES));
    }
    const over = new AbortController();
    const either = AbortSignal.any([signal, over.signal]);
    try {
      const elsewhere = this.#elsewhere(approval_id, either);
      // Where nobody can say yes, the time that the person has given for it runs from the beginning.
      const others = isProven ? [elsewhere] : [elsewhere, this.#late(either)];
      if (sitting === null) return this.#answer(await Promise.race(others), approval_id, signal);
      const here = this.#hear(sitting, question, asked, files, either).then(async (yes) => {
        // Somebody who leaves without an answer leaves the question to the others, as if nobody had been here.
        if (yes === null || (yes && !isProven))
          return Promise.race([elsewhere, this.#late(either)]);
        try {
          await this.#resolve(asked, yes);
          return yes;
        } catch (error) {
          // Somebody else may have answered in the same moment. What the kernel has is the answer.
          note(look.warn(`your answer did not count: ${(error as Error).message}`));
          return elsewhere;
        }
      });
      return this.#answer(await Promise.race([here, ...others]), approval_id, signal);
    } finally {
      over.abort();
    }
  }

  /** What the person here says to this one command. A yes to all like it is asked for in a question of its own, and then it is a yes to this one too. */
  async #hear(
    sitting: Sitting,
    question: Question,
    kept: ApprovalQuestion,
    files: readonly FileAsked[] | null,
    signal: AbortSignal,
  ): Promise<boolean | null> {
    const { look, note } = this.#options;
    const words = alwaysWordsOf(look.language);
    const shell = this.#shellOf(question);
    for (let kind = shell === null ? null : kindOf(shell); ; ) {
      const about = { question, kept, files, ...(kind === null ? {} : { always: kindText(kind) }) };
      // An editor cannot ask for the rest, so it gets every line at once.
      const most = sitting.through === undefined ? FIRST_LINES : Infinity;
      const said = await sitting.ask(questionText(kept, look, files, most), signal, about);
      if (said !== "always") return said;
      const { always: desk } = this.#options;
      if (desk === undefined || shell === null || kind === null) continue;
      try {
        const draft = await desk.draft(shell, signal);
        const isYes = await sitting.decide?.(draft.asked(look.language), signal);
        if (isYes === true) {
          await desk.keep(draft);
          note(look.good(words.kept(draft.kind, draft.id)));
          return true;
        }
        if (signal.aborted || isYes == null) return null;
      } catch (error) {
        if (signal.aborted) return null;
        note(look.warn(visible(messageOf(error))));
        kind = null;
      }
    }
  }

  /**
   * The command, when a rule of the person could answer for it. A rule reaches nothing that only a person may allow each time, and silences no hook. In
   * the mode `ask` it would change nothing, and a job in the background needs an approval of its own.
   */
  #shellOf({ request, contract, ring, byHook, background }: Question): string | null {
    const { always, sitting } = this.#options;
    const isWork = contract.mode === "accept_edits" || contract.mode === "worktree";
    const mayDecide = mayAllow(sitting) && sitting.decide !== undefined;
    if (always === undefined || !mayDecide || !isWork) return null;
    if (ring !== null || byHook === true || background === true || request === null) return null;
    const command = request.permission === "process_exec" ? request.command : undefined;
    return command !== undefined && "shell" in command ? (command.shell ?? null) : null;
  }

  /**
   * A yes to exactly this that nobody has used. Only the kernel can say whether one fits, and it is asked only when this run has one. When none
   * fits, its question waits there for as short as a question can, and this waits with it: no run ends while one is open.
   */
  async #yesFromBefore(question: Question, signal: AbortSignal): Promise<Answer | null> {
    const { system, run } = this.#options;
    const { approvals } = await system.call("run.review", { run_id: run.run_id });
    const isGiven = approvals.answers.some(
      ({ status, used_at }) => status === "approved" && used_at === null,
    );
    if (!isGiven) return null;
    const { approval } = await this.#create(question);
    if (approval.status === "approved") return { yes: true, approvalId: approval.approval_id };
    // intentionally ignored: it ends early when the run is stopped, and then nobody asks for an answer
    await pause(SHORTEST_MS, null, { signal }).catch(() => null);
    return null;
  }

  /** The question as the kernel keeps it. When a person has said yes to exactly this and nobody has used it, that is what it gives. */
  async #create({ request, files, wallMs, background }: Question): Promise<ApprovalQuestion> {
    const { system, run, sitting, patienceMs } = this.#options;
    if (request === null) throw new Error("the kernel is asked about a request only");
    const { run_id, lease_epoch } = run;
    const life_ms = Math.max(SHORTEST_MS, mayAllow(sitting) ? SITTING_MS : patienceMs);
    // Only a command has a time.
    const about = {
      ...(wallMs === undefined ? {} : { wall_ms: wallMs }),
      ...(background === true ? { background: true } : {}),
    };
    return system.call("trust.approval_create", {
      run_id,
      lease_epoch,
      request,
      ...(files === undefined ? about : changeIn(run.contract.project.root, files)),
      life_ms,
    });
  }

  async #resolve({ approval }: ApprovalQuestion, yes: boolean): Promise<void> {
    const owner = await this.#options.owner();
    const { sitting } = this.#options;
    await owner.call("trust.approval_resolve", decisionOn(approval, yes, sitting?.through));
  }

  /** Nobody has answered in the time that the person has given for it. */
  #late(signal: AbortSignal): Promise<null> {
    // intentionally ignored: it ends early when the question is over, and then nobody looks at it
    return pause(this.#options.patienceMs, null, { signal }).catch(() => null);
  }

  /** What somebody at another surface has said. Null: the question is over without an answer. */
  async #elsewhere(approvalId: string, signal: AbortSignal): Promise<boolean | null> {
    const { system, run } = this.#options;
    while (!signal.aborted) {
      const { approvals } = await system.call("run.review", { run_id: run.run_id });
      const given = approvals.answers.find((answer) => answer.approval_id === approvalId);
      if (given !== undefined) return given.status === "approved";
      const isOpen = approvals.questions.some((open) => open.approval.approval_id === approvalId);
      if (!isOpen) return null;
      await pause(LOOK_EVERY_MS, null, { signal }).catch(() => null); // intentionally ignored: the loop looks at the signal
    }
    return null;
  }

  #answer(yes: boolean | null, approvalId: string | undefined, signal: AbortSignal): Answer {
    signal.throwIfAborted();
    if (yes === true) return approvalId === undefined ? { yes } : { yes, approvalId };
    if (yes === false) {
      this.#word.saidNo = true;
      return { yes, reason: SAID_NO };
    }
    this.#unanswered += 1;
    // A trial marks it, so that the learner counts the command as chosen (D47). A run of a person gives the plain no.
    const reason = this.#unanswered < FEW ? NOBODY : NOBODY_COMES;
    return this.#options.trial === true
      ? { yes: false, reason, nobody: true }
      : { yes: false, reason };
  }

  #textOf({ tool, summary, reason, request }: Question): string {
    const { look } = this.#options;
    const paths = request !== null && "paths" in request ? (request.paths ?? []) : [];
    const lines: (readonly [string, string])[] = [
      ["what", summary],
      ...(paths.length === 0 ? [] : [["where", paths.join(", ")] as const]),
      ...(request?.target === undefined ? [] : [["to", request.target] as const]),
      ["why", reason],
      ["asked by", tool],
    ];
    const body = lines.map(([name, text]) => {
      const rows = wrapped(everySign(text), look.width - 11).split("\n");
      return rows
        .map((row, at) => `${look.quiet((at === 0 ? name : "").padEnd(9))}${row}`)
        .join("\n");
    });
    return [look.strong("? may this happen"), ...body].join("\n");
  }
}

/** The lines of a file that may hold keys stay away from every surface. */
const changeIn = (root: string, { paths, change }: NonNullable<Question["files"]>) =>
  change === undefined ? {} : { change: withoutPrivate(root, paths, change) };
