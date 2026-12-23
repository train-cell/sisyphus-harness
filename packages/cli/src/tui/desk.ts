/**
 * The person's side of a conversation: it begins tasks, brings words to them, stops them, and answers for the screen what is going on.
 * It draws nothing. A task goes through the same commands as on the command line (`run`, `resume`), so both do exactly the same.
 */
import { type ProjectSetup, readOwn, readProject } from "@harness/importers";
import type { KernelClient } from "@harness/protocol";
import { SessionMessages, SessionQueue, SessionTrees } from "@harness/runtime";
import { oneLine } from "@harness/tools/text";
import { readArguments } from "../arguments.ts";
import { codeOf, messageOf } from "../cause.ts";
import type { Invocation } from "../command.ts";
import { run } from "../commands/run.ts";
import { UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import type { Io } from "../io.ts";
import type { KernelDoor } from "../kernel.ts";
import type { Form } from "../output.ts";
import { findRun, shortId } from "../runs.ts";
import type { Look } from "../show/look.ts";
import type { Stage } from "../work/attend.ts";
import type { Caps } from "../work/budget.ts";
import { checksFor, testCommandOf } from "../work/checks.ts";
import { contractOf } from "../work/contract.ts";
import { goOn, patienceOf } from "../work/go-on.ts";
import { type Spelled, spelledOut } from "../work/named.ts";
import { projectAt } from "../work/project.ts";
import { Choices } from "./choices.ts";
import type { Facts } from "./facts.ts";
import { Outlook } from "./outlook.ts";
import { Paper } from "./paper.ts";
import { type Completion, completionsOf, type OwnText, slashIn } from "./slash.ts";
import type { Place } from "./strip.ts";
import { type Ask, type Begun, type Contract, type How, Task } from "./task.ts";
import type { View } from "./view.ts";

/** What the desk needs from whatever draws it. */
export interface Front {
  /** Columns and colors for the text that a command writes. */
  look(): Look;
  readonly ask: Ask;
  /** Gives words back to the line that they were typed in. */
  putBack(text: string): void;
  /** Opens or closes the changes of one file, or of all. */
  toggleChanges(path: string | null): void;
  /** Something beside the view is another one now. */
  changed(): void;
  /** The person wants to leave. */
  leave(): void;
}

/** What a front reads of the desk, and what its keys do there. */
export type SeenDesk = Pick<
  Desk,
  "facts" | "place" | "caps" | "submit" | "queue" | "stop" | "completions"
> & { readonly task: Pick<Task, "how" | "isStopping" | "known"> | null };

export interface DeskOptions {
  readonly io: Io;
  readonly kernel: KernelDoor;
  readonly view: View;
  readonly front: Front;
  readonly folder: string | undefined;
  readonly model: string | undefined;
}

export class Desk {
  readonly view: View;
  readonly choices: Choices;
  readonly kernel: KernelDoor;
  readonly front: Front;
  readonly #io: Io;
  readonly #outlook: Outlook;
  #sessionId: string | null = null;
  #task: Task | null = null;
  /** A command that takes its time, for example one that asks a server. */
  #command: AbortController | null = null;
  /** The screen has closed, so nothing begins any more. */
  #isClosed = false;

  constructor(options: DeskOptions) {
    const { folder, model } = options;
    this.#io = options.io;
    this.kernel = options.kernel;
    this.front = options.front;
    this.view = options.view;
    this.choices = new Choices({ folder, model });
    this.#outlook = new Outlook({
      io: options.io,
      kernel: options.kernel,
      choices: this.choices,
      onChange: () => this.front.changed(),
      isBusy: () => this.#task !== null,
    });
  }

  get facts(): Facts | null {
    return this.#outlook.facts;
  }
  get task(): Task | null {
    return this.#task;
  }
  get sessionId(): string | null {
    return this.#sessionId;
  }
  /** The run on the screen, or the last one of all. */
  get runInSight(): string {
    return this.#task?.known?.runId ?? this.view.runId ?? "last";
  }
  /** What the task on the screen may use, also when it has ended. Before the first one it is what the next one may. */
  get caps(): Caps {
    const { last, caps } = this.choices;
    return (this.#task?.known?.contract ?? last?.contract)?.caps ?? caps;
  }

  get place(): Place | null {
    const facts = this.facts;
    if (facts === null) return null;
    const known = this.#task?.known ?? null;
    const mode = known?.contract.mode ?? this.choices.mode;
    return {
      project: known?.contract.project.display_name ?? facts.project?.ref.display_name ?? "–",
      branch: facts.project?.branch ?? null,
      mode: mode === "sandbox_eval" ? "ask" : mode,
      model: known?.model ?? facts.model?.name ?? null,
      isLocal: known?.contract.privacy.local_only ?? facts.model?.isLocal ?? false,
      isBackground: this.#task === null ? this.choices.isBackground : this.#task.how !== "here",
    };
  }

  /** Files first: they answer at once. The kernel is asked only when there is a model, because without one nothing can begin. */
  async open(sessionId?: string): Promise<void> {
    await this.look();
    if (sessionId !== undefined) await this.goTo(sessionId);
    await this.#outlook.askKernel();
  }

  /** Reads again what the files say. */
  look(): Promise<void> {
    return this.#outlook.look();
  }

  /** Enter: words for the task that works, a command, or a new task. */
  async submit(text: string): Promise<void> {
    if (text.trim() === "") return;
    const called = slashIn(text);
    if (called !== null)
      return this.safely(async () => called.command.run(this, called.words, called.rest));
    if (this.#task !== null) return this.#send(text, "steer");
    return this.#begin(text);
  }

  /** Words for after the task that works. */
  async queue(text: string): Promise<void> {
    if (text.trim() === "") return this.say("say what is to be done after this task");
    const called = slashIn(text);
    if (called !== null) {
      this.front.putBack(text);
      return this.say(`/${called.command.name} is done at once, it does not wait`);
    }
    if (this.#task === null && this.#sessionId === null) return this.#begin(text);
    await this.#send(text, "queue");
    if (this.#task === null) await this.next();
  }

  async #send(text: string, kind: "steer" | "queue"): Promise<void> {
    try {
      // A task that has just been asked for has no place yet to which the words could go.
      const known = (await this.#task?.begun) ?? null;
      const sessionId = known?.sessionId ?? this.#sessionId;
      if (sessionId === null) return this.front.putBack(text);
      const isForRun = kind === "steer" && known !== null;
      // A waiting task is spelled out when it begins. These words are read at once.
      const words = isForRun ? await this.#spelled(text, known.contract.project.root) : null;
      const said = words === null || words.from === null ? text : words.goal.slice(text.length);
      const messages = new SessionMessages(await this.kernel.system(), sessionId);
      const sent = isForRun
        ? await messages.steer(known.runId, said.trim())
        : await messages.queue(text);
      this.view.waits(sent.id, text, sent.kind);
      if (!isForRun || sent.kind === "steer") return;
      this.view.note("the task had ended before it could read this, so it is the next task");
      if (this.#task === null) await this.next();
    } catch (error) {
      this.front.putBack(text);
      this.tell(error);
    }
  }

  /** Takes the last waiting message back into the line. */
  async takeBack(): Promise<void> {
    const last = this.view.waiting.at(-1);
    if (last === undefined || this.#sessionId === null) return this.say("no message waits");
    const messages = new SessionMessages(await this.kernel.system(), this.#sessionId);
    const isBack = await messages.withdraw(last.id);
    this.view.waitsNoMore(last.id);
    if (isBack) this.front.putBack(last.text);
    else this.say("the task has read it already");
  }

  async #begin(goal: string): Promise<void> {
    if (this.facts?.model == null) {
      this.front.putBack(goal);
      return this.say(`nothing has begun: ${this.facts?.modelProblem ?? "no model is set up"}`);
    }
    // On the command line this reads the goal from a pipe, and here is none.
    if (goal.trim() === "-") return this.say("say in your own words what you want");
    const words = [...this.choices.words(this.#sessionId), "--", goal];
    const act = (on: Invocation) => run.run({ ...on, given: readArguments(run, words) });
    await this.works(goal, act, () => {
      this.front.putBack(goal);
      if (goal.startsWith("/")) this.say("/help says what a stroke can begin");
    });
  }

  /** The first task that waits begins, if none works. */
  async next(): Promise<void> {
    const { last, isBackground } = this.choices;
    const sessionId = this.#sessionId;
    if (this.#isClosed || this.#task !== null || last === null || sessionId === null) return;
    if (this.view.waiting.length === 0) return;
    const system = await this.kernel.system();
    const found = await new SessionQueue(system, sessionId).startNext(({ text }, runId) =>
      this.#contractFor(text, runId, sessionId, last.contract),
    );
    if (found === null) return;
    const { message, contract, grant } = found;
    this.view.waitsNoMore(message.id);
    if (grant === null) {
      const id = shortId(contract);
      return this.say(`this task was begun before and has not ended: /resume ${id}`);
    }
    const { nodes } = await new SessionTrees(system).read(sessionId);
    const job = {
      grant,
      model: this.choices.model ?? last.model,
      after: nodes.findLast((node) => node.run_id !== contract.run_id)?.entry.entry_id ?? null,
      hasServers: contract.tool_classes.includes("mcp"),
      goalMessage: message.id,
    };
    await this.works(message.text, (on) => {
      const patienceMs = patienceOf(on.given, isBackground);
      return goOn(on, { ...job, patienceMs }, isBackground);
    });
  }

  /** `/NAME` as the text of the project or of the person that has this name. */
  async #spelled(text: string, root: string): Promise<Spelled> {
    const { appHome } = this.kernel;
    return spelledOut(
      text,
      { name: "project", root, setup: await readProject(root) },
      { name: "own", root: appHome, setup: await readOwn(appHome) },
    );
  }

  /** The words of a message give no right. All but the goal is from the conversation, or from what the person has chosen here. */
  async #contractFor(
    text: string,
    runId: string,
    sessionId: string,
    last: Contract,
  ): Promise<Contract> {
    const { root } = last.project;
    const { mode, caps } = this.choices;
    const { goal } = await this.#spelled(text, root);
    return contractOf({
      runId,
      sessionId,
      project: { ...(await projectAt(root, this.#io.env)), ref: last.project },
      goal,
      mode,
      checks:
        mode === last.mode
          ? last.acceptance_checks
          : checksFor(mode, [], await testCommandOf(root)),
      privacy: last.privacy,
      caps,
      scope: last.mode === "plan" ? [] : last.editable_scope,
      hasServers: last.tool_classes.includes("mcp"),
    });
  }

  /**
   * Begins a run, or goes on with one, and stays with it to its end. `act` is what the command line does for it. In the background it
   * gives the run to a program of its own, which is followed then.
   */
  async works(
    goal: string | null,
    act: (on: Invocation) => Promise<ExitCode>,
    onNothing: () => void = () => undefined,
  ): Promise<void> {
    const how = this.choices.isBackground ? "background" : "here";
    const task = this.#newTask(how, goal);
    const paper = this.paper("jsonl", task.stop.signal);
    let isDone = false;
    try {
      const root = this.facts?.project?.ref.root;
      if (how === "background" && root !== undefined) await task.lookAt(root);
      const exit = await act(staged(paper.invocation(), task.stage));
      const away = how === "background" ? givenAwayIn(paper.text) : null;
      isDone = away === null ? exit === EXIT.success : await task.follow(away);
    } catch (error) {
      await this.#failed(task, error);
      if (task.known === null) onNothing();
    }
    await this.#ended(task);
    if (isDone) await this.safely(() => this.next());
    else if (this.view.waiting.length > 0)
      this.say("a message still waits: /next begins it, /back takes it back");
  }

  /** Follows a run that somebody else works on. */
  async follow(runId: string): Promise<void> {
    const task = this.#newTask("elsewhere", null);
    try {
      await task.follow(runId);
    } catch (error) {
      await this.#failed(task, error);
    }
    if (task.isStopping) this.view.note("the run goes on without this screen");
    await this.#ended(task);
  }

  /** Asks the person. What they refuse is in the conversation, because the run itself does not say what it was. */
  readonly ask: Ask = async (shown, signal) => {
    const yes = await this.front.ask(shown, signal);
    const [effect] = shown.rows(Date.now(), false);
    if (yes === false) this.view.note(`you said no: ${oneLine(effect?.text ?? "", 200)}`);
    return yes;
  };

  #newTask(how: How, goal: string | null): Task {
    const { view, kernel, front } = this;
    const onBegin = (begun: Begun) => this.#hasBegun(begun);
    const task = new Task({ how, goal, view, kernel, ask: this.ask, onBegin });
    this.#task = task;
    front.changed();
    return task;
  }

  #hasBegun({ contract, model, sessionId }: Begun): void {
    this.#sessionId = sessionId;
    this.choices.last = { contract, model };
    this.front.changed();
  }

  async #ended(task: Task): Promise<void> {
    await task.end();
    if (this.#task === task) this.#task = null;
    this.front.changed();
    await this.safely(() => this.look());
    void this.#outlook.askKernel();
  }

  async #failed(task: Task, error: unknown): Promise<void> {
    const id = task.known?.runId;
    const isThere = await this.kernel
      .system()
      .then((system) => system.call("kernel.ping", {}))
      .then(() => true)
      .catch(() => false);
    if (isThere) return this.tell(error);
    // The next action finds a kernel again, or starts one.
    await this.kernel.close();
    const more =
      id === undefined
        ? ""
        : `. What the task has done is in its record. To go on with it: /resume ${shortId({ run_id: id })}`;
    this.view.note(`the kernel has gone (${codeOf(error)})${more}`, "bad");
  }

  /** The first time it asks for a stop. Whoever says it again wants to leave. */
  stop(): "stops" | "leave" | "nothing" {
    if (this.#command !== null) {
      this.#command.abort();
      return "stops";
    }
    const task = this.#task;
    if (task === null) return "nothing";
    if (task.isStopping) return "leave";
    task.askToStop((error) => this.tell(error));
    this.front.changed();
    return "stops";
  }

  /** The screen closes. A task that works here comes to its end first, but not for ever. False: it was still at work. */
  async close(patienceMs: number): Promise<boolean> {
    this.#isClosed = true;
    this.#outlook.close();
    const task = this.#task;
    if (task === null) return true;
    if (task.how !== "here") {
      task.stopLooking();
      return true;
    }
    task.askToStop(() => undefined);
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<boolean>((done) => {
      timer = setTimeout(done, patienceMs, false);
    });
    const isOver = await Promise.race([task.ended.then(() => true), late]);
    clearTimeout(timer);
    return isOver;
  }

  /** Another conversation begins with the next task. */
  async leaveConversation(): Promise<void> {
    this.#sessionId = null;
    this.choices.last = null;
    this.view.wait([]);
    this.view.clear();
    await this.look();
    await this.#outlook.askKernel();
  }

  /** Shows a conversation of before and goes on with it. */
  async goTo(typed: string): Promise<void> {
    const system = await this.kernel.system();
    const { sessions } = await system.call("ledger.session_list", { limit: 500 });
    const like = sessions.filter((one) => one.session_id.startsWith(typed));
    const [session] = like;
    if (session === undefined) throw new UsageError(`there is no session "${typed}"`);
    if (like.length > 1)
      throw new UsageError(
        `"${typed}" is the beginning of ${like.length} sessions. Type more of it`,
      );
    const { session_id } = session;
    this.view.clear();
    this.#sessionId = session_id;
    this.choices.last = null;
    const { runs } = await system.call("run.list", { session_id, limit: 20 });
    for (const { run_id } of runs.toReversed()) await this.#readAgain(run_id);
    await this.#waitingAgain(system, session_id);
    const [last] = runs;
    if (last !== undefined && !HAS_ENDED.has(last.state)) {
      const id = shortId(last);
      this.say(
        `its last run has not ended: /watch ${id} follows it, /resume ${id} goes on with it`,
      );
    }
    await this.look();
  }

  async #readAgain(runId: string): Promise<void> {
    const { view, kernel } = this;
    const onBegin = (begun: Begun) => this.#hasBegun(begun);
    const ask: Ask = async () => null;
    const task = new Task({ how: "elsewhere", goal: null, view, kernel, ask, onBegin });
    await task.readAgain(runId);
  }

  async #waitingAgain(system: KernelClient, sessionId: string): Promise<void> {
    const waiting = await new SessionMessages(system, sessionId).waiting();
    this.view.wait(
      waiting.flatMap(({ id, text, kind }) => (kind === "job" ? [] : [{ id, text, kind }])),
    );
    if (this.view.waiting.length > 0)
      this.say("a message still waits: /next begins it, /back takes it back");
  }

  /** Runs a command of the command line, which Esc stops. */
  async command<T>(act: (stop: AbortSignal) => Promise<T>): Promise<T> {
    const stop = new AbortController();
    this.#command = stop;
    this.front.changed();
    try {
      return await act(stop.signal);
    } finally {
      this.#command = null;
      await this.look();
      void this.#outlook.askKernel();
    }
  }

  paper(form: Form, stop: AbortSignal): Paper {
    return new Paper({
      form,
      stop,
      io: this.#io,
      kernel: this.kernel,
      look: this.front.look(),
      cwd: this.facts?.project?.ref.root ?? this.#io.cwd,
      onNote: (text, tone) => this.view.note(text, tone),
    });
  }

  async runNamed(word: string | undefined): Promise<string> {
    return findRun(await this.kernel.system(), word ?? this.runInSight);
  }

  /** The commands of the table and the texts of the project and of the person, for whoever types. */
  async completions(): Promise<Completion[]> {
    const root = this.facts?.project?.ref.root;
    const own = await readOwn(this.kernel.appHome);
    const project = root === undefined ? null : await readProject(root);
    const of = (setup: ProjectSetup, home: OwnText["home"]): OwnText[] =>
      [...setup.commands, ...setup.skills].map(({ name, description }) => ({
        name,
        description: oneLine(description ?? "", 120),
        home,
      }));
    return completionsOf([...(project === null ? [] : of(project, "project")), ...of(own, "own")]);
  }

  async safely(act: () => Promise<void> | void): Promise<void> {
    try {
      await act();
    } catch (error) {
      this.tell(error);
    }
  }

  /** What the person has to know before they go on. */
  say(text: string): void {
    this.view.note(text, "warn");
  }

  tell(error: unknown): void {
    if (error instanceof UsageError) this.say(messageOf(error));
    else this.view.note(`${messageOf(error)} (${codeOf(error)})`, "bad");
  }
}

const HAS_ENDED: ReadonlySet<string> = new Set([
  "succeeded",
  "failed",
  "cancelled",
  "budget_exhausted",
]);

/** `run`, `resume` and `goOn` hand on what they are called with, so the stage comes to `attend`. */
const staged = (on: Invocation, stage: Stage): Invocation & { readonly stage: Stage } => ({
  ...on,
  stage,
});

/** The run that was given to a program of its own. */
function givenAwayIn(said: string): string | null {
  for (const line of said.split("\n")) {
    if (line === "") continue;
    const { run_id, log } = JSON.parse(line) as { run_id?: unknown; log?: unknown };
    if (typeof run_id === "string" && typeof log === "string") return run_id;
  }
  return null;
}
