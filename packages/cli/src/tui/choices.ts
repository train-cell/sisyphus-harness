/** What the person has chosen for the next tasks. What nobody has chosen stays as the conversation has it. */
import { EFFORTS, type Preference } from "@harness/router";
import type { Effort } from "@harness/runtime";
import { type Given, readArguments } from "../arguments.ts";
import { preferenceIn, run } from "../commands/run.ts";
import { UsageError } from "../errors.ts";
import { untilIn } from "../review/until.ts";
import { BUDGET_OPTIONS, type Caps, capsOf } from "../work/budget.ts";
import { type Mode, modeOf } from "../work/contract.ts";
import { MODE_NAMES } from "./strip.ts";
import type { Contract } from "./task.ts";

/** The last task of the conversation. */
export interface Last {
  readonly contract: Contract;
  /** `provider/model`, or null when the conversation names none yet. */
  readonly model: string | null;
  /** What the conversation may change. */
  readonly scope: readonly string[];
  /** The conversation has a copy of the project already, whatever the mode of its last task was. */
  readonly hasCopy?: boolean;
  /** Its copy had nothing of its own and is gone, so the next task that works in one gets a new one. */
  readonly isCopyGone?: boolean;
  /** Whether it has servers, when its last task was done by a helper that has none. */
  readonly hasServers?: boolean;
}

const BUDGET_SHAPE = { name: "budget", places: ["SIZE?"], options: BUDGET_OPTIONS } as const;

export class Choices {
  last: Last | null = null;
  isBackground = false;
  /** When the next task is done. It is about that task alone, so it is gone when the task has begun. */
  until: string | null = null;
  /** The goal of a conversation that has not begun yet. Its first task takes it along. */
  aim: string | null = null;
  /** The style of a conversation that has not begun yet. Later it stands in its file. */
  style: string | null = null;
  /** What the settings of the person say as long as nobody has chosen here. */
  usualPreference: Preference = "balanced";
  #preference: Preference | undefined;
  #effort: Effort | undefined;
  #folder: string | undefined;
  #model: string | undefined;
  #mode: Mode | undefined;
  #budget: readonly string[] = [];
  #offServers = new Set<string>();

  constructor(given: { readonly folder: string | undefined; readonly model: string | undefined }) {
    this.#folder = given.folder;
    this.#model = given.model;
  }

  get folder(): string | undefined {
    return this.last?.contract.project.root ?? this.#folder;
  }
  set folder(root: string | undefined) {
    this.#folder = root;
  }
  get model(): string | undefined {
    return this.#model ?? this.last?.model ?? undefined;
  }
  set model(name: string | undefined) {
    this.#model = name;
  }
  /** The model that the person has named. Without one the choice is made for each task. */
  get named(): string | undefined {
    return this.#model;
  }
  get preference(): Preference {
    return this.#preference ?? this.usualPreference;
  }
  /** How much the model works on each answer. Undefined: nobody has said it here, and the profile of the model decides. */
  get effort(): Effort | undefined {
    return this.#effort;
  }
  get mode(): Mode {
    const before = this.last?.contract.mode;
    return this.#mode ?? (before === undefined || before === "sandbox_eval" ? "ask" : before);
  }
  /** What the next task may change, if its mode changes anything. Empty: nobody has said less than the whole project. */
  get scope(): readonly string[] {
    return this.last?.scope ?? [];
  }
  get caps(): Caps {
    if (this.#budget.length === 0 && this.last !== null) return this.last.contract.caps;
    return capsOf(this.#budgetGiven(this.#budget), EFFORTS[this.preference].budget);
  }

  setPreference(word: string): void {
    this.#preference = preferenceIn(readArguments(run, ["--prefer", word, "x"]));
  }

  setEffort(level: Effort | undefined): void {
    this.#effort = level;
  }

  setUntil(words: string): void {
    this.until = untilIn(readArguments(run, [`--until=${words}`, "x"]), this.mode);
  }

  setMode(word: string): void {
    this.#mode = modeOf(readArguments(run, ["--mode", word, "x"]));
  }

  /** A size, or single limits as `run` takes them. */
  setBudget(words: readonly string[]): void {
    const [size] = this.#budgetGiven(words).places;
    const options = words.filter((word) => word !== size);
    const budget = size === undefined ? options : ["--budget", size, ...options];
    // A wrong size or number is found here, and the budget of before stays.
    capsOf(this.#budgetGiven(budget));
    this.#budget = budget;
  }

  setBackground(word: string): void {
    if (word !== "on" && word !== "off") throw new UsageError(`say on or off, not "${word}"`);
    this.isBackground = word === "on";
  }

  /** The words for `run`, without the goal. */
  words(sessionId: string | null): string[] {
    return [
      ...(sessionId === null ? [] : ["--session", sessionId]),
      ...(this.#mode === undefined ? [] : ["--mode", MODE_NAMES[this.#mode]]),
      ...(this.#model === undefined ? [] : ["--model", this.#model]),
      ...(this.#folder === undefined ? [] : ["--project", this.#folder]),
      ...(this.#preference === undefined ? [] : ["--prefer", this.#preference]),
      ...(this.#effort === undefined ? [] : ["--effort", this.#effort]),
      ...this.#budget,
      ...this.offServers.flatMap((name) => ["--without-server", name]),
      ...(this.until === null ? [] : [`--until=${this.until}`]),
      ...(this.aim === null ? [] : [`--goal=${this.aim}`]),
      ...(this.style === null ? [] : [`--style=${this.style}`]),
      ...(this.isBackground ? ["--detach"] : []),
    ];
  }

  /** The servers that the next tasks of this conversation leave out (`/mcp off`), in the order they were switched off. */
  get offServers(): readonly string[] {
    return [...this.#offServers];
  }
  /** Returns false when it was off already. */
  offServer(name: string): boolean {
    if (this.#offServers.has(name)) return false;
    this.#offServers.add(name);
    return true;
  }
  /** Returns false when it was on already. */
  onServer(name: string): boolean {
    return this.#offServers.delete(name);
  }

  #budgetGiven(words: readonly string[]): Given {
    return readArguments(BUDGET_SHAPE, words);
  }
}
