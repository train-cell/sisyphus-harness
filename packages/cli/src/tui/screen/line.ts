/** The line for words, and what each key means while it is there. Every key works without Option or Meta. */
import {
  type Component,
  decodePrintableKey,
  type Editor,
  type Focusable,
  type KeyId,
  matchesKey,
  truncateToWidth,
  visibleWidth,
} from "@earendil-works/pi-tui";
import type { Answering, Key } from "../answering.ts";
import { type Act, DEFAULTS } from "../settings.ts";
import type { QuestionBox } from "./box.ts";
import type { ChoiceBox } from "./choice-box.ts";
import { VimLine } from "./vim-line.ts";

export interface OpenQuestion {
  readonly box: QuestionBox;
  readonly answering: Answering;
  answer(said: boolean | "always"): void;
}

/** A question of the model. It is answered in words. */
export interface OpenChoice {
  readonly box: ChoiceBox;
  /** Null: no answer. */
  answer(words: string | null): void;
}

export interface KeyMeanings {
  question(): OpenQuestion | null;
  /** Only while no question about a right is open. */
  choice(): OpenChoice | null;
  isWorking(): boolean;
  /** Esc or Ctrl-C. False: nothing works that could stop. */
  stop(): boolean;
  /** Esc, before it stops anything: leaves the lines of a helper. False: the person looks at the task itself. */
  back?(): boolean;
  /** Words for after the task. */
  queue(text: string): void;
  toggleChanges(): void;
  leave(): void;
  /** Gives the terminal back to the shell for a while. */
  suspend(): void;
  /** Gives the words of the line to the person's own editor. */
  write(): void;
  /** Puts something that was typed before into the line. */
  earlier(): void;
  /** Begins to listen to the person, or ends it. */
  speak?(): void;
  /** The person has the keys of vim in the line. */
  isVim?(): boolean;
  /** What may stand in the empty line in grey, or null. Tab takes it. */
  guess?(): string | null;
  /** The person has gone on without it, or has taken it. */
  dropGuess?(): void;
  /** Two Esc on an empty line, with nothing that works: what `/rewind` offers. Without it nothing opens. */
  rewind?(): void;
  say(text: string | null): void;
  /** Asks the question for its answer when no other key has followed. */
  hold(question: OpenQuestion): void;
}

/** A key that is held down comes again and again. It is meant once. */
const SAME_PRESS_MS = 250;
/** Behind the words, so that nobody has to guess what to do with them. */
const TAKES = "· Tab takes it";
/** In fewer columns nobody can read a guess. */
const LEAST_GUESS = 20;
/** What the list of offers takes: the same key as Tab. */
const KEY_TAB = "\t";
/** Two Esc this close, and no closer, are two presses: a person taps twice in about this time. */
const TWICE_ESC_MS = 1_000;
/** A key that is held down repeats faster than a person taps. Its repeats are one press. */
const REPEAT_ESC_MS = 60;
/** So long a Ctrl-C is remembered. */
const TWICE_MS = 5_000;

/** As `/paste` writes it, and as it stands in words that came back (`work/pasted.ts`). */
const PICTURE = /\[picture \d+: \d+ × \d+(?: · [0-9a-f]{12})?\]$/u;

export class MessageLine implements Component, Focusable {
  lastKeyAt = 0;
  readonly #editor: Editor;
  readonly #means: KeyMeanings;
  #lastStop: { readonly key: string; readonly at: number } | null = null;
  /** When the last Esc counted for `/rewind`, 0 when none does. */
  #lastEscape = 0;
  #saidLeave = 0;
  #vimLine: VimLine | null = null;
  #keys: Readonly<Record<Act, string>>;

  constructor(
    editor: Editor,
    means: KeyMeanings,
    keys: Readonly<Record<Act, string>> = DEFAULTS.keys,
  ) {
    this.#editor = editor;
    this.#means = means;
    this.#keys = keys;
  }

  set keys(keys: Readonly<Record<Act, string>>) {
    this.#keys = keys;
  }
  get focused(): boolean {
    return this.#editor.focused;
  }
  set focused(isOn: boolean) {
    this.#editor.focused = isOn;
  }
  /** PageUp and PageDown are for the question as long as one is there. */
  get capturesViewportInput(): boolean {
    return (
      this.#means.question() !== null ||
      this.#means.choice() !== null ||
      this.#editor.capturesViewportInput
    );
  }
  get hasDraft(): boolean {
    return this.#editor.getText() !== "";
  }

  /** The keys of vim in the line, or null: `/vim` can change that at any time. */
  get #vim(): VimLine | null {
    if (this.#means.isVim?.() !== true) this.#vimLine = null;
    else this.#vimLine ??= new VimLine(this.#editor);
    return this.#vimLine;
  }

  /** The words that Tab takes now. Beside words, a task or a question there are none. */
  get #guess(): string | null {
    const isFree = !this.hasDraft && !this.#means.isWorking() && !this.capturesViewportInput;
    return isFree ? (this.#means.guess?.() ?? null) : null;
  }

  render(width: number): string[] {
    const lines = this.#editor.render(width);
    const guess = this.#guess;
    const [, empty = ""] = lines;
    // Behind the cursor, which stands in the first column of the empty line.
    const at = visibleWidth(empty.trimEnd()) + 1;
    if (guess !== null && width - at > LEAST_GUESS)
      lines[1] = `${empty.trimEnd()} ${this.#editor.borderColor(truncateToWidth(`${guess} ${TAKES}`, width - at))}`;
    const state = this.#vim?.state ?? null;
    if (state === null) return lines;
    // Which keys are commands now stands in the border, because the line looks the same for both.
    const label = `─ ${state} `;
    const rest = width - visibleWidth(label);
    if (rest > 0) lines[0] = this.#editor.borderColor(`${label}${"─".repeat(rest)}`);
    return lines;
  }
  invalidate(): void {
    this.#editor.invalidate();
  }

  handleInput(data: string): void {
    this.#means.say(null);
    const guess = this.#guess;
    this.#means.dropGuess?.();
    if (guess !== null && matchesKey(data, "tab")) {
      this.#editor.setText(guess);
      return;
    }
    const question = this.#means.question();
    const choice = this.#means.choice();
    const isCancel = matchesKey(data, this.#keys.cancel as KeyId);
    // Ctrl-C always works: the keys of the file are for the other acts.
    if (matchesKey(data, "ctrl+c")) this.#interrupt(data);
    else if (matchesKey(data, "escape") && this.#isForVim(question ?? choice)) this.#vim?.escape();
    else if (isCancel && choice !== null && !this.#editor.isShowingAutocomplete())
      this.#noAnswer(choice, data);
    else if (isCancel) this.#escape(data);
    else if (matchesKey(data, this.#keys.suspend as KeyId)) this.#means.suspend();
    else if (matchesKey(data, this.#keys.changes as KeyId)) this.#means.toggleChanges();
    else if (matchesKey(data, this.#keys.leave as KeyId) && !this.hasDraft) this.#means.leave();
    else if (this.#is(data, "editor")) this.#means.write();
    else if (this.#is(data, "earlier")) this.#means.earlier();
    else if (this.#is(data, "speak")) this.#means.speak?.();
    else if (question !== null) this.#atQuestion(question, data);
    else if (choice !== null) this.#atChoice(choice, data);
    else this.#words(data);
    this.lastKeyAt = Date.now();
  }

  /** Esc goes from words to commands, and drops the first part of one. It answers no question then and stops nothing. */
  #isForVim(asked: OpenQuestion | OpenChoice | null): boolean {
    const vim = this.#vim;
    if (vim === null || this.#editor.isShowingAutocomplete()) return false;
    return (asked === null || this.hasDraft) && vim.state !== "normal";
  }

  /** A key for the line itself, whoever had it first. */
  #type(data: string): void {
    if (this.#vim?.take(data) === true) return;
    // A picture is one thing: one press takes its whole mark away, and no half of one stays that would go out as words.
    const presses = matchesKey(data, "backspace") ? Math.max(1, this.#markBefore()) : 1;
    for (let press = 0; press < presses; press += 1) this.#editor.handleInput(data);
  }

  /** The letters of the mark of a picture that ends at the cursor, 0 without one. */
  #markBefore(): number {
    const { line, col } = this.#editor.getCursor();
    const before = (this.#editor.getLines()[line] ?? "").slice(0, col);
    return PICTURE.exec(before)?.[0].length ?? 0;
  }

  /** An act without a key is never meant. */
  #is(data: string, act: Act): boolean {
    const key = this.#keys[act];
    return key !== "" && matchesKey(data, key as KeyId);
  }

  #words(data: string): void {
    const text = this.#editor.getExpandedText();
    const isOffered = this.#editor.isShowingAutocomplete();
    const isForLater =
      matchesKey(data, "tab") &&
      this.#means.isWorking() &&
      text.trim() !== "" &&
      !text.trimStart().startsWith("/") &&
      !isOffered;
    if (!isForLater) {
      // Enter takes what the list offers, as Tab does, and sends nothing by itself. Only when the line already is what
      // stands in it, the person means to send it: then Enter is passed on.
      if (isOffered && matchesKey(data, "enter")) {
        this.#editor.handleInput(KEY_TAB);
        if (this.#editor.getExpandedText().trimEnd() === text.trimEnd())
          this.#editor.handleInput(data);
        return;
      }
      this.#type(data);
      return;
    }
    this.#editor.setText("");
    this.#vim?.begin();
    this.#editor.addToHistory(text);
    this.#means.queue(text);
  }

  #atQuestion(question: OpenQuestion, data: string): void {
    const { box, answering } = question;
    box.hint = null;
    const key = keyOf(data);
    if (key.name === "pageUp" || key.name === "pageDown") {
      box.scroll(key.name);
      return;
    }
    const meaning = answering.take(key, this.hasDraft);
    if (answering.released !== null) this.#type(answering.released);
    switch (meaning) {
      case "message":
        box.isFront = false;
        this.#words(data);
        break;
      case "front":
        box.isFront = true;
        break;
      case "held":
        this.#means.hold(question);
        break;
      case "closer":
        box.closer();
        break;
      case "early":
        box.hint = "read it first";
        break;
      case "hint":
        box.hint = "one key answers";
        break;
      default:
        box.scroll(meaning);
    }
  }

  #atChoice({ box, answer }: OpenChoice, data: string): void {
    const chosen = box.take(keyOf(data));
    if (box.released !== null) this.#type(box.released);
    if (chosen === "message") this.#words(data);
    else if (chosen !== "taken") answer(chosen.choice);
  }

  /** Esc leaves the question without an answer and stops nothing. The same press, still held down, does not stop the task either. */
  #noAnswer({ answer }: OpenChoice, key: string): void {
    this.#lastStop = { key, at: Date.now() };
    answer(null);
  }

  #escape(data: string): void {
    // The library closes its list with Esc alone, also when the person has another key for it.
    if (this.#editor.isShowingAutocomplete()) {
      this.#editor.handleInput("\u001b");
      return;
    }
    const at = Date.now();
    if (this.#means.back?.() === true) {
      // The same press, still held down, does not stop the task.
      this.#lastStop = { key: data, at };
      this.#lastEscape = 0;
      return;
    }
    // Only an empty line with nothing that works counts: then a second Esc means `/rewind`, and one Esc cancels as before.
    const counts = !this.#means.isWorking() && !this.hasDraft;
    const gap = at - this.#lastEscape;
    const isTwice = counts && gap >= REPEAT_ESC_MS && gap < TWICE_ESC_MS;
    this.#lastEscape = counts && !isTwice ? at : 0;
    if (isTwice) {
      this.#means.rewind?.();
      return;
    }
    this.#stop(data);
  }

  #interrupt(data: string): void {
    if (this.#stop(data)) return;
    if (this.hasDraft) {
      this.#editor.addToHistory(this.#editor.getExpandedText());
      this.#editor.setText("");
      this.#vim?.begin();
    } else if (Date.now() - this.#saidLeave < TWICE_MS) this.#means.leave();
    else {
      this.#saidLeave = Date.now();
      this.#means.say("Ctrl-C again leaves");
    }
  }

  /** True when the key was for something that works. */
  #stop(key: string): boolean {
    const at = Date.now();
    const last = this.#lastStop;
    if (last !== null && last.key === key && at - last.at < SAME_PRESS_MS) return true;
    if (!this.#means.stop()) return false;
    this.#lastStop = { key, at };
    return true;
  }
}

const NAMES = {
  enter: "enter",
  tab: "tab",
  up: "up",
  down: "down",
  pageUp: "pageUp",
  pageDown: "pageDown",
} as const;
const PASTE = "\u001b[200~";

function keyOf(data: string): Key {
  if (data.startsWith(PASTE)) return { name: "paste", text: null };
  for (const [id, name] of Object.entries(NAMES))
    if (matchesKey(data, id as keyof typeof NAMES)) return { name, text: null };
  const text = decodePrintableKey(data) ?? (/^\P{C}+$/u.test(data) ? data : null);
  // More than one sign in one piece was not typed.
  if (text !== null && [...text].length > 1) return { name: "paste", text: null };
  return text === null ? { name: "other", text: null } : { name: null, text };
}
