/** The real program in a pseudo terminal: a test types and reads the screen as a person does. */
import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { Workshop } from "../../support/workshop.ts";
import { Emulator } from "./emulator.ts";

const HERE = import.meta.dirname;
const PROGRAM = resolve(HERE, "../../../src/bin.ts");
const MOST_MS = 15_000;

export interface Ended {
  /** The exit code, or minus the number of the signal that has ended it. */
  readonly code: number;
  /** The settings of the terminal are the ones from before. */
  readonly isSame: boolean;
  readonly wasOpen: boolean;
}

export interface Given {
  readonly words?: readonly string[];
  readonly columns?: number;
  readonly rows?: number;
  readonly env?: Readonly<Record<string, string>>;
  /** What the terminal answers to a question of the program. Without it only which kind it is, as every real terminal does. */
  readonly answers?: (asked: string) => string;
}

/** The end of each round of questions: `ESC [ c`. */
const KIND = "\u001b[c";
const SAYS_KIND = "\u001b[?62;22c";

export class Terminal {
  readonly screen: Emulator;
  readonly ended: Promise<Ended>;
  /** When the program itself was started, by `performance.now()`. */
  readonly begun: Promise<number>;
  readonly #driver: ChildProcessWithoutNullStreams;
  #result: Ended | null = null;

  constructor(shop: Pick<Workshop, "root" | "env">, given: Given = {}) {
    const { words = [], columns = 80, rows = 30, env = {}, answers = () => SAYS_KIND } = given;
    this.screen = new Emulator(columns, rows);
    const program = [process.execPath, PROGRAM, ...words];
    const size = [String(columns), String(rows)];
    this.#driver = spawn("python3.12", [join(HERE, "pseudo-terminal.py"), ...size, ...program], {
      cwd: shop.root,
      env: {
        PATH: process.env.PATH ?? "",
        TERM: "xterm-256color",
        COLORTERM: "truecolor",
        LANG: "en_US.UTF-8",
        // Each home of a test is new, so the compiled code would be written there for nobody: with a busy disk the program then took 8 to 17 seconds
        // to end, and 0.4 without it. What the program does is the same (`code-cache.test.ts`).
        NODE_DISABLE_COMPILE_CACHE: "1",
        ...shop.env,
        ...env,
      },
    });
    const letters = new StringDecoder("utf8");
    let asked = "";
    this.#driver.stdout.on("data", (piece: Buffer) => {
      const text = letters.write(piece);
      this.screen.write(text);
      asked += text;
      for (let at = asked.indexOf(KIND); at >= 0; at = asked.indexOf(KIND)) {
        this.type(answers(asked.slice(0, at + KIND.length)));
        asked = asked.slice(at + KIND.length);
      }
      asked = asked.slice(-1_000);
    });
    let said = "";
    const { promise, resolve: begin } = Promise.withResolvers<number>();
    this.begun = promise;
    this.#driver.stderr.on("data", (piece: Buffer) => {
      if (said === "") begin(performance.now());
      said += piece.toString();
    });
    // intentionally ignored: orders for a driver that has ended mean nothing any more
    this.#driver.stdin.on("error", () => undefined);
    this.ended = new Promise((done, fail) => {
      this.#driver.once("close", () => {
        const last = said.trimEnd().split("\n").at(-1) ?? "";
        if (!last.startsWith("{")) return fail(new Error(`the driver said: ${said}`));
        this.#result = JSON.parse(last) as Ended;
        done(this.#result);
      });
    });
  }

  get text(): string {
    return this.screen.text;
  }

  /** Keys, or a whole text at once. */
  type(...keys: string[]): void {
    for (const key of keys) this.#order({ type: Buffer.from(key).toString("base64") });
  }

  pastes(text: string): void {
    this.type(`\u001b[200~${text}\u001b[201~`);
  }

  resize(columns: number, rows: number): void {
    this.screen.resize(columns, rows);
    this.#order({ resize: [columns, rows] });
  }

  signal(signal: "SIGTERM" | "SIGINT" | "SIGKILL"): void {
    this.#order({ signal });
  }

  /** The window is closed. */
  hangup(): void {
    this.#order({ hangup: true });
  }

  /** The words count, not where the terminal has broken their line. */
  async sees(what: string | RegExp, ms = MOST_MS): Promise<void> {
    const isIn = (text: string) =>
      typeof what === "string" ? text.includes(what) : what.test(text);
    const isThere = () => isIn(this.text) || isIn(this.text.replace(/\s+/g, " "));
    await this.#until(isThere, ms, `"${what}" is not there`);
  }

  async seesNot(what: string, ms = MOST_MS): Promise<void> {
    await this.#until(() => !this.text.includes(what), ms, `"${what}" is still there`);
  }

  /** In a plain terminal the lines scroll away, so everything that was ever written counts. */
  async hears(what: string, ms = MOST_MS): Promise<void> {
    await this.#until(() => this.screen.raw.includes(what), ms, `"${what}" was not said`);
  }

  /** Closes what is still open, so that no program outlives its test. */
  async close(): Promise<void> {
    if (this.#result !== null) return;
    this.#driver.stdin.end();
    // intentionally ignored: how it ended was not asked for
    await this.ended.catch(() => undefined);
  }

  /** Keeps the screen as a text, for people who want to look at it. */
  save(name: string): void {
    const folder = process.env.TUI_SCREENS;
    if (folder === undefined || folder === "") return;
    mkdirSync(folder, { recursive: true });
    const { columns, rows, cursor } = this.screen;
    const head = `${name} · ${columns}×${rows} · cursor ${cursor.row + 1}:${cursor.column + 1}`;
    writeFileSync(join(folder, `${name}.txt`), `${head}\n${"=".repeat(columns)}\n${this.text}\n`);
  }

  #order(order: unknown): void {
    if (this.#result === null) this.#driver.stdin.write(`${JSON.stringify(order)}\n`);
  }

  async #until(is: () => boolean, ms: number, why: string): Promise<void> {
    for (const end = Date.now() + ms; !is(); ) {
      if (Date.now() > end || this.#result !== null)
        throw new Error(`${why}. The screen:\n${this.text}\n${JSON.stringify(this.#result)}`);
      await new Promise((done) => setTimeout(done, 20));
    }
  }
}

export const pause = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
