/** A kernel of its own, a project with one commit and a model that says exactly what a test wants. */
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ReplayServer } from "@harness/testkit";
import {
  kernelBinary,
  removeHomes,
  stopKernelAt,
} from "../../../protocol/test/client/support/real-kernel.ts";
import { type KernelHome, kernelHome } from "../../../runtime/test/support/kernel-run.ts";
import {
  args,
  call,
  calls,
  cassetteOf,
  isOpen,
  replay,
} from "../../../runtime/test/support/replay.ts";
import { type Around, cli, type Said } from "./terminal.ts";

/** The files that the kernel reads for the sensors of a machine, for one that has room and is not busy. */
export function idleMachine(folder: string): string {
  mkdirSync(join(folder, "proc"), { recursive: true });
  writeFileSync(join(folder, "proc/meminfo"), "MemTotal: 16777216 kB\nMemAvailable: 12582912 kB\n");
  writeFileSync(join(folder, "proc/loadavg"), "0.10 0.05 0.01 1/500 12345\n");
  mkdirSync(join(folder, "sys/class/power_supply"), { recursive: true });
  return folder;
}

export class Workshop {
  readonly at: KernelHome;
  readonly env: Readonly<Record<string, string>>;
  /** The project of the scene. */
  root = "";
  #count = 0;
  #model: ReplayServer | null = null;

  private constructor(at: KernelHome) {
    this.at = at;
    this.env = {
      APP_HOME: at.home,
      HARNESS_KERNEL_BIN: kernelBinary(),
      HOME: join(at.home, ".."),
      // The load of the machine that runs the tests decides nothing in them, so the kernel sees an idle one.
      HARNESS_SENSORS: idleMachine(join(at.home, "sensors")),
    };
    mkdirSync(join(at.home, "config"), { recursive: true, mode: 0o700 });
  }

  static async open(): Promise<Workshop> {
    return new Workshop(await kernelHome());
  }

  async close(): Promise<void> {
    this.at.system.close();
    this.at.owner.close();
    await stopKernelAt(this.at.home);
    await this.at.kernel.exited;
    await removeHomes();
  }

  git(...words: string[]): string {
    const all = ["-C", this.root, "-c", "user.name=t", "-c", "user.email=t", ...words];
    return execFileSync("git", all, { encoding: "utf8" });
  }

  async scene(turns: unknown[]): Promise<ReplayServer> {
    this.#count += 1;
    const folder = join(this.at.home, "..", `έργο ${this.#count}`);
    mkdirSync(folder);
    this.root = realpathSync(folder);
    writeFileSync(this.inProject("a.txt"), "ένα\n");
    writeFileSync(this.inProject("AGENTS.md"), "Γράφε σύντομα.\n");
    this.git("init", "--quiet", "-b", "main");
    this.git("add", ".");
    this.git("commit", "--quiet", "-m", "first");
    this.#model = null;
    return this.modelSays(turns);
  }

  /** What the model says from now on. It stays at its address, because a model at another one is another model. */
  async modelSays(turns: unknown[]): Promise<ReplayServer> {
    if (this.#model !== null && isOpen(this.#model)) return this.#model.goOn(cassetteOf(turns));
    const { server } = await replay("openai", turns);
    this.#model = server;
    const model = { id: "replay-model", context_window: 128_000, max_output_tokens: 4_096 };
    const provider = {
      id: "replay",
      dialect: "openai",
      base_url: `${server.url}/v1`,
      models: [model],
    };
    this.models({ default: "replay/replay-model", providers: [provider] });
    return server;
  }

  models(file: unknown): void {
    writeFileSync(join(this.at.home, "config", "models.json"), JSON.stringify(file));
  }

  /** What the owner allows in a turn, a day and a month. */
  limits(file: unknown): void {
    const place = join(this.at.home, "config", "limits.json");
    writeFileSync(place, JSON.stringify(file), { mode: 0o600 });
  }

  cli(words: readonly string[], around: Around = {}): Promise<Said> {
    return cli(words, { env: this.env, cwd: this.root, ...around });
  }

  inProject(name: string): string {
    return join(this.root, name);
  }

  /** Waits until a question is open and gives its short code. */
  async questionCode(): Promise<string> {
    for (;;) {
      const { questions } = await this.at.owner.call("trust.approval_list", {});
      if (questions[0] !== undefined) return questions[0].short_code;
      await new Promise((done) => setTimeout(done, 50));
    }
  }
}

export const writes = (path: string, content: string, id = "c1") =>
  calls(call(id, "write"), args({ path, text: content }));
export const bash = (command: string, id = "c1") => calls(call(id, "bash"), args({ command }));
