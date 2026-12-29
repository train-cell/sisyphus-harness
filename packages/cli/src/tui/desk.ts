/**
 * The person's side of a conversation: it begins tasks, brings words to them, stops them, and answers for the screen what is going on.
 * It draws nothing. A task goes through the same commands as on the command line (`run`, `resume`), so both do exactly the same.
 */
import { resolve } from "node:path";
import type { RunSummary } from "@harness/protocol";
import { SessionMessages } from "@harness/runtime";
import { oneLine, visible } from "@harness/tools/text";
import { readArguments } from "../arguments.ts";
import { codeOf } from "../cause.ts";
import type { Invocation } from "../command.ts";
import { run } from "../commands/run.ts";
import { Interrupted, PersonNeeded, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { type Language, languageOf } from "../history/language.ts";
import { inTurn } from "../in-turn.ts";
import type { Io } from "../io.ts";
import type { KernelDoor } from "../kernel.ts";
import { nextStepOf } from "../kernel-start.ts";
import { giveName, idIn, readNames, takeName } from "../names.ts";
import { type Form, withoutHome } from "../output.ts";
import { findRun, hasEnded, isCommandOfPerson, shortId } from "../runs.ts";
import { NO_ANSWER } from "../show/asked.ts";
import { whyIn } from "../show/network.ts";
import type { Asked } from "../work/approver.ts";
import type { Afterwards, Stage } from "../work/attend.ts";
import type { Caps } from "../work/budget.ts";
import type { Copy } from "../work/copy.ts";
import { getReady, type Places } from "../work/copy-command.ts";
import { goOn, patienceOf } from "../work/go-on.ts";
import { homeOfGone, leaveCopyOf } from "../work/leave-copy.ts";
import {
  type Bang,
  bangOf,
  type CommandBefore,
  commandsBefore,
  personCommand,
} from "../work/person-command.ts";
import { type FoundProject, projectAt } from "../work/project.ts";
import { Aftermath } from "./aftermath.ts";
import { Again, againIn, clockPauses, type Pauses, pauseText } from "./again.ts";
import { Choices, type Last } from "./choices.ts";
import type { Copied } from "./clipboard.ts";
import { findConversation } from "./conversation.ts";
import { typedBefore } from "./earlier.ts";
import type { Facts } from "./facts.ts";
import { guessNext } from "./guess.ts";
import { Inside } from "./helpers.ts";
import { startNext } from "./next.ts";
import type { Turn } from "./notice.ts";
import { whyOf } from "./once-more.ts";
import { Outlook } from "./outlook.ts";
import { Paper } from "./paper.ts";
import { Pictures } from "./paste.ts";
import { rowsOfAsk, type Shown } from "./question.ts";
import type { Changed, Reloaded } from "./reload.ts";
import { Replies } from "./reply.ts";
import {
  type Act,
  DEFAULTS,
  type Preferences,
  TERMINAL_FILE,
  type TerminalSettings,
} from "./settings.ts";
import { asTyped, type Completion, completionsOf, type OwnText, slashIn } from "./slash.ts";
import { Speech } from "./speech.ts";
import type { Place } from "./strip.ts";
import { type Ask, type Begun, type How, Task } from "./task.ts";
import type { Theme } from "./theme.ts";
import type { Tone, View } from "./view.ts";
import { NO_SERVERS, spelledIn, textsOf } from "./words.ts";

/** What the desk needs from whatever draws it. */
export interface Front {
  /** Columns and colors for the text that a command writes. */
  look(): Theme;
  readonly ask: Ask;
  /** Gives words back to the line that they were typed in. */
  putBack(text: string): void;
  /** Words that the person has said: they go where the person writes. Without it they come as `putBack` gives them. */
  takeWords?(text: string): void;
  /** The mark of a picture goes where the person writes. Without it no line shows one, and it waits for the next message. */
  takePicture?(mark: string): void;
  /** Opens or closes the changes of one file, or of all. */
  toggleChanges(path: string | null): void;
  /** Something beside the view is another one now. */
  changed(): void;
  /** The person wants to leave. */
  leave(): void;
  /** A guess of the next words can stand in its empty line. Where it cannot, nobody pays for one. */
  readonly takesGuess?: boolean;
  /** Reads what Tab can complete in this project. */
  offer?(root: string): Promise<void>;
  /** One line of a command of the person, at the bottom. Null takes it away. */
  ownLine?(line: string | null): void;
  /** From now on these settings count, as far as the terminal can still change. */
  use?(own: TerminalSettings, preferences: Preferences): void;
}

/** What a front reads of the desk, and what its keys do there. */
export type SeenDesk = Pick<
  Desk,
  | "facts"
  | "place"
  | "caps"
  | "submit"
  | "answerAsked"
  | "queue"
  | "stop"
  | "completions"
  | "typed"
  | "dropGuess"
> & {
  readonly task: Pick<Task, "how" | "isStopping" | "known"> | null;
  readonly again?: Desk["again"];
  readonly speech?: Pick<Speech, "drop" | "now" | "press">;
  readonly replies?: Pick<Replies, "aboutIn">;
  readonly sessionId?: Desk["sessionId"];
  readonly leadBack?: Desk["leadBack"];
};

/** The reason of a run that was refused more money or tokens, by its own limit or by the one of the day or the month. */
const USED_UP = "budget_limit";
/** The day or the month has nothing left, so it did not even begin. */
const NOT_BEGUN = "ERR_BUDGET_EXHAUSTED";

export interface DeskOptions {
  readonly io: Io;
  readonly kernel: KernelDoor;
  readonly view: View;
  readonly front: Front;
  readonly folder: string | undefined;
  readonly model: string | undefined;
  /** The pauses of `/again`. The clock of the screen when none is given. */
  readonly pauses?: Pauses | undefined;
  /** The key of each act of the screen. The keys of the file, or the ones that the program has. */
  readonly keys?: Readonly<Record<Act, string>> | undefined;
  /** Reads the settings of the terminal anew and lets them count. */
  readonly reload?: () => Promise<{
    readonly settings: readonly Changed[];
    readonly keys: Readonly<Record<Act, string>>;
  }>;
  /** The time in milliseconds. */
  readonly clock?: (() => number) | undefined;
  /** Tells the screen that it is the person's turn, and how long the task has run. The screen decides what is said. */
  readonly notify?: ((turn: Turn, elapsedMs: number) => void) | undefined;
  /** Puts words into the clipboard of the person. */
  readonly copy?: ((text: string) => Promise<Copied>) | undefined;
}

export class Desk {
  readonly view: View;
  readonly choices: Choices;
  readonly kernel: KernelDoor;
  readonly front: Front;
  readonly #io: Io;
  readonly #outlook: Outlook;
  /** What the person says into the microphone, after `/speak`. */
  readonly speech: Speech;
  /** What `/paste` has taken out of the clipboard here. */
  readonly pictures = new Pictures();
  /** The answer of before that the next message is about, after `/reply`. */
  readonly replies = new Replies();
  readonly #aftermath = new Aftermath((error) => this.tell(error));
  #guessing: { readonly stop: AbortController; readonly over: Promise<void> } | null = null;
  readonly #inside: Inside;
  #sessionId: string | null = null;
  #name: string | null = null;
  #task: Task | null = null;
  /** The run whose words went back into the line. The next task goes on where that one began. */
  #takenBack: string | null = null;
  /** A command that takes its time, for example one that asks a server. */
  #command: AbortController | null = null;
  /** The conversation with which the screen begins. Words that come before it is there wait for it. */
  #opening: Promise<void> | null = null;
  /** The screen has closed, so nothing begins any more. */
  #isClosed = false;
  /** Words that the person has sent and that are not in the record yet. */
  readonly #onTheirWay = new Set<Promise<void>>();
  /** The `/again` that is on: its pause and its words. */
  #again: Again | null = null;
  readonly #pauses: Pauses;
  readonly #clock: () => number;
  #keys: Readonly<Record<Act, string>>;
  readonly #reload: DeskOptions["reload"];
  /** The texts of the project and of the person, as Tab has them. Null: nobody has asked for them yet. */
  #texts: readonly OwnText[] | null = null;
  readonly #notify: ((turn: Turn, elapsedMs: number) => void) | undefined;
  readonly copy: (text: string) => Promise<Copied>;
  /** When the task on the screen began, while one works. */
  #taskSince: number | null = null;

  constructor(options: DeskOptions) {
    const { folder, model } = options;
    this.#io = options.io;
    this.#pauses = options.pauses ?? clockPauses;
    this.#clock = options.clock ?? Date.now;
    this.#keys = options.keys ?? DEFAULTS.keys;
    this.#reload = options.reload;
    this.speech = new Speech({
      ...{ env: options.io.env, kernel: options.kernel },
      onWords: (text) =>
        options.front.takeWords === undefined
          ? options.front.putBack(text)
          : options.front.takeWords(text),
      onSay: (text) => this.say(text),
      onChange: () => options.front.changed(),
    });
    this.#notify = options.notify;
    this.copy = options.copy ?? (async () => "nowhere");
    this.kernel = options.kernel;
    this.front = options.front;
    this.view = options.view;
    this.choices = new Choices({ folder, model });
    this.#inside = new Inside(options.view, options.kernel, (error) => this.tell(error));
    this.#outlook = new Outlook({
      io: options.io,
      kernel: options.kernel,
      choices: this.choices,
      onChange: () => this.front.changed(),
      isBusy: () => this.#task !== null,
    });
  }

  /** The key of each act of the screen, as the file sets them. */
  get keys(): Readonly<Record<Act, string>> {
    return this.#keys;
  }

  /** The `/again` that is on, if any: its pause, its words, and how long it is until they begin once more. */
  get again(): Pick<Again, "every" | "words" | "leftMs"> | null {
    return this.#again;
  }

  get facts(): Facts | null {
    return this.#outlook.facts;
  }
  get env(): Io["env"] {
    return this.#io.env;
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
      name: this.#name,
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
    this.#opening = this.look().then(() =>
      sessionId === undefined ? undefined : this.goTo(sessionId),
    );
    await this.#opening;
    this.#opening = null;
    await this.#outlook.askKernel();
  }

  /** Reads the files again and asks the kernel again. */
  async askAgain(): Promise<void> {
    await this.look();
    await this.#outlook.askKernel();
  }

  /** Reads again what the files say. */
  look(): Promise<void> {
    return this.#outlook.look();
  }

  /** `/again EVERY WORDS`: a task now, and the same words again after each pause once a task has ended. `off` ends it. */
  async setAgain(text: string): Promise<void> {
    const wish = againIn(text);
    this.#again?.disarm();
    if (wish === "off") {
      this.#again = null;
      return this.say("/again is off");
    }
    if (this.facts?.model == null)
      return this.say(
        `/again has not begun: ${asTyped(this.facts?.modelProblem ?? "no model is set up")}`,
      );
    this.#again = new Again(
      wish,
      this.#pauses,
      this.#clock,
      () => void this.safely(() => this.#fire()),
    );
    this.say(
      `/again: the same words come again every ${pauseText(wish.every)}, once a task has ended`,
    );
    // A task that works now is the first one; its end starts the pause.
    if (this.#task === null) await this.#begin(wish.words);
  }

  /** The pause has ended: the same words begin again, unless the screen has closed. What works now goes first, and then another pause. */
  async #fire(): Promise<void> {
    const again = this.#again;
    if (again === null || this.#isClosed) return;
    if (this.#task !== null || this.#command !== null) return again.arm();
    if (this.facts?.model == null) {
      this.#endAgain("no model is set up any more");
      return;
    }
    await this.#begin(again.words, true);
  }

  #endAgain(why: string): void {
    this.#again?.disarm();
    this.#again = null;
    this.say(`/again stops: ${why}`);
  }

  /** A run has ended while `/again` is on: a stop ends it, three failures in a row or a used-up limit end it, and otherwise the pause starts now. */
  #afterAgain(task: Task, isDone: boolean, isOwnGoal: boolean, error: unknown): void {
    const again = this.#again;
    if (again === null) return;
    // Another goal of the person says nothing about these words.
    const isLast = !isOwnGoal && again.ran(isDone);
    if (task.isStopping || this.#isClosed) this.#endAgain("the task was stopped");
    // The next one would find no more of it than this one.
    else if (codeOf(error) === NOT_BEGUN || (!isDone && this.view.lastReason === USED_UP))
      this.#endAgain("the money or the tokens that it may use are used up");
    else if (isLast) this.#endAgain("it failed three times in a row");
    else again.arm();
  }

  /** The words with what goes along with them: the pictures, and which answer they are about. */
  #outgoing(text: string): string {
    return this.replies.into(this.pictures.into(text), this.#sessionId);
  }

  /** Enter: words for the task that works, a command, or a new task. */
  async submit(text: string): Promise<void> {
    if (text.trim() === "" || (this.#opening !== null && !(await this.#isOpen()))) return;
    const bang = bangOf(text);
    if (bang !== null) return this.safely(() => this.#bang(bang));
    const called = slashIn(text);
    // What comes of the words stands in the conversation, and the person wants to see it.
    if (called?.command.name !== "helpers") this.leadBack();
    if (called !== null)
      return this.safely(async () => called.command.run(this, called.words, called.rest));
    const words = this.#outgoing(text);
    if (this.#task !== null) return this.#send(words, "steer");
    return this.#begin(words);
  }

  /**
   * `! COMMAND` and `!! COMMAND` (M1.9): what the person runs in the project by themselves, as a run of its own in the conversation. Esc stops
   * it. It waits while a task works here, because two runs in one folder would write beside each other.
   */
  async #bang(bang: Bang): Promise<void> {
    if (bang.command === "") return this.say("say which command goes after the bang: ! COMMAND");
    if (this.#task !== null) return this.say("a task works here: the command goes after it");
    const { last } = this.choices;
    const sessionId = this.#sessionId;
    if (sessionId === null || last === null)
      return this.say("a command of yours goes into a conversation: send a task first");
    this.#sayBang(bang);
    await this.command((stop) => this.#runBang(bang, { sessionId, last }, stop));
  }

  #sayBang({ command, tell }: Bang): void {
    this.view.note(`${tell ? "!" : "!!"} ${visible(command)}`, "quiet");
    if (!tell) this.view.note(NOT_TOLD, "quiet");
  }

  async #runBang(
    { command, tell }: Bang,
    { sessionId, last }: { readonly sessionId: string; readonly last: Last },
    stop: AbortSignal,
  ): Promise<void> {
    const printed = this.view.printing();
    const done = await personCommand({
      system: await this.kernel.system(),
      owner: () => this.kernel.owner(),
      appHome: this.kernel.appHome,
      sessionId,
      project: last.contract.project,
      mode: last.contract.mode,
      scope: last.scope,
      privacy: last.contract.privacy,
      command,
      tell,
      // The rules ask the person here, as they ask for a task. A question is shown with the scope of the conversation.
      sitting: {
        ask: (_text, signal, asked) =>
          this.ask(questionOf(asked, last, this.view.language), signal),
      },
      look: this.front.look(),
      note: (text) => this.say(text),
      patienceMs: 0,
      signal: stop,
      says: (lines) => printed.lines(lines),
    });
    printed.ends(done.head, done.ok ? "good" : "bad");
    if (done.tellsPerson !== undefined) this.say(whyIn(done.tellsPerson, this.view.language));
  }

  /** The command of the person for a new copy. Esc stops it like every command. */
  #getReady(copy: Copy, places: Places, last: Last, signal: AbortSignal): Promise<boolean> {
    return getReady(copy, places, {
      ...{ kernel: this.kernel, env: this.#io.env, look: this.front.look(), signal },
      sitting: {
        ask: (_text, end, asked) => this.ask(questionOf(asked, last, this.view.language), end),
      },
      note: (text) => this.say(asTyped(text)),
    });
  }

  /** False when the screen closed before the conversation was there. */
  async #isOpen(): Promise<boolean> {
    // intentionally ignored: whoever has opened it gets the error, and the screen ends with it
    await this.#opening?.catch(() => undefined);
    return !this.#isClosed;
  }

  /** Shows the lines of an agent in the place of the conversation, while the task goes on. */
  lookInto(name: string, run: RunSummary): Promise<void> {
    return this.#inside.open(name, run);
  }

  /** Back to the conversation. False when the person looks at it already. */
  leadBack(): boolean {
    return this.#inside.close();
  }

  /** Words for after the task that works. */
  async queue(text: string): Promise<void> {
    if (this.#opening !== null && !(await this.#isOpen())) return;
    if (text.trim() === "") return this.say("say what is to be done after this task");
    const called = slashIn(text);
    if (called !== null) {
      this.front.putBack(text);
      return this.say(`/${called.command.name} is done at once, it does not wait`);
    }
    const words = this.#outgoing(text);
    // Before its first task a conversation has none after which something could wait.
    if (this.#task === null && this.view.runId === null) return this.#begin(words);
    await this.#send(words, "queue");
    if (this.#task === null) await this.next();
  }

  /**
   * The answer to a question of the model: a message for the run, and never the name of a command, whatever the choice says. Null: the person gives
   * none, and the run hears that. False: it did not arrive, so the question still stands. Without its question an answer says nothing, so one that
   * comes after the end of the task begins no other one.
   */
  async answerAsked(words: string | null): Promise<boolean> {
    const text = words === null ? NO_ANSWER[this.view.language] : this.pictures.into(words);
    try {
      const known = (await this.#task?.begun) ?? null;
      if (known !== null) {
        const messages = new SessionMessages(await this.kernel.system(), known.sessionId);
        const sent = await messages.steer(known.runId, text);
        if (sent.kind === "steer" || !(await messages.withdraw(sent.id))) {
          this.view.waits(sent.id, text, "steer");
          return true;
        }
      }
      this.view.note("the task had ended before it could read your answer");
      return true;
    } catch (error) {
      this.tell(error);
      return false;
    }
  }

  async #send(text: string, kind: "steer" | "queue"): Promise<void> {
    const sent = this.#writeDown(text, kind);
    this.#onTheirWay.add(sent);
    await sent;
    this.#onTheirWay.delete(sent);
  }

  async #writeDown(text: string, kind: "steer" | "queue"): Promise<void> {
    try {
      // A task that has just been asked for has no place yet to which the words could go.
      const known = (await this.#task?.begun) ?? null;
      const sessionId = known?.sessionId ?? this.#sessionId;
      if (sessionId === null) return this.front.putBack(text);
      const isForRun = kind === "steer" && known !== null;
      // A waiting task is spelled out when it begins. These words are read at once.
      const words = isForRun
        ? await spelledIn(text, known.contract.project.root, this.kernel.appHome, {
            none: known.contract.tool_classes.includes("mcp") ? null : NO_SERVERS,
            off: this.#task?.servers?.off ?? [],
          })
        : null;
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

  /** Words of the person for a task, and never the name of a command. */
  begin(goal: string): Promise<void> {
    return this.#begin(goal, true);
  }

  /** `isAgain`: nobody has typed the words now, so they never go back into the line, where the person may be writing others. */
  async #begin(goal: string, isAgain = false): Promise<void> {
    if (this.facts?.model == null) {
      this.front.putBack(goal);
      return this.say(
        `nothing has begun: ${asTyped(this.facts?.modelProblem ?? "no model is set up")}`,
      );
    }
    // On the command line this reads the goal from a pipe, and here is none.
    if (goal.trim() === "-") return this.say("say in your own words what you want");
    const words = [...this.choices.words(this.#sessionId), "--", goal];
    const act = (on: Invocation) => run.run({ ...on, given: readArguments(run, words) });
    const { until, aim, style } = this.choices;
    this.choices.until = null;
    this.choices.aim = null;
    this.choices.style = null;
    const onNothing = () => {
      // Nothing has begun, so the condition waits with the words.
      this.choices.until = until;
      this.choices.aim = aim;
      this.choices.style = style;
      if (isAgain) return;
      this.front.putBack(goal);
      if (goal.startsWith("/")) this.say("/help lists the commands");
    };
    const onTakenBack = (runId: string) => {
      if (isAgain) return;
      this.#takenBack = runId;
      this.choices.until = until;
      this.front.putBack(goal);
      this.say(
        "no answer had come yet: your words stand in the line again, and the next task does not know them",
      );
    };
    await this.works(goal, act, onNothing, onTakenBack);
  }

  /** The first task that waits begins, if none works. */
  async next(): Promise<void> {
    const { last, isBackground } = this.choices;
    const sessionId = this.#sessionId;
    if (this.#isClosed || this.#task !== null || last === null || sessionId === null) return;
    if (this.view.waiting.length === 0) return;
    const { mode, caps, named, preference, effort, offServers } = this.choices;
    const found = await startNext({
      system: await this.kernel.system(),
      sessionId,
      choices: { mode, caps, named, preference, effort, offServers, last },
      env: this.#io.env,
      appHome: this.kernel.appHome,
      note: (text) => this.say(asTyped(text)),
      tell: (text) => this.view.note(asTyped(text)),
      stoppable: (act) => this.command(act),
      ready: (copy, places) => this.command((stop) => this.#getReady(copy, places, last, stop)),
    });
    if (found === null) return;
    const { messageId, text, runId, job } = found;
    this.view.waitsNoMore(messageId);
    if (job === null) {
      const id = shortId({ run_id: runId });
      return this.say(`this task was begun before and has not ended: /resume ${id}`);
    }
    await this.works(text, (on) => {
      const patienceMs = patienceOf(on.given, isBackground);
      return goOn(on, { ...job, patienceMs }, isBackground);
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
    onTakenBack: (runId: string) => void = () => undefined,
  ): Promise<void> {
    const how = this.choices.isBackground ? "background" : "here";
    // Whatever begins now goes first: the pause starts again once this task has ended.
    this.#again?.disarm();
    const task = this.#newTask(how, goal);
    const since = this.#clock();
    this.#taskSince = since;
    const paper = this.paper("jsonl", task.stop.signal);
    let isDone = false;
    let failure: { readonly error: unknown } | null = null;
    try {
      const root = this.facts?.project?.ref.root;
      if (how === "background" && root !== undefined) await task.lookAt(root);
      const exit = await act(staged(paper.invocation(), task.stage));
      const away = how === "background" ? givenAwayIn(paper.text) : null;
      isDone = away === null ? exit === EXIT.success : await task.follow(away);
    } catch (error) {
      failure = { error };
    }
    await this.#ended(task, failure);
    this.#taskSince = null;
    this.#notify?.("ended", this.#clock() - since);
    this.#afterAgain(task, isDone, goal !== this.#again?.words, failure?.error);
    if (failure !== null && task.known === null) onNothing();
    else if (task.known !== null && task.isTakenBack && !this.#isClosed)
      onTakenBack(task.known.runId);
    if (isDone) await this.safely(() => this.next());
    else if (this.view.waiting.length > 0) this.say(STILL_WAITS);
    // What the person has asked for goes first, so this begins when no task has followed.
    if (this.#task !== null || this.#isClosed) return;
    this.#aftermath.begin();
    if (isDone && this.view.waiting.length === 0) this.#guess();
  }

  #guess(): void {
    if (!this.view.guesses || this.front.takesGuess !== true) return;
    const stop = new AbortController();
    // A model on this computer does one thing at a time, and what was learned from this task goes first.
    const over = this.#aftermath
      .idle()
      .then(() => (stop.signal.aborted ? null : guessNext(this, stop.signal)))
      // intentionally ignored: nobody has asked for exactly this one, and the next task says what is wrong with the model
      .catch(() => null)
      .then((words) => {
        if (stop.signal.aborted) return;
        this.view.guess = words;
        this.front.changed();
      });
    this.#guessing = { stop, over };
  }

  /** The person has gone on without it. One that is still thought about ends. */
  dropGuess(): void {
    this.#guessing?.stop.abort();
    if (this.view.guess === null) return;
    this.view.guess = null;
    this.front.changed();
  }

  /** Follows a run that somebody else works on. */
  async follow(runId: string): Promise<void> {
    const task = this.#newTask("elsewhere", null);
    let failure: { readonly error: unknown } | null = null;
    try {
      await task.follow(runId);
    } catch (error) {
      failure = { error };
    }
    if (task.isStopping) this.view.note("the run goes on without this screen");
    await this.#ended(task, failure);
  }

  /** Asks the person. What they refuse is in the conversation, because the run itself does not say what it was. */
  readonly ask: Ask = async (shown, signal) => {
    if (this.#taskSince !== null) this.#notify?.("waiting", this.#clock() - this.#taskSince);
    const yes = await this.front.ask(shown, signal);
    const [effect] = shown.rows(Date.now(), false);
    if (yes === false) this.view.note(`you said no: ${oneLine(effect?.text ?? "", 200)}`);
    return yes;
  };

  #newTask(how: How, goal: string | null): Task {
    const { view, kernel, front } = this;
    this.#aftermath.stop();
    this.dropGuess();
    const onBegin = (begun: Begun) => {
      this.#hasBegun(begun);
      // It can be another place: a copy with a branch of its own.
      void this.safely(() => this.look());
    };
    const onAfterwards = (work: Afterwards) => this.#aftermath.add(work);
    const onAsks = () => this.#notify?.("waiting", this.#clock() - (this.#taskSince ?? 0));
    const given = { onBegin, onAfterwards, onAsks, takenBack: this.#takenBack };
    const task = new Task({ how, goal, view, kernel, ask: this.ask, ...given });
    this.#task = task;
    front.changed();
    return task;
  }

  #hasBegun({ contract, model, scope, sessionId, byHelper }: Begun): void {
    this.#sessionId = sessionId;
    const { last } = this.choices;
    // One task of a helper changes neither the model nor the servers of the conversation.
    const hasServers = last?.hasServers ?? last?.contract.tool_classes.includes("mcp") ?? true;
    this.choices.last =
      byHelper === undefined
        ? { contract, model, scope }
        : { contract, model: byHelper.talkModel, scope, hasServers };
    this.front.changed();
  }

  /** The failure is told when the screen takes the next words again: it says what to type. */
  async #ended(task: Task, failure: { readonly error: unknown } | null): Promise<void> {
    await task.end();
    if (this.#task === task) this.#task = null;
    this.front.changed();
    if (failure !== null) await this.#failed(task, failure.error);
    await this.safely(() => this.look());
    void this.#outlook.askKernel();
  }

  async #failed(task: Task, error: unknown): Promise<void> {
    const id = task.known?.runId;
    const isThere = await this.kernel
      .system()
      .then((system) => system.call("kernel.ping", {}))
      .then(() => true)
      .catch(() => false); // intentionally ignored: the first error is told below, and this one only says where it is from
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
      if (this.#command.signal.aborted) return "leave";
      this.#command.abort();
      return "stops";
    }
    const task = this.#task;
    if (task === null && (this.#aftermath.isAtWork || this.#again !== null)) {
      this.#aftermath.stop();
      if (this.#again !== null) this.#endAgain("you have stopped it");
      return "stops";
    }
    if (task === null) return "nothing";
    if (task.isStopping) return "leave";
    task.askToStop((error) => this.tell(error));
    this.front.changed();
    return "stops";
  }

  /** The screen closes. A task that works here comes to its end first, but not for ever. False: it was still at work, or not yet there. */
  async close(patienceMs: number): Promise<boolean> {
    this.#isClosed = true;
    this.leadBack();
    this.#again?.disarm();
    this.#again = null;
    this.#command?.abort();
    this.#outlook.close();
    const task = this.#task;
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<boolean>((done) => {
      timer = setTimeout(done, patienceMs, false);
    });
    // The copy of a try goes with it. No task is at stake there, so nobody is told when that takes too long. And words that were sent just now
    // would be lost: the line that they could go back to is gone.
    this.dropGuess();
    const guessed = this.#guessing?.over;
    const cleaned = Promise.all([
      this.#aftermath.close(),
      guessed,
      this.speech.close(),
      ...this.#onTheirWay,
    ]);
    if (task === null) {
      await Promise.race([cleaned.then(() => this.#leaveCopy()), late]);
      clearTimeout(timer);
      return true;
    }
    const isHere = task.how === "here";
    if (isHere) task.askToStop(() => undefined);
    // One that goes on elsewhere has to be there first, so that somebody can say which one it is.
    const over: Promise<unknown> = isHere ? task.ended : task.begun;
    const isOver = await Promise.race([over.then(() => true), late]);
    await Promise.race([cleaned, late]);
    clearTimeout(timer);
    task.stopLooking();
    return isOver;
  }

  /** Whatever the person says about learning is newer than the lesson that is tried now, and both need the same place. */
  stopLearning(): void {
    this.#aftermath.stop();
  }

  /** Another conversation begins with the next task. */
  async leaveConversation(): Promise<void> {
    this.#aftermath.stop();
    this.dropGuess();
    await this.#leaveCopy();
    this.#sessionId = null;
    this.#name = null;
    this.choices.last = null;
    this.view.wait([]);
    this.view.clear();
    this.#leaveAgain();
    await this.look();
    await this.#outlook.askKernel();
  }

  /** `/again` was said in one conversation of one project. Nobody has asked for it in another one. */
  #leaveAgain(): void {
    if (this.#again !== null) this.#endAgain("it belongs to the conversation before");
  }

  /** Another project. One that is none changes nothing. */
  async moveTo(folder: string): Promise<FoundProject["ref"]> {
    const { env, cwd } = this.#io;
    const typed = folder.replace(/^~(?=\/|$)/, env.HOME ?? "~");
    const { ref } = await projectAt(resolve(cwd, typed), env);
    this.choices.folder = ref.root;
    await this.leaveConversation();
    await this.front.offer?.(ref.root);
    return ref;
  }

  /** What the person calls this conversation from now on. Null takes the name away. */
  async setName(words: string | null): Promise<void> {
    const { appHome } = this.kernel;
    if (this.#sessionId === null)
      throw new UsageError("this conversation begins with its first task");
    if (words === null) await takeName(appHome, this.#sessionId);
    this.#name = words === null ? null : await giveName(appHome, this.#sessionId, words);
  }

  /** Shows a conversation of before and goes on with it. */
  async goTo(typed: string): Promise<void> {
    const system = await this.kernel.system();
    const id = await idIn(this.kernel.appHome, typed);
    const { sessionId, runs, shown, before, home, waiting } = await findConversation(system, id);
    const commands = await commandsBefore(system, sessionId, shown.filter(isCommandOfPerson));
    this.#aftermath.stop();
    this.dropGuess();
    if (sessionId !== this.#sessionId) await this.#leaveCopy();
    this.view.clear();
    this.#leaveAgain();
    this.#sessionId = sessionId;
    this.#name = (await readNames(this.kernel.appHome)).get(sessionId) ?? null;
    this.choices.last = before;
    for (const { run_id } of shown.toReversed()) {
      const command = commands.get(run_id);
      if (command === undefined) await this.#readAgain(run_id);
      else this.#commandAgain(command);
    }
    await this.#withoutCopy(home);
    this.view.wait(waiting);
    if (waiting.length > 0) this.say(STILL_WAITS);
    const [last] = runs;
    if (last !== undefined && !hasEnded(last)) {
      const id = shortId(last);
      this.say(
        `its last run has not ended: /watch ${id} follows it, /resume ${id} goes on with it`,
      );
    }
    await this.look();
  }

  /** The copy of a conversation in which nothing was changed is gone, and the conversation goes on with the project itself. */
  async #withoutCopy(home: string | null): Promise<void> {
    const { last } = this.choices;
    if (last === null || home === null) return;
    const { contract } = last;
    const root = await homeOfGone({ home, folder: contract.project.root });
    if (root === null) return;
    const project = { ...contract.project, root };
    this.choices.last = { ...last, contract: { ...contract, project }, isCopyGone: true };
  }

  /** Nobody goes on here with this conversation. Its copy goes too when nothing was changed in it. */
  async #leaveCopy(): Promise<void> {
    const [session_id, folder] = [this.#sessionId, this.choices.last?.contract.project.root];
    if (session_id === null || folder === undefined || this.#task !== null) return;
    const { appHome } = this.kernel;
    const around = { appHome, env: this.#io.env };
    await this.safely(async () => {
      await leaveCopyOf(await this.kernel.system(), { session_id, folder }, around);
    });
  }

  #commandAgain({ text, cut, head, ok, ...bang }: CommandBefore): void {
    this.#sayBang(bang);
    const printed = this.view.printing();
    if (text !== "") printed.lines(text, cut);
    printed.ends(head, ok ? "good" : "bad");
  }

  async #readAgain(runId: string): Promise<void> {
    const { view, kernel } = this;
    const onBegin = (begun: Begun) => this.#hasBegun(begun);
    const ask: Ask = async () => null;
    const task = new Task({ how: "elsewhere", goal: null, view, kernel, ask, onBegin });
    await task.readAgain(runId);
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

  /** With `only`, what the command says beside its result is shown only in this tone. */
  /** With `only` the notes of one tone are shown, and with `none` no note at all. */
  paper(form: Form, stop: AbortSignal, only?: Tone | "none"): Paper {
    return new Paper({
      form,
      stop,
      io: this.#io,
      kernel: this.kernel,
      look: { ...this.front.look(), language: languageOf(this.#io.env) },
      cwd: this.facts?.project?.ref.root ?? this.#io.cwd,
      onNote: (text, tone) => {
        if (only === undefined || only === tone) this.view.note(asTyped(text), tone);
      },
    });
  }

  async runNamed(word: string | undefined): Promise<string> {
    return findRun(await this.kernel.system(), word ?? this.runInSight);
  }

  /** The commands of the table and the texts of the project and of the person, for whoever types. */
  async completions(): Promise<Completion[]> {
    return completionsOf(await this.#readTexts());
  }

  async #readTexts(): Promise<readonly OwnText[]> {
    this.#texts = await textsOf(this.facts?.project?.ref.root, this.kernel.appHome);
    return this.#texts;
  }

  /** Two terminals can remember something in the same moment, and the file is written as a whole. */
  inTurnOfFile(change: () => Promise<void>): Promise<void> {
    return inTurn(this.kernel, TERMINAL_FILE, change);
  }

  /** A file that is wrong changes nothing: the error is told, and what counted before still does. */
  async reload(): Promise<Reloaded> {
    const own = await this.#reload?.();
    if (own !== undefined) this.#keys = own.keys;
    const [texts, model] = [this.#texts, this.facts?.model?.name ?? null];
    await this.look();
    const now = await this.#readTexts();
    await this.front.offer?.(this.facts?.project?.ref.root ?? this.#io.cwd);
    return {
      settings: own?.settings ?? [],
      texts: { before: texts ?? now, now },
      model: { before: model, now: this.facts?.model?.name ?? null },
      isWorking: this.#task !== null,
    };
  }

  /** What was typed before in this project, newest first. */
  async typed(): Promise<readonly string[]> {
    const project = this.facts?.project?.ref.project_id;
    if (project === undefined || !this.kernel.hasHome) return [];
    return typedBefore(await this.kernel.system(), project);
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
    const { HOME } = this.#io.env;
    const why = withoutHome(whyOf(error), HOME);
    if (error instanceof Interrupted) this.view.note(`stopped: ${why}`);
    else if (error instanceof UsageError || error instanceof PersonNeeded) this.say(asTyped(why));
    else this.view.note(`${why} (${codeOf(error)})`, "bad");
    const next = nextStepOf(error, this.#io.env);
    if (next !== null) this.say(next);
  }
}

const STILL_WAITS = "a message still waits: /next begins it, /back takes it back";

/** What the screen says of a command with two bangs: the model does not hear of it. */
const NOT_TOLD = "the model does not hear of this command";

/** The question of a command of the person, as the screen shows a question of the rules: what it asks, where, and why. */
const questionOf = ({ question }: Asked, last: Last, language: Language): Shown => ({
  runId: last.contract.run_id,
  rows: () => rowsOfAsk(question, last.scope, language),
  change: null,
  text: null,
});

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
