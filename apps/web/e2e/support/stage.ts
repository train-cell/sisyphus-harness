/** The real program: a kernel of its own, a project, a recorded model, and `web` as a process of its own like in a terminal. */
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { Workshop } from "../../../../packages/cli/test/support/workshop.ts";
import { closeReplays } from "../../../../packages/runtime/test/support/replay.ts";

const PROGRAM = fileURLToPath(new URL("../../../../packages/cli/src/bin.ts", import.meta.url));

export class Stage {
  readonly shop: Workshop;
  readonly #webs: Web[] = [];

  private constructor(shop: Workshop) {
    this.shop = shop;
  }

  static async open(): Promise<Stage> {
    return new Stage(await Workshop.open());
  }
  /** In a home that is there already. The stage closes it. */
  static in(shop: Workshop): Stage {
    return new Stage(shop);
  }

  web(...words: readonly string[]): Promise<Web> {
    return this.webWith("--print-code", "--port", "0", ...words);
  }

  /** Exactly these words after `web`. Nobody sits at a terminal here. */
  webWith(...words: readonly string[]): Promise<Web> {
    return this.webAs({}, ...words);
  }

  /** With more settings than the workshop has. */
  async webAs(env: Readonly<Record<string, string>>, ...words: readonly string[]): Promise<Web> {
    const web = new Web(["web", ...words], this.shop, env);
    this.#webs.push(web);
    await web.opened;
    return web;
  }

  /** Begins a run that works on its own, as a person does it in a terminal. */
  async begins(goal: string, ...words: readonly string[]): Promise<string> {
    const said = await this.shop.cli(["run", "--detach", "--json", ...words, goal]);
    if (said.exit !== 0) throw new Error(said.screen);
    return (said.json() as { run_id: string }).run_id;
  }

  async close(): Promise<void> {
    for (const web of this.#webs) await web.stop();
    await closeReplays();
    await this.shop.close();
  }
}

export class Web {
  readonly #process: ChildProcess;
  readonly #ended: Promise<unknown>;
  out = "";
  err = "";
  readonly opened: Promise<void>;

  constructor(
    words: readonly string[],
    shop: Workshop,
    env: Readonly<Record<string, string>> = {},
  ) {
    const child = spawn(process.execPath, [PROGRAM, ...words], {
      cwd: shop.root,
      env: { ...process.env, ...shop.env, ...env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.#process = child;
    this.#ended = once(child, "exit");
    child.stdout?.on("data", (piece) => {
      this.out += String(piece);
    });
    child.stderr?.on("data", (piece) => {
      this.err += String(piece);
    });
    this.opened = this.#says(
      () =>
        this.url !== "" && (this.#codes().length > 0 || /nobody can read a code/.test(this.err)),
    );
  }

  /** Where the page is, with the run in it when one was named. */
  get url(): string {
    return /http:\/\/127\.0\.0\.1:\d+[^\s"]*/.exec(this.out)?.[0] ?? "";
  }

  get pid(): number {
    return this.#process.pid ?? -1;
  }

  #codes(): string[] {
    return [...this.err.matchAll(/code for the page: (\S+)/g)].map(([, code = ""]) => code);
  }

  /** The code that nobody has used yet. */
  get code(): string {
    return this.#codes().at(-1) ?? "";
  }

  /** Enter in the terminal shows another code. */
  async anotherCode(): Promise<string> {
    const before = this.#codes().length;
    this.#process.stdin?.write("\n");
    await this.#says(() => this.#codes().length > before);
    return this.code;
  }

  async #says(isThere: () => boolean): Promise<void> {
    while (!isThere()) {
      if (this.#process.exitCode !== null) throw new Error(`web has ended: ${this.out}${this.err}`);
      await new Promise((done) => setTimeout(done, 20));
    }
  }

  /** Ctrl-C, and the code with which the program ends. */
  async stop(): Promise<number | null> {
    if (this.#process.exitCode === null) this.#process.kill("SIGINT");
    await this.#ended;
    return this.#process.exitCode;
  }
}
