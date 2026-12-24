/** The terminal of the interface in memory, for tests that type and look. */
import type { Terminal } from "@earendil-works/pi-tui";
import { Emulator } from "./emulator.ts";

const ESC = "\u001b";

export class VirtualTerminal implements Terminal {
  readonly screen: Emulator;
  readonly kittyProtocolActive = false;
  /** Times that something was drawn. */
  frames = 0;
  isStarted = false;
  #onInput: (data: string) => void = () => undefined;
  #onResize: () => void = () => undefined;

  constructor(columns: number, rows: number) {
    this.screen = new Emulator(columns, rows);
  }

  get columns(): number {
    return this.screen.columns;
  }
  get rows(): number {
    return this.screen.rows;
  }
  start(onInput: (data: string) => void, onResize: () => void): void {
    this.isStarted = true;
    [this.#onInput, this.#onResize] = [onInput, onResize];
    this.write(`${ESC}[?2004h`);
  }
  stop(): void {
    this.isStarted = false;
    this.write(`${ESC}[?2004l`);
  }
  async drainInput(): Promise<void> {
    // intentionally empty: nothing is on its way in memory
  }
  write(data: string): void {
    this.frames += 1;
    this.screen.write(data);
  }

  /** One key after the other, as the reader of the real terminal gives them. A paste comes whole. */
  type(...keys: string[]): void {
    for (const key of keys) this.#onInput(key);
  }
  /** Each letter is a key. */
  types(text: string): void {
    this.type(...text);
  }
  pastes(text: string): void {
    this.type(`${ESC}[200~${text}${ESC}[201~`);
  }
  resize(columns: number, rows: number): void {
    this.screen.resize(columns, rows);
    this.#onResize();
  }

  moveBy(lines: number): void {
    if (lines !== 0) this.write(lines > 0 ? `${ESC}[${lines}B` : `${ESC}[${-lines}A`);
  }
  hideCursor(): void {
    this.write(`${ESC}[?25l`);
  }
  showCursor(): void {
    this.write(`${ESC}[?25h`);
  }
  clearLine(): void {
    this.write(`${ESC}[K`);
  }
  clearFromCursor(): void {
    this.write(`${ESC}[J`);
  }
  clearScreen(): void {
    this.write(`${ESC}[2J${ESC}[H`);
  }
  setTitle(title: string): void {
    this.write(`${ESC}]0;${title}\u0007`);
  }
  setProgress(): void {
    // intentionally empty: no test looks at the sign of the window
  }
  setProgramStatus(): void {
    // intentionally empty: no test looks at the sign of the window
  }
}

export const KEY = {
  enter: "\r",
  esc: ESC,
  tab: "\t",
  up: `${ESC}[A`,
  down: `${ESC}[B`,
  pageUp: `${ESC}[5~`,
  pageDown: `${ESC}[6~`,
  backspace: "\u007f",
  ctrlC: "\u0003",
  ctrlD: "\u0004",
  ctrlO: "\u000f",
} as const;
