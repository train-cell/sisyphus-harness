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
  KernelError,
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
import { type Draft, type Kind, kindOf, kindText } from "./always.ts";
import { alwaysWordsOf } from "./always-words.ts";
import { decisionOn } from "./decision.ts";
import { filesHere, withoutPrivate } from "./files-here.ts";
import { type Given, GivenAnswers } from "./given.ts";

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
  /** The files that would change, with every line, or null when it is about something else. Those of `others` are among them. */
  readonly files: readonly FileAsked[] | null;
  /** The questions of later calls that the same answer is for (plan §6.2, D291). The surface shows each of them whole. */
  readonly others: readonly ApprovalQuestion[];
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

/** A question of one call that the kernel keeps. */
interface Kept {
  readonly question: Question;
  readonly asked: ApprovalQuestion;
  readonly files: readonly FileAsked[] | null;
}

/** What the person has said and is asked in one task. All runs of the task that this program works on have the same one. */
export class PersonsWord {
  saidNo = false;
  /** So many questions wait for them. */
  waiting = 0;
  /** What nobody has answered and what would have needed nobody with a rule or another mode. */
  readonly spared = { command: false, file: false };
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

/**
 * The command, when a rule can reach it. None reaches what only a person may allow each time, none silences a hook, and a job in the background
 * needs an approval of its own.
 */
function ruled({ request, ring, byHook, background }: Question): string | null {
  if (ring !== null || byHook === true || background === true || request === null) return null;
  const command = request.permission === "process_exec" ? request.command : undefined;
  return command !== undefined && "shell" in command ? (command.shell ?? null) : null;
}

/** A change of files that is asked about for the sake of the mode alone. */
const isPlainChange = ({ files, contract, ring, byHook, request }: Question): boolean =>
  contract.mode === "ask" &&
  files?.change !== undefined &&
  ring === null &&
  byHook !== true &&
  request !== null;

export class RunApprover implements PersonApprover {
  readonly #options: RunApproverOptions;
  readonly #word: PersonsWord;
  /** One question after the other: a person cannot answer two at once. */
  #last: Promise<unknown> = Promise.resolve();
  #unanswered = 0;
  readonly #answers: GivenAnswers;
  /** What was said to a call before its turn, together with one before it. Null: nobody has answered it. */
  readonly #early = new Map<string, boolean | null>();

  constructor(options: RunApproverOptions) {
    this.#options = options;
    this.#word = options.word ?? new PersonsWord();
    this.#answers = new GivenAnswers(options.system, options.run.run_id);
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
    if (!mayAllow(sitting)) return this.#answer(question, null, undefined, signal);
    const { files: told, contract } = question;
    const files =
      told?.change === undefined
        ? null
        : await filesHere(contract.project.root, told.paths, told.change);
    const text = [
      this.#textOf(question),
      ...(files === null ? [] : [filesText(files, this.#options.look, FIRST_LINES)]),
    ].join("\n");
    const yes = await sitting.ask(text, signal, { question, kept: null, files, others: [] });
    return this.#answer(
      question,
      yes === true || (yes === false ? false : null),
      undefined,
      signal,
    );
  }

  async #inKernel(question: Question, signal: AbortSignal): Promise<Answer> {
    const { sitting, note, look, patienceMs } = this.#options;
    const isProven = mayAllow(sitting);
    if (!isProven && patienceMs === 0) {
      // A person can have said yes before this program began, for example to the last question of a run that was cut off.
      const given = await this.#yesFromBefore(question, signal);
      if (given !== null) return given;
      note(look.warn(`? ${NOT_ALLOWED}: ${visible(question.summary)}`));
      // Nothing waits in the kernel for an answer that this run would not hear any more.
      return this.#here(question, signal, true);
    }
    // A yes from before is an approval in the kernel, as long as it is still about exactly this. A no and no answer count for this call as they are.
    const early = question.call === undefined ? undefined : this.#early.get(question.call);
    if (early === false || early === null) return this.#answer(question, early, undefined, signal);
    const first = await this.#keep(question);
    const { approval_id, status } = first.asked.approval;
    if (status === "approved") return { yes: true, approvalId: approval_id };
    const all = [first, ...(await this.#later(question, approval_id, signal))];
    const given = await this.#hearAll(all, signal);
    for (const { question: later, asked } of all.slice(1))
      if (later.call !== undefined)
        this.#early.set(later.call, given.get(asked.approval.approval_id) ?? null);
    return this.#answer(question, given.get(approval_id) ?? null, approval_id, signal);
  }

  /** The questions of the calls behind this one that one yes can be for. All of them wait in the kernel at once, each with a code of its own. */
  async #later(first: Question, firstId: string, signal: AbortSignal): Promise<Kept[]> {
    // An editor asks one question after the other, and its yes counts for none.
    if (first.alike === undefined || this.#options.sitting?.through !== undefined) return [];
    const kept: Kept[] = [];
    const ids = new Set([firstId]);
    for (const question of await first.alike(signal)) {
      if (question.call === undefined || this.#early.has(question.call)) continue;
      const one = await this.#keep(question).catch(notNow);
      const id = one?.asked.approval.approval_id;
      // The same words twice are one question in the kernel, and its yes is for one call.
      if (one === null || id === undefined || ids.has(id)) continue;
      if (one.asked.approval.status === "approved") continue;
      ids.add(id);
      kept.push(one);
    }
    return kept;
  }

  /** Waits until each of them has an answer, or nobody comes. So nothing changes under one that still waits. */
  async #hearAll(all: readonly Kept[], signal: AbortSignal): Promise<Given> {
    const { sitting, tell, note, look } = this.#options;
    const isProven = mayAllow(sitting);
    for (const { question, asked } of all) {
      const { approval, short_code } = asked;
      const { approval_id, summary } = approval;
      await tell({
        type: "approval_needed",
        payload: { approval_id, short_code, summary, reason: question.reason },
      });
    }
    for (const { asked, files } of isProven ? [] : all) {
      note(look.warn(`? it waits for you: ${BRAND.command} approve ${asked.short_code}`));
      // `approve` shows every line of a change before it asks.
      if (sitting === null) note(questionText(asked, look, files, FIRST_LINES));
    }
    const ids = all.map(({ asked }) => asked.approval.approval_id);
    const over = new AbortController();
    const either = AbortSignal.any([signal, over.signal]);
    try {
      const elsewhere = this.#answers.all(ids, either);
      // Where nobody can say yes, the time that the person has given for it runs from the beginning.
      const others = isProven ? [elsewhere] : [elsewhere, this.#late(ids, either)];
      if (sitting === null) return await Promise.race(others);
      const here = this.#hear(sitting, all, either).then(async (yes) => {
        // Somebody who leaves without an answer leaves the question to the others, as if nobody had been here.
        if (yes === null || (yes && !isProven))
          return Promise.race([elsewhere, this.#late(ids, either)]);
        let isAll = true;
        for (const { asked } of all)
          try {
            await this.#resolve(asked, yes);
          } catch (error) {
            // Somebody else may have answered in the same moment. What the kernel has is the answer.
            note(look.warn(`your answer did not count: ${(error as Error).message}`));
            isAll = false;
          }
        return isAll ? new Map(ids.map((id) => [id, yes])) : elsewhere;
      });
      return await Promise.race([here, ...others]);
    } finally {
      over.abort();
    }
  }

  /**
   * What the person here says to all of them. A yes to all commands like these is asked for in a question of its own, and then it is a yes to these too.
   */
  async #hear(
    sitting: Sitting,
    all: readonly Kept[],
    signal: AbortSignal,
  ): Promise<boolean | null> {
    const { look, note } = this.#options;
    const words = alwaysWordsOf(look.language);
    const [first, ...rest] = all;
    if (first === undefined) return null;
    const { question, asked: kept } = first;
    const others = rest.map(({ asked }) => asked);
    const found = all.flatMap(({ files }) => files ?? []);
    const files = first.files === null ? null : found;
    const shell = this.#shellOf(question);
    for (let kind = this.#kindOf(all); ; ) {
      const always = kind === null ? {} : { always: kindText(kind) };
      const about = { question, kept, files, others, ...always };
      // An editor cannot ask for the rest, so it gets every line at once.
      const most = sitting.through === undefined ? FIRST_LINES : Infinity;
      const said = await sitting.ask(questionText(kept, look, files, most, others), signal, about);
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

  /** The kind of command that all of them are, when a rule of the person could answer for each. */
  #kindOf(all: readonly Kept[]): Kind | null {
    const kinds = all.map(({ question }) => {
      const shell = this.#shellOf(question);
      return shell === null ? null : kindOf(shell);
    });
    const [first = null] = kinds;
    return kinds.every((kind) => kind?.id === first?.id) ? first : null;
  }

  /**
   * The command, when the person can say here that a rule answers for it from now on. In the mode `ask` it would change nothing.
   */
  #shellOf(question: Question): string | null {
    const { always, sitting } = this.#options;
    const { mode } = question.contract;
    const isWork = mode === "accept_edits" || mode === "worktree";
    const mayDecide = mayAllow(sitting) && sitting.decide !== undefined;
    return always === undefined || !mayDecide || !isWork ? null : ruled(question);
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

  async #keep(question: Question): Promise<Kept> {
    const asked = await this.#create(question);
    const isOpen = asked.approval.status !== "approved";
    const files = isOpen ? await filesAsked(this.#options.system, asked.approval) : null;
    return { question, asked, files };
  }

  /** The time that the person has given for an answer is over. What somebody has said until now counts. */
  async #late(ids: readonly string[], signal: AbortSignal): Promise<Given> {
    // intentionally ignored: it ends early when the question is over, and then nobody looks at it
    await pause(this.#options.patienceMs, null, { signal }).catch(() => null);
    return signal.aborted ? new Map() : (await this.#answers.now(ids)).given;
  }

  #answer(
    question: Question,
    yes: boolean | null,
    approvalId: string | undefined,
    signal: AbortSignal,
  ): Answer {
    signal.throwIfAborted();
    if (yes === true) return approvalId === undefined ? { yes } : { yes, approvalId };
    if (yes === false) {
      this.#word.saidNo = true;
      return { yes, reason: SAID_NO };
    }
    this.#unanswered += 1;
    if (ruled(question) !== null) this.#word.spared.command = true;
    if (isPlainChange(question)) this.#word.spared.file = true;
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

/** The kernel does not keep it as things are now. Its call asks at its turn, and hears why. */
function notNow(error: unknown): null {
  if (error instanceof KernelError && error.outcome === "answered") return null;
  throw error;
}

/** The lines of a file that may hold keys stay away from every surface. */
const changeIn = (root: string, { paths, change }: NonNullable<Question["files"]>) =>
  change === undefined ? {} : { change: withoutPrivate(root, paths, change) };
