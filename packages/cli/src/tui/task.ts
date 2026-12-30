/** One task on the screen: a run that works in this program, one in the background, or one of somebody else. */
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KernelEvidence } from "@harness/context";
import {
  type ApprovalQuestion,
  BRAND,
  type ContractTypes,
  type KernelClient,
} from "@harness/protocol";
import type { TaskContract } from "@harness/runtime";
import { type FileAsked, filesAsked, togetherIn } from "@harness/tools";
import { oneLine } from "@harness/tools/text";
import { UsageError } from "../errors.ts";
import type { Language } from "../history/language.ts";
import type { KernelDoor } from "../kernel.ts";
import { readModels } from "../models/settings.ts";
import { eventsOf, limitsOf, takenOver } from "../runs.ts";
import { ASKS } from "../show/asked.ts";
import { changeOf } from "../show/asked-files.ts";
import type { RunEvent } from "../show/events.ts";
import { proposedJob } from "../show/proposed-job.ts";
import { doneBy, togetherText } from "../show/question.ts";
import { everySign, everySignInALine } from "../show/signs.ts";
import { isDone } from "../undone.ts";
import { alwaysWordsOf } from "../work/always-words.ts";
import type { Asked, Sitting, ToDecide } from "../work/approver.ts";
import type { Afterwards, Stage } from "../work/attend.ts";
import { decisionOn } from "../work/decision.ts";
import { foundBy } from "../work/found.ts";
import { taskWordsOf } from "../work/job-words.ts";
import { chooseModel } from "../work/provider.ts";
import { scopeOf } from "../work/scope.ts";
import { storyOf } from "../work/story.ts";
import type { TaskServers } from "../work/task-servers.ts";
import { Before } from "./changes.ts";
import { onceMore, whyOf } from "./once-more.ts";
import { rowsOf, rowsOfAsk, rowsOfJob, type Said, type Shown, withRow } from "./question.ts";
import type { View } from "./view.ts";

export type Contract = TaskContract;
type Run = ContractTypes["Run"];
/** `here`: it works in this program and ends with it. `background`: in one of its own. `elsewhere`: somebody else has it. */
export type How = "here" | "background" | "elsewhere";
/** Shows a question and waits for its answer. Null: nobody has answered. */
export type Ask = (shown: Shown, signal: AbortSignal) => Promise<Said>;

export interface Begun {
  readonly contract: Contract;
  readonly runId: string;
  readonly sessionId: string;
  /** `provider/model`. */
  readonly model: string;
  /** What the conversation may change, also when this run is a plan. */
  readonly scope: readonly string[];
  /** Set when a helper of a file does this one task (`@NAME`): the model with which the conversation goes on. */
  readonly byHelper?: { readonly talkModel: string | null };
}

export interface TaskOptions {
  readonly how: How;
  /** The words of the person, or null when the contract has them. */
  readonly goal: string | null;
  readonly view: View;
  readonly kernel: KernelDoor;
  readonly ask: Ask;
  readonly onBegin: (begun: Begun) => void;
  /** What the harness still does of its own when this task is over. */
  readonly onAfterwards?: (work: Afterwards) => void;
  /** The model asks the person something, now. */
  readonly onAsks?: () => void;
  /** The run whose words the person has got back. */
  readonly takenBack?: string | null;
}

/** A question that is older stands in a record that is read again, and nobody is called for it. */
const JUST_NOW_MS = 60_000;

/** After a look at the files the next one waits this many times as long as it took. */
const REST = 4;

export class Task {
  readonly how: How;
  /** Stops a task that works here. */
  readonly stop = new AbortController();
  readonly #options: TaskOptions;
  readonly #looking = new AbortController();
  readonly #begun = Promise.withResolvers<Begun | null>();
  readonly #ended = Promise.withResolvers<void>();
  #known: Begun | null = null;
  #isStopping = false;
  /** What has still to be shown, in its order. Null: everything is. */
  #late: Promise<void> | null = null;
  /** Something of a model has come. */
  #hasHeard = false;
  /** A function: what the run has found stands in its record, and that is read when the first change has to be shown. */
  #before: Before | (() => Promise<Before>) | null = null;
  /** The project folder of the task: the file names of its changes link to it. */
  #root: string | null = null;
  #keep: string | null = null;
  #written = new Set<string>();
  #looks: Promise<void> | null = null;
  #servers: TaskServers | null = null;
  /** The questions of a run elsewhere that were brought to the person here, one look after the other. */
  readonly #asked = new Set<string>();
  #gathered: Promise<unknown> = Promise.resolve();

  constructor(options: TaskOptions) {
    this.#options = options;
    this.how = options.how;
  }

  /** What there is of the run, or null as long as it has not begun. */
  get known(): Begun | null {
    return this.#known;
  }
  /** Null when it has ended before a run was there. */
  get begun(): Promise<Begun | null> {
    return this.#begun.promise;
  }
  get ended(): Promise<void> {
    return this.#ended.promise;
  }
  get isStopping(): boolean {
    return this.#isStopping;
  }
  /** The person has stopped it, and until then no model had said or done anything. */
  get isTakenBack(): boolean {
    return this.#isStopping && !this.#hasHeard;
  }

  /** The servers of a task that works in this program. Null for one that works in another program, and before it works. */
  get servers(): TaskServers | null {
    return this.#servers;
  }

  /** What `attend` tells and asks while the run works here. */
  get stage(): Stage {
    const sitting: Sitting = {
      ask: async (_text, signal, asked) => this.#options.ask(await this.#shown(asked), signal),
      decide: async ({ title, rows }, signal) =>
        yesOrNo(await this.#options.ask(shownRows(title, rows), signal)),
    };
    return {
      sitting,
      takenBack: this.#options.takenBack ?? null,
      begins: async ({ grant: { run }, model, asHelper, talkModel }) => {
        const { contract, run_id: runId, session_id: sessionId } = run;
        const system = await this.#options.kernel.system();
        const scope = await scopeOf(system, sessionId, contract);
        const byHelper = { talkModel: talkModel === undefined ? model : talkModel };
        const begun = { contract, runId, sessionId, model, scope };
        await this.#begins(asHelper === undefined ? begun : { ...begun, byHelper }, run, true);
        // It can have worked before, in a program that is gone.
        for await (const event of eventsOf(system, runId, run.last_seq))
          this.#options.view.hasUsed(event);
      },
      goesOver: async (notice) => {
        await this.#finish();
        this.#options.view.goesOver(notice);
      },
      hasServers: (servers) => {
        this.#servers = servers;
      },
      afterwards: (work) => this.#options.onAfterwards?.(work),
      show: (event) => this.#inOrder(event),
      endText: () => undefined,
    };
  }

  /** The time of a run counts from its beginning, whoever goes on with it. */
  async #begins(begun: Begun, run: Run, isHere: boolean): Promise<void> {
    const { view, kernel, goal, onBegin } = this.#options;
    const { contract, runId, model } = begun;
    const window = await windowOf(kernel, model);
    const caps = await limitsOf(await kernel.system(), run);
    // Who goes on with the run on the screen, or with the task, does not say its goal twice.
    const isSaid = view.runId === runId || this.#known !== null;
    this.#known = begun;
    await this.#look(contract, isHere);
    const words = isSaid ? null : (goal ?? contract.goal);
    const startedAt = Date.parse(run.created_at);
    view.begins({ runId, goal: words, contextWindow: window, startedAt });
    this.#begun.resolve(begun);
    // The next task gets all the limits again, and not what this one has left.
    onBegin({ ...begun, contract: { ...contract, caps } });
  }

  /** The files as they are now. For a run in the background, before it begins. */
  async lookAt(root: string): Promise<void> {
    this.#before = await Before.look(root, await this.#folder());
  }

  /** The state before the run. When it works already, only a copy of its own says what was there before. */
  async #look({ run_id, project, mode, base_revision }: Contract, isHere: boolean): Promise<void> {
    this.#root = project.root;
    if (mode === "worktree")
      this.#before = async () => {
        const found = await foundBy(await this.#options.kernel.system(), run_id);
        return Before.clean(project.root, base_revision ?? null, undefined, found);
      };
    else if (isHere) await this.lookAt(project.root);
  }

  /** Copies of files that no commit has. Nobody else can read them, and they go with the task. */
  async #folder(): Promise<string> {
    this.#keep ??= await mkdtemp(join(tmpdir(), `${BRAND.command}-`));
    return this.#keep;
  }

  /** Words from another terminal are read from the record first, and what comes after them waits for that. */
  #inOrder(event: RunEvent): void {
    if (this.#late === null && !this.#isFromElsewhere(event)) {
      this.#show(event);
      return;
    }
    const before = this.#late ?? Promise.resolve();
    const late = before.then(async () => {
      const told = await this.#options.kernel
        .system()
        .then((system) => this.#withWords(system, event))
        // intentionally ignored: the record has the words, and the run has read them
        .catch(() => event);
      this.#show(told);
      if (this.#late === late) this.#late = null;
    });
    this.#late = late;
  }

  #isFromElsewhere({ payload }: RunEvent): boolean {
    const { role, delivers } = payload as { readonly role?: string; readonly delivers?: string };
    return role === "steer" && !this.#options.view.waiting.some(({ id }) => id === delivers);
  }

  #show(event: RunEvent): void {
    this.#options.view.show(event);
    if (event.event_type === "tool_result") this.#changesSoon();
    const { phase } = event.payload as { readonly phase?: unknown };
    if (
      event.event_type === "token_delta" ||
      event.event_type === "tool_start" ||
      phase === "answer"
    )
      this.#hasHeard = true;
    if (phase === ASKS && Date.now() - Date.parse(event.ts_utc) < JUST_NOW_MS)
      this.#options.onAsks?.();
  }

  /** Looks at the files while the task works. One look at a time, and never more looking than working. */
  #changesSoon(): void {
    if (this.#looks !== null || this.#before === null) return;
    const { signal } = this.#looking;
    this.#looks = (async () => {
      const began = performance.now();
      await this.#changes();
      await rest(REST * (performance.now() - began), signal);
      this.#looks = null;
    })().catch(() => {
      // intentionally ignored: the last look at the end tells what is wrong
    });
  }

  async #changes(): Promise<void> {
    if (typeof this.#before === "function") this.#before = await this.#before();
    const before = this.#before;
    if (before === null) return;
    this.#options.view.changed(
      await onceMore(() => before.changes([...this.#written])),
      this.#root,
    );
  }

  /** Follows a run that another program works on, to its end. False when nobody looks any more, or when it did not succeed. */
  async follow(first: string): Promise<boolean> {
    const system = await this.#options.kernel.system();
    for (let runId = first; ; ) {
      await this.#beginsAgain(system, runId);
      if (!(await this.#followOne(system, runId))) return false;
      const run = await system.call("run.get", { run_id: runId });
      // When another model took the task over, the task has not ended.
      const next = await takenOver(system, run);
      if (next === null) return isDone(run);
      await this.#finish();
      runId = next;
    }
  }

  /** False when nobody looks any more. */
  async #followOne(system: KernelClient, runId: string): Promise<boolean> {
    const { signal } = this.#looking;
    let answering: AbortController | null = null;
    for await (const event of system.follow(runId, 0, { signal })) {
      this.#show(await this.#withWords(system, event));
      const { approval_id: id, reason } = event.payload as {
        approval_id?: string;
        reason?: string;
      };
      if (event.event_type === "approval_needed" && id !== undefined) {
        // Several questions can come at once, and all of them are over when the run goes on.
        answering ??= new AbortController();
        const over = AbortSignal.any([signal, answering.signal]);
        void this.#answers(id, reason ?? "", over).catch((error: unknown) =>
          this.#options.view.note(`the question cannot be answered here: ${String(error)}`, "bad"),
        );
      } else if (event.event_type.startsWith("tool_")) {
        // The run goes on, so somebody has answered.
        answering?.abort();
        answering = null;
      }
    }
    return !signal.aborted;
  }

  /** Shows what a run has done until now. */
  async readAgain(runId: string): Promise<void> {
    const system = await this.#options.kernel.system();
    await this.#beginsAgain(system, runId);
    for await (const event of eventsOf(system, runId))
      this.#options.view.show(await this.#withWords(system, event));
    const { receipt } = await system.call("run.receipt", { run_id: runId });
    this.#options.view.ends(receipt);
  }

  async #beginsAgain(system: KernelClient, runId: string): Promise<void> {
    const run = await system.call("run.get", { run_id: runId });
    const { contract, session_id: sessionId } = run;
    const { setup } = await storyOf(system, runId);
    const model =
      setup?.model ??
      (await system.call("ledger.session_get", { session_id: sessionId })).model_profile;
    const scope = await scopeOf(system, sessionId, contract);
    await this.#begins({ contract, runId, sessionId, model, scope }, run, false);
  }

  /** Words that were sent from another place are in the record only. */
  async #withWords(system: KernelClient, event: RunEvent): Promise<RunEvent> {
    const { view } = this.#options;
    const payload = event.payload as { role?: string; delivers?: string; message?: string[] };
    const { role, delivers, message } = payload;
    const isKnown = view.waiting.some(({ id }) => id === delivers);
    const project = this.#known?.contract.project.project_id;
    if (role !== "steer" || delivers === undefined || message === undefined || isKnown)
      return event;
    if (project !== undefined)
      view.waits(delivers, await wordsOf(system, project, message), "steer");
    return event;
  }

  /** A question of a run that works in another program. Whoever answers first has answered. */
  async #answers(approvalId: string, reason: string, over: AbortSignal): Promise<void> {
    const owner = await this.#options.kernel.owner();
    const gathered = this.#gathered.then(() => this.#gather(owner, approvalId));
    this.#gathered = gathered.catch(() => undefined); // intentionally ignored: `gathered` reports it below
    const [kept, ...others] = await gathered;
    if (kept === undefined || this.#known === null) return;
    const files: FileAsked[] = [];
    for (const { approval } of [kept, ...others])
      files.push(...((await filesAsked(owner, approval)) ?? []));
    const { view } = this.#options;
    const shown = {
      ...ofKernel(kept, this.#known.contract, reason, others, view.language),
      ...shownFiles(files, view),
    };
    const yes = yesOrNo(await this.#options.ask(shown, over));
    if (yes === null || over.aborted) return;
    for (const { approval } of [kept, ...others])
      await owner.call("trust.approval_resolve", decisionOn(approval, yes));
  }

  /** This question and those that came with it, when nobody was asked about it here yet. */
  async #gather(owner: KernelClient, approvalId: string): Promise<readonly ApprovalQuestion[]> {
    if (this.#asked.has(approvalId)) return [];
    const { questions } = await owner.call("trust.approval_list", {});
    const kept = questions.find(({ approval }) => approval.approval_id === approvalId);
    if (kept === undefined) return [];
    const key = togetherIn(kept.approval);
    const others = questions.filter(
      (one) => one !== kept && key !== null && togetherIn(one.approval) === key,
    );
    for (const { approval } of [kept, ...others]) this.#asked.add(approval.approval_id);
    return [kept, ...others];
  }

  async #shown({ question, kept, files, always, others }: Asked): Promise<Shown> {
    const { contract } = question;
    if (kept !== null) {
      const changes = shownFiles(files, this.#options.view);
      const shown = {
        ...ofKernel(kept, contract, question.reason, others, this.#options.view.language),
        ...changes,
      };
      if (always === undefined) return shown;
      const { always: name, offer } = alwaysWordsOf(this.#options.view.language);
      const row = { name, text: everySignInALine(offer(always)) };
      return { ...shown, rows: withRow(shown.rows, row), always: true };
    }
    return {
      runId: contract.run_id,
      ...shownFiles(files, this.#options.view),
      rows: () => rowsOfAsk(question, contract.editable_scope, this.#options.view.language),
    };
  }

  /** Asks the run to end. What it has begun is brought to an end first. */
  askToStop(onError: (error: unknown) => void): void {
    if (this.#isStopping) return;
    this.#isStopping = true;
    // One for the background is taken back as long as nobody works on it.
    this.stop.abort();
    if (this.how === "elsewhere") this.stopLooking();
    if (this.how === "background")
      void this.#begun.promise.then((begun) => this.#cancel(begun)).catch(onError);
  }

  async #cancel(begun: Begun | null): Promise<void> {
    if (begun === null) return;
    const owner = await this.#options.kernel.owner();
    await owner.call("run.cancel", { command_id: randomUUID(), run_id: begun.runId });
  }

  /** The run goes on without this screen. */
  stopLooking(): void {
    this.#looking.abort();
  }

  /** For a program that ends at once, when nobody waits for `end`. */
  dropCopies(): void {
    if (this.#keep !== null) rmSync(this.#keep, { recursive: true, force: true });
  }

  /** The last look at the files of a run, and its receipt. */
  async #finish(): Promise<void> {
    await this.#late;
    if (this.#known === null) return;
    const { view, kernel } = this.#options;
    const owner = await kernel.owner();
    const { run, effects } = await owner.call("run.review", { run_id: this.#known.runId });
    for (const { kind, state, target } of effects)
      if (kind === "file_write" && state !== "prepared") this.#written.add(target);
    // What cannot be shown takes nothing away from the result.
    await this.#changes().catch((error: unknown) =>
      view.note(`what was changed cannot be shown: ${oneLine(whyOf(error), 200)}`, "warn"),
    );
    view.ends(run.receipt ?? null);
  }

  async end(): Promise<void> {
    const { view } = this.#options;
    try {
      const isLeft = this.#looking.signal.aborted;
      this.#looking.abort();
      await this.#looks;
      // Without a beginning there is no end, and the numbers of the run before stay.
      if (this.#known === null) return;
      if (isLeft) return view.ends(null);
      await this.#finish();
    } catch {
      // intentionally ignored: whoever works on the task has told why the kernel does not answer
      view.ends(null);
    } finally {
      if (this.#keep !== null) await rm(this.#keep, { recursive: true, force: true });
      this.#begun.resolve(null);
      this.#ended.resolve();
    }
  }
}

/** So often it is looked whether a question of another program still waits. */
const STILL_WAITS_MS = 1_000;

/** Shows a question of any run and gives the answer to the kernel. `over`: it was answered elsewhere, or its time or its run has ended. */
export async function answer(
  kernel: KernelDoor,
  kept: ApprovalQuestion,
  ask: Ask,
  language: Language,
): Promise<boolean | "over" | null> {
  const owner = await kernel.owner();
  const { approval_id } = kept.approval;
  const shown = await shownOf(owner, kept, language);
  if (shown === null) throw new UsageError("this question belongs to no run");
  const over = new AbortController();
  const look = async () => {
    const { questions } = await owner.call("trust.approval_list", {});
    if (!questions.some(({ approval }) => approval.approval_id === approval_id)) over.abort();
  };
  const looking = setInterval(() => {
    // intentionally ignored: whoever cannot ask the kernel cannot give it an answer either, and that is told
    void look().catch(() => undefined);
  }, STILL_WAITS_MS);
  try {
    const yes = yesOrNo(await ask(shown, over.signal));
    if (over.signal.aborted) return "over";
    if (yes !== null) await owner.call("trust.approval_resolve", decisionOn(kept.approval, yes));
    return yes;
  } finally {
    clearInterval(looking);
  }
}

/** A question as the screen shows it. Null: it belongs to no run, and it is not about a job that a run proposes either. */
async function shownOf(
  owner: KernelClient,
  kept: ApprovalQuestion,
  language: Language,
): Promise<Shown | null> {
  const { run_id, payload } = kept.approval;
  if (run_id !== undefined)
    return {
      ...ofKernel(kept, (await owner.call("run.get", { run_id })).contract, ""),
      ...shownFiles(await filesAsked(owner, kept.approval), { language }),
    };
  if (proposedJob(kept) === null) return null;
  return {
    runId: String(payload.run_id),
    title: taskWordsOf(language).question,
    ...{ change: null, text: null },
    rows: (now, isClose) => rowsOfJob(kept, language, { now, isClose }),
  };
}

/** Where a question has no third answer, no surface gives one. */
const yesOrNo = (said: Said): boolean | null => (said === "always" ? null : said);

/** What the person decides when it is not whether one act may happen once. */
export function shownRows(title: string, rows: ToDecide["rows"]): Shown {
  // The words can come from a file of a project, and a terminal would obey what stands in them.
  const seen = rows.map(([name, text]) => ({
    name: everySignInALine(name),
    text: text.split("\n").map(everySign).join("\n"),
  }));
  return { runId: "", title, rows: () => seen, change: null, text: null };
}

/** The files of a question with their lines, below what the question says. */
function shownFiles(
  files: readonly FileAsked[] | null,
  view: { readonly language: Language },
): Pick<Shown, "change" | "others" | "text"> {
  const [change = null, ...others] = (files ?? []).map((file) => changeOf(file, view));
  return { change, others, text: null };
}

const ofKernel = (
  kept: ApprovalQuestion,
  contract: Contract,
  reason: string,
  alike: readonly ApprovalQuestion[] = [],
  language: Language = "en",
): Shown => ({
  runId: contract.run_id,
  change: null,
  text: null,
  rows: (now, isClose) => {
    const context = { reason, scope: contract.editable_scope, now, isClose, language };
    const [what, ...rest] = rowsOf(kept, context);
    if (what === undefined || alike.length === 0) return rowsOf(kept, context);
    const others = alike.map((one) => ({ name: what.name, text: everySign(doneBy(one)) }));
    const all = { name: "together", text: togetherText(1 + alike.length, language) };
    return [what, ...others, all, ...rest];
  },
});

/** What the model can read at once. Null when it is not set up any more. */
async function windowOf(kernel: KernelDoor, model: string): Promise<number | null> {
  try {
    return chooseModel(await readModels(kernel.appHome), model).info.contextWindow;
  } catch {
    // intentionally ignored: only the part that is used cannot be said then
    return null;
  }
}

/** The words of a message as the record has it. */
async function wordsOf(
  system: KernelClient,
  projectId: string,
  handles: readonly string[],
): Promise<string> {
  const { content } = JSON.parse(await new KernelEvidence(system).read(projectId, handles)) as {
    content: string | readonly { readonly text?: string }[];
  };
  return typeof content === "string" ? content : content.map(({ text }) => text ?? "").join("");
}

/** Waits, and ends at once when nobody looks any more. */
function rest(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((done) => {
    const timer = setTimeout(done, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        done();
      },
      { once: true },
    );
  });
}
