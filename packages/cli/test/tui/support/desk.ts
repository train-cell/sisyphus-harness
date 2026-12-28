/** A desk without a screen: a test reads its view and answers its questions. The kernel, the runs and the files are real. */
import { onTestFailed } from "vitest";
import { KernelDoor } from "../../../src/kernel.ts";
import { Desk, type Front } from "../../../src/tui/desk.ts";
import type { Shown } from "../../../src/tui/question.ts";
import { themeOf } from "../../../src/tui/theme.ts";
import { type Block, View } from "../../../src/tui/view.ts";
import type { Workshop } from "../../support/workshop.ts";

/**
 * The pauses of `/again`, moved by the test: a pause waits until the test fires it, so no test waits for a clock. A pause that is
 * cancelled never fires, and is no longer pending.
 */
export class Pauses {
  readonly #waiting: { readonly done: () => void; readonly signal: AbortSignal }[] = [];

  /** How many pauses wait now. */
  get pending(): number {
    return this.#waiting.length;
  }

  wait(_ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((done) => {
      const one = { done: () => done(), signal };
      this.#waiting.push(one);
      signal.addEventListener(
        "abort",
        () => {
          const at = this.#waiting.indexOf(one);
          if (at >= 0) this.#waiting.splice(at, 1);
          done();
        },
        { once: true },
      );
    });
  }

  /** The oldest pause ends now. With none waiting, nothing happens. */
  fire(): void {
    this.#waiting.shift()?.done();
  }
}

export class Opened {
  readonly desk: Desk;
  readonly view = new View();
  readonly kernel: KernelDoor;
  /** The question on the screen. */
  question: { readonly shown: Shown; readonly answer: (yes: boolean | null) => void } | null = null;
  asked: Shown[] = [];
  givenBack: string[] = [];
  toggled: (string | null)[] = [];
  isLeft = false;
  /** What the screen was told that it is the person's turn: the turn and how long the task had run. */
  signs: [string, number][] = [];
  /** What has gone into the clipboard. */
  copies: string[] = [];

  constructor(
    shop: Workshop,
    given: {
      readonly folder?: string;
      readonly model?: string;
      readonly pauses?: Pauses;
      readonly clock?: () => number;
      /** Beside the environment of the shop, for example the language of the person. */
      readonly env?: Readonly<Record<string, string>>;
      /** As the screen of a terminal does, and `--plain` does not. */
      readonly takesGuess?: boolean;
    } = {},
  ) {
    this.kernel = new KernelDoor(shop.env);
    // stands in: the screen of a person. `terminal.test.ts` has the real one, in a real terminal.
    const front: Front = {
      look: () => themeOf({ width: 80, colors: "none" }),
      ...(given.takesGuess === undefined ? {} : { takesGuess: given.takesGuess }),
      ask: (shown, signal) => this.#ask(shown, signal),
      putBack: (text) => this.givenBack.push(text),
      toggleChanges: (path) => this.toggled.push(path),
      changed: () => undefined,
      leave: () => {
        this.isLeft = true;
      },
    };
    const io = { env: { ...shop.env, ...given.env }, cwd: shop.root } as ConstructorParameters<
      typeof Desk
    >[0]["io"];
    this.desk = new Desk({
      io,
      front,
      kernel: this.kernel,
      view: this.view,
      folder: given.folder,
      model: given.model,
      pauses: given.pauses,
      clock: given.clock,
      notify: (turn, elapsedMs) => this.signs.push([turn, elapsedMs]),
      // stands in: the clipboard of the person. `talk.test.ts` has the real way with a program of its own.
      copy: async (text) => {
        this.copies.push(text);
        return "program";
      },
    });
    // A test that fails or hangs says what the person would have seen.
    onTestFailed(({ task }) => {
      const [error] = task.result?.errors ?? [];
      if (error !== undefined) error.message += `\n${this.#state()}`;
    });
  }

  #state(): string {
    const { task, sessionId, place } = this.desk;
    const { waiting } = this.view;
    const now = {
      ...{ task: task?.how ?? null, isStopping: task?.isStopping, run: task?.known?.runId },
      ...{ sessionId, branch: place?.branch, waiting: waiting.map(({ text }) => text) },
      isAsked: this.question !== null,
    };
    return [`the desk: ${JSON.stringify(now)}`, ...this.lines].join("\n  ");
  }

  #ask(shown: Shown, signal: AbortSignal): Promise<boolean | null> {
    this.asked.push(shown);
    return new Promise((done) => {
      const answer = (yes: boolean | null) => {
        this.question = null;
        done(yes);
      };
      this.question = { shown, answer };
      signal.addEventListener("abort", () => answer(null), { once: true });
    });
  }

  /** Waits for the next question and gives its rows as text. */
  async asks(): Promise<string> {
    await until(() => this.question !== null);
    const { shown } = this.question as NonNullable<Opened["question"]>;
    return shown
      .rows(Date.now(), false)
      .map(({ name, text }) => `${name}: ${text}`)
      .join("\n");
  }

  answers(yes: boolean): void {
    this.question?.answer(yes);
  }

  of<K extends Block["kind"]>(kind: K): Extract<Block, { kind: K }>[] {
    return this.view.blocks.filter((block) => block.kind === kind) as Extract<Block, { kind: K }>[];
  }

  /** What the conversation says, one line for each block. */
  get lines(): string[] {
    return this.view.blocks.map((block) => {
      switch (block.kind) {
        case "person":
          return `${block.how}: ${block.text}`;
        case "text":
          return `text: ${block.text}`;
        case "call":
          return `call: ${block.summary} ${block.state}`;
        case "note":
          return `note: ${block.text}`;
        case "check":
          return `check: ${block.name} ${block.outcome}`;
        case "changes":
          return `changes: ${block.files.map(({ path, how }) => `${path} ${how}`).join(", ")}`;
        case "receipt":
          return `receipt: ${block.receipt.terminal_state}`;
        case "output":
          return `output: ${block.head ?? "…"}\n${block.text}`;
        default:
          return `page: ${block.title}`;
      }
    });
  }
}

export async function until(is: () => boolean, ms = 15_000): Promise<void> {
  for (const end = Date.now() + ms; !is(); ) {
    if (Date.now() > end) throw new Error("it did not happen in time");
    await new Promise((done) => setTimeout(done, 10));
  }
}
