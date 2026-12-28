/** The interface on a whole screen: the head, the conversation, a question, what waits, the line for words, and what is used up (plan §14). */
import {
  type Component,
  Container,
  Editor,
  ScrollView,
  type Terminal,
  TuiAltScreen,
  VStack,
} from "@earendil-works/pi-tui";
import { visible } from "@harness/tools/text";
import { FRAMES } from "../../art/boulder.ts";
import { startLines } from "../../art/start.ts";
import { fit, type Look } from "../../show/look.ts";
import { Answering, HOLD_MS } from "../answering.ts";
import type { Front, SeenDesk } from "../desk.ts";
import { Earlier } from "../earlier.ts";
import type { Facts } from "../facts.ts";
import { answersOf, vitalsOf } from "../first.ts";
import type { Edited } from "../own-editor.ts";
import type { Shown } from "../question.ts";
import { DEFAULTS, keyName, type Preferences, type TerminalSettings } from "../settings.ts";
import { activityLine, budgetLine, headLine } from "../strip.ts";
import { type Colors, type Theme, themeOf } from "../theme.ts";
import type { View } from "../view.ts";
import { QuestionBox } from "./box.ts";
import { completionFor } from "./completion.ts";
import { MessageLine, type OpenQuestion } from "./line.ts";
import { editorLook } from "./looks.ts";
import { Transcript } from "./transcript.ts";

export interface ScreenOptions {
  readonly terminal: Terminal;
  readonly view: View;
  readonly colors: Colors;
  readonly preferences: Preferences;
  /** The keys and the facts of the lines that the person has set. */
  readonly own?: Pick<TerminalSettings, "keys" | "line">;
  readonly onLeave: () => void;
  /** Lets the shell have the terminal, and calls `again` when this program is in front once more. */
  readonly suspend: (again: () => void) => void;
  /** Lets the person's own editor have the terminal, and gives back what they have written there. */
  readonly edit: (draft: string, signal: AbortSignal) => Promise<Edited>;
  /** The drawing itself is broken. The terminal has been given back already. */
  readonly onCrash: (error: unknown) => void;
}

/** One turn of the sign that rolls, and one step of the boulder. */
const STEP_MS = 120;
const ROLL_MS = 70;
const SECOND = 1_000;
/** Lines around the conversation: the head, the line for words with its edges, the foot, and one of air. */
const AROUND = 6;
const MOST_WAITING = 3;
const DRAIN_MS = 250;

export class Screen implements Front {
  readonly #options: ScreenOptions;
  readonly #own: Pick<TerminalSettings, "keys" | "line">;
  readonly #tui: SafeTui;
  readonly #editor: Editor;
  readonly #line: MessageLine;
  readonly #transcript: Transcript;
  readonly #scroll: ScrollView;
  #desk: SeenDesk | null = null;
  #question: (OpenQuestion & { readonly end: (yes: boolean | null) => void }) | null = null;
  /** One question after the other. */
  #asked: Promise<unknown> = Promise.resolve();
  #startedAt = 0;
  #isRunning = false;
  /** The shell has the terminal until somebody brings this program back. */
  #isAsleep = false;
  /** The person's own editor has the terminal. */
  #editing: { readonly stop: AbortController; readonly over: Promise<void> } | null = null;
  readonly #sent: string[] = [];
  readonly #earlier = new Earlier(async () => [
    ...this.#sent.toReversed(),
    ...((await this.#desk?.typed()) ?? []),
  ]);
  #timer: NodeJS.Timeout | null = null;
  #said: string | null = null;
  /** The first screen says how things were when the conversation began. */
  #first: Facts | null = null;

  constructor(options: ScreenOptions) {
    const { terminal, view, preferences, own = DEFAULTS } = options;
    this.#options = options;
    this.#own = own;
    const more = () => this.#theme(80).amber(" more below: PageDown ");
    this.#tui = new SafeTui(terminal, options.onCrash, {
      mouse: preferences.mouse,
      scrollToEndIndicator: more,
    });
    // Eight names at most, the rest by the arrow keys: the list of commands that fits what is typed (M1.9 §1).
    this.#editor = new Editor(this.#tui, editorLook(this.#theme(80)), {
      autocompleteMaxVisible: 8,
    });
    this.#editor.onSubmit = (text) => this.#send(text, (desk) => desk.submit(text));
    this.#line = new MessageLine(
      this.#editor,
      {
        question: () => this.#question,
        isWorking: () => this.#desk?.task != null,
        stop: () => this.#stopTask(),
        queue: (text) => this.#send(text, (desk) => desk.queue(text)),
        toggleChanges: () => this.toggleChanges(null),
        leave: options.onLeave,
        suspend: () => this.#suspend(),
        write: () => this.#write(),
        earlier: () => void this.#recall(),
        rewind: () => this.#rewindFromKey(),
        say: (text) => {
          this.#said = text;
        },
        hold: (question) => this.#hold(question),
      },
      this.#own.keys,
    );
    this.#transcript = new Transcript({
      view,
      theme: (width) => this.#theme(width),
      start: (width) => this.#start(width),
    });
    const content = new Container();
    content.addChild(this.#transcript);
    this.#scroll = new ScrollView(content, { follow: "end", primary: true, scrollbar: "auto" });
    this.#tui.setLayoutRoot(this.#layout());
    // Without this the signal stops the program and leaves the terminal as it is: without echo and with this picture.
    this.#tui.setSuspendSignalHandler(() => this.#suspend());
    view.onChange = () => this.changed();
  }

  attach(desk: SeenDesk): void {
    this.#desk = desk;
  }

  start(): void {
    this.#startedAt = Date.now();
    this.#isRunning = true;
    this.#tui.start();
    // A picture that was asked for while the terminal was away is still on the library's list, and with it no other one is drawn.
    this.#tui.requestRender(true);
    this.#tui.setFocus(this.#line);
    this.changed();
  }

  /** Some terminals tell when a key is let go. The one that has ended this would come to the shell. */
  drain(): Promise<void> {
    return this.#isRunning
      ? this.#options.terminal.drainInput(DRAIN_MS, DRAIN_MS / 5)
      : Promise.resolve();
  }

  /** Gives the terminal back as it was. */
  stop(): void {
    this.#isAsleep = false;
    this.#editing?.stop.abort();
    this.#editing = null;
    this.#letGo();
    this.#question?.end(null);
  }

  #letGo(): void {
    if (!this.#isRunning) return;
    this.#isRunning = false;
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
    this.#tui.stop({ preserveScreen: true });
  }

  #suspend(): void {
    if (!this.#isRunning) return;
    if (this.#desk?.task?.how === "here") {
      // A program that is stopped does not tell the kernel that it lives, so its run would be given away.
      this.#said = "a task works here and would be lost: stop it first";
      this.changed();
      return;
    }
    this.#letGo();
    this.#isAsleep = true;
    this.#options.suspend(() => {
      if (!this.#isAsleep) return;
      this.#isAsleep = false;
      // Whoever comes back has to see the question again before a key counts.
      if (this.#question !== null) this.#question.box.drawnAt = null;
      this.start();
    });
  }

  /** A task that works here goes on meanwhile. A question of it waits until the screen is back. */
  #write(): void {
    if (!this.#isRunning) return;
    if (this.#question !== null) {
      this.#said = "answer the question first";
      this.changed();
      return;
    }
    const draft = this.#editor.getExpandedText();
    this.#letGo();
    const stop = new AbortController();
    const over = this.#options.edit(draft, stop.signal).then((end) => {
      // Whoever has ended the program meanwhile does not get the screen back.
      if (this.#editing?.stop !== stop) return;
      this.#editing = null;
      if ("text" in end) this.#editor.setText(visible(end.text));
      this.start();
      this.#said = "text" in end ? null : end.why;
      this.changed();
    });
    this.#editing = { stop, over };
  }

  async #recall(): Promise<void> {
    const line = this.#editor.getExpandedText();
    const { text, say } = await this.#earlier.next(line);
    // Whoever has typed on meanwhile keeps their words.
    if (this.#editor.getExpandedText() !== line) return;
    if (text !== null) this.#editor.setText(visible(text));
    this.#said = say;
    this.changed();
  }

  /** Names for Tab. They are read again when a project may have other ones. */
  async offer(root: string): Promise<void> {
    const known = (await this.#desk?.completions()) ?? [];
    const changed = () => this.#options.view.files.map(({ path }) => path);
    this.#editor.setAutocompleteProvider(completionFor(known, root, changed));
  }

  // What the desk asks for.

  look(): Look {
    // As wide as the conversation, which leaves a column for the bar beside it.
    return this.#theme(this.#options.terminal.columns - 1);
  }

  ask = (shown: Shown, signal: AbortSignal): Promise<boolean | null> => {
    const mine = this.#asked
      .then(() => this.#editing?.over)
      .then(() => this.#askNow(shown, signal));
    this.#asked = mine;
    return mine;
  };

  #askNow(shown: Shown, signal: AbortSignal): Promise<boolean | null> {
    if (signal.aborted || !this.#isRunning) return Promise.resolve(null);
    return new Promise((done) => {
      const box = new QuestionBox({
        shown,
        theme: (width) => this.#theme(width),
        room: () => this.#roomForQuestion(),
        hasDraft: () => this.#line.hasDraft,
      });
      const answering = new Answering({
        now: Date.now,
        lastKeyAt: this.#line.lastKeyAt,
        drawnAt: () => box.drawnAt,
      });
      const end = (yes: boolean | null) => {
        if (this.#question?.box !== box) return;
        this.#question = null;
        signal.removeEventListener("abort", isOver);
        this.changed();
        done(yes);
      };
      const isOver = () => end(null);
      signal.addEventListener("abort", isOver, { once: true });
      this.#question = { box, answering, end, answer: (yes) => end(yes) };
      this.#scroll.scrollToEnd();
      this.changed();
    });
  }

  putBack(text: string): void {
    const draft = this.#editor.getExpandedText();
    // It can come from the record, where another program has written it.
    const words = visible(text);
    this.#editor.setText(draft === "" ? words : `${words}\n${draft}`);
    this.changed();
  }

  toggleChanges(path: string | null): void {
    this.#transcript.toggle(path);
    this.changed();
  }

  leave(): void {
    this.#options.onLeave();
  }

  /** Ctrl-C from outside: the terminal hands on the key itself. */
  interrupt(): void {
    // The terminal sends it to every program of this group, and it was typed for the editor.
    if (this.#editing !== null) return;
    if (!this.#stopTask()) this.#options.onLeave();
  }

  changed(): void {
    if (!this.#isRunning) return;
    this.#tui.requestRender();
    this.#tick();
  }

  // Keys.

  #send(text: string, act: (desk: SeenDesk) => Promise<void>): void {
    if (text.trim() === "" || this.#desk === null) return;
    this.#editor.addToHistory(text);
    this.#sent.push(text);
    this.#scroll.scrollToEnd();
    void act(this.#desk).finally(() => this.changed());
  }

  /** Two Esc on the empty line: the same as `/rewind`, which says what it would bring back and asks. */
  #rewindFromKey(): void {
    if (this.#desk === null) return;
    void this.#desk.submit("/rewind").finally(() => this.changed());
  }

  #stopTask(): boolean {
    const what = this.#desk?.stop() ?? "nothing";
    if (what === "leave") this.#options.onLeave();
    // A question that belongs to no task is left without an answer.
    if (what === "nothing" && this.#question !== null) this.#question.end(null);
    else if (what === "nothing") return false;
    this.changed();
    return true;
  }

  #hold(question: OpenQuestion): void {
    const { box, answering } = question;
    setTimeout(() => {
      if (this.#question?.box !== box) return;
      const answer = answering.held();
      if (answer === null) return;
      if (answer === "yes" && !box.isRead) box.hint = "read all of it first";
      else question.answer(answer === "yes");
      this.changed();
      // A timer may be a little early, and an answer is not to be lost by that.
    }, HOLD_MS + 10);
  }

  // The picture.

  #theme(width: number): Theme {
    return themeOf({ width, colors: this.#options.colors });
  }

  #layout(): Component {
    const line = (lines: (theme: Theme) => string[]) => ({
      component: new Lines((width) => lines(this.#theme(width))),
      shrink: 0,
    });
    return new VStack([
      line((theme) => [this.#head(theme)]),
      { component: this.#scroll, basis: 0, grow: 1, shrink: 1, minSize: 1 },
      line((theme) => this.#question?.box.render(theme.width) ?? []),
      line((theme) => this.#waiting(theme)),
      line((theme) => this.#activity(theme)),
      { component: this.#line, shrink: 0 },
      line((theme) => [this.#foot(theme)]),
    ]);
  }

  #head(theme: Theme): string {
    const place = this.#desk?.place ?? null;
    const { line } = this.#own;
    return place === null ? theme.quiet("reading the project …") : headLine(place, theme, line);
  }

  #start(width: number): string[] {
    const { view, preferences, terminal } = this.#options;
    const facts = this.#desk?.facts ?? null;
    const isOpen = view.runId === null || this.#first === null || this.#first.kernel === "asking";
    if (isOpen) this.#first = facts;
    if (this.#first === null) return [];
    const now = Date.now();
    return startLines({
      width,
      rows: Math.max(4, terminal.rows - AROUND),
      vitals: vitalsOf(this.#first),
      answers: answersOf(this.#first, now),
      persona: this.#first.persona,
      hasArt: preferences.hasArt,
      frame: this.#rollFrame(now),
      theme: this.#theme(width),
    });
  }

  #rollFrame(now: number): number {
    const last = FRAMES - 1;
    if (this.#options.preferences.isStill) return last;
    return Math.min(last, Math.floor((now - this.#startedAt) / ROLL_MS));
  }

  /** The question has most of the screen, and a part of the conversation stays above it. */
  #roomForQuestion(): number {
    const waiting = Math.min(this.#options.view.waiting.length, MOST_WAITING + 1);
    const { rows } = this.#options.terminal;
    const most = Math.max(6, Math.min(rows - AROUND - waiting - 2, Math.floor(rows * 0.7)));
    // In a very low window the line for words is cut off, and never a line of the question. The head and one line are above it.
    return Math.min(most, rows - 2);
  }

  #waiting(theme: Theme): string[] {
    const { waiting } = this.#options.view;
    const lines = waiting.slice(0, MOST_WAITING).map(({ text, kind }) => {
      const when = kind === "steer" ? "after this step" : "after this task";
      return `${theme.amber("⧗")} ${theme.quiet(`${when}:`)} ${fit(text, theme.width - when.length - 4)}`;
    });
    const more = waiting.length - lines.length;
    return more > 0 ? [...lines, theme.quiet(`  and ${more} more`)] : lines;
  }

  #activity(theme: Theme): string[] {
    const task = this.#desk?.task ?? null;
    if (task === null) return [];
    const { view, preferences } = this.#options;
    const how = task.isStopping ? "stopping" : task.how === "here" ? "here" : "background";
    const elapsedMs = view.isWorking ? Date.now() - view.startedAt : 0;
    return [
      activityLine(
        {
          activity: view.activity || (task.known === null ? "begins" : "finishes its record"),
          elapsedMs,
          frame: Math.floor(Date.now() / STEP_MS),
          isStill: preferences.isStill,
          how,
          stopKey: keyName(this.#own.keys.cancel),
        },
        theme,
      ),
    ];
  }

  #foot(theme: Theme): string {
    if (this.#said !== null) return theme.warn(fit(this.#said, theme.width));
    const { view } = this.#options;
    const desk = this.#desk;
    if (view.runId === null || desk === null)
      return theme.quiet(
        theme.width < 52
          ? "Enter sends · /help says more"
          : "Enter sends · /help says more · Ctrl-C twice leaves",
      );
    const { spent, context } = view;
    const elapsedMs = view.elapsedMs(Date.now());
    const isLocal = desk.place?.isLocal ?? false;
    return budgetLine(
      { spent, caps: desk.caps, elapsedMs, isLocal, context, againMs: desk.again?.leftMs ?? null },
      theme,
      this.#own.line,
    );
  }

  /** Draws again while something moves: the boulder, the sign of the work, the time. Otherwise nobody is woken. */
  #tick(): void {
    if (this.#timer !== null || !this.#isRunning) return;
    const { isStill, hasArt } = this.#options.preferences;
    const isWorking = this.#desk?.task != null;
    const isRolling = hasArt && !isStill && Date.now() - this.#startedAt < FRAMES * ROLL_MS;
    const isAgain = this.#desk?.again?.leftMs != null;
    if (!isWorking && !isRolling && !isAgain) return;
    this.#timer = setTimeout(
      () => {
        this.#timer = null;
        this.changed();
      },
      isRolling ? ROLL_MS : isStill || !isWorking ? SECOND : STEP_MS,
    );
  }
}

class Lines implements Component {
  readonly render: (width: number) => string[];

  constructor(render: (width: number) => string[]) {
    this.render = render;
  }
  invalidate(): void {
    // intentionally empty: nothing is kept
  }
}

/** An error in the drawing would end the program with the terminal half drawn. Here it gives the terminal back first. */
class SafeTui extends TuiAltScreen {
  readonly #onCrash: (error: unknown) => void;
  #isBroken = false;

  constructor(
    terminal: Terminal,
    onCrash: (error: unknown) => void,
    options: ConstructorParameters<typeof TuiAltScreen>[3],
  ) {
    super(terminal, true, undefined, options);
    this.#onCrash = onCrash;
  }

  protected override doRender(): void {
    if (this.#isBroken) return;
    try {
      super.doRender();
    } catch (error) {
      this.#isBroken = true;
      this.stop({ preserveScreen: true });
      this.#onCrash(error);
    }
  }
}
