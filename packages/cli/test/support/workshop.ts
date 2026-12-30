/** A kernel of its own, a project with one commit and a model that says exactly what a test wants. */
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { ReplayServer, ReplayServerOptions } from "@harness/testkit";
import {
  kernelBinary,
  removeHome,
  stopKernelAt,
} from "../../../protocol/test/client/support/real-kernel.ts";
import { type KernelHome, kernelHome } from "../../../runtime/test/support/kernel-run.ts";
import {
  args,
  call,
  calls,
  cassetteOf,
  isOpen,
  noWait,
  replay,
} from "../../../runtime/test/support/replay.ts";
import { type Around, cli, type Said } from "./terminal.ts";
import { endWorkers } from "./workers.ts";

/** The files that the kernel reads for the sensors of a machine: its memory and its load. */
function writeSensors(folder: string, busy: boolean): string {
  mkdirSync(join(folder, "proc"), { recursive: true });
  const [available, load] = busy ? [524288, "64.00 60.00 50.00"] : [12582912, "0.10 0.05 0.01"];
  writeFileSync(
    join(folder, "proc/meminfo"),
    `MemTotal: 16777216 kB\nMemAvailable: ${available} kB\n`,
  );
  writeFileSync(join(folder, "proc/loadavg"), `${load} 1/500 12345\n`);
  mkdirSync(join(folder, "sys/class/power_supply"), { recursive: true });
  return folder;
}

/** Only a net: a program that has said its last line ends by itself. */
const LAST_MS = 60_000;

/**
 * Waits for the programs that worked on a run in the background. The command line starts them, so they are not the kernel's, and nobody waits
 * for them: after their last line Node.js still writes their compiled code into the home. Each has its log open until it is gone.
 */
async function backgroundEnds(appHome: string): Promise<void> {
  const folder = join(appHome, "logs");
  const logs = existsSync(folder) ? readdirSync(folder).map((name) => join(folder, name)) : [];
  for (const until = Date.now() + LAST_MS; logs.length > 0; ) {
    const { stdout, error } = spawnSync("lsof", ["-t", "--", ...logs], { encoding: "utf8" });
    if (error !== undefined) throw error;
    const alive = stdout.trim().split("\n").join(" and ");
    if (alive === "") return;
    if (Date.now() > until) throw new Error(`a run in the background still works: ${alive}`);
    await new Promise((done) => setTimeout(done, 25));
  }
}

type Sleep = NonNullable<ReplayServerOptions["sleep"]>;

export class Workshop {
  readonly at: KernelHome;
  readonly env: Readonly<Record<string, string>>;
  /** The project of the scene. */
  root = "";
  #count = 0;
  #model: ReplayServer | null = null;
  #sleep: Sleep = noWait;

  private constructor(at: KernelHome) {
    this.at = at;
    this.env = {
      APP_HOME: at.home,
      HARNESS_KERNEL_BIN: kernelBinary(),
      HOME: join(at.home, ".."),
      // The kernel of these tests is started by the test, which gives it its own quiet folder beside the home (`startKernel`),
      // so `sensors` writes there. This folder is for a kernel that a CLI process starts; it is idle, so the load of the machine
      // that runs the tests decides nothing.
      // This home is gone after the test, so no program keeps its compiled code there (`code-cache.test.ts`), and none works on for that.
      NODE_DISABLE_COMPILE_CACHE: "1",
      // No test writes into the clipboard of the person at this computer.
      HARNESS_COPY_PROGRAM: "",
      // None opens their microphone either.
      HARNESS_RECORD_PROGRAM: "",
      // None opens a program with a window.
      HARNESS_OPEN_PROGRAM: "",
      // And none reads what lies in their clipboard.
      HARNESS_PASTE_PROGRAM: "",
      HARNESS_SENSORS: writeSensors(join(at.home, "sensors"), false),
    };
    mkdirSync(join(at.home, "config"), { recursive: true, mode: 0o700 });
  }

  /** `keepsSecrets` is for a scene with a word of the gate (`Changes`): its mark needs the key of the kernel. */
  static async open(
    options: NonNullable<Parameters<typeof kernelHome>[0]> = {},
  ): Promise<Workshop> {
    return new Workshop(await kernelHome(options));
  }

  async close(): Promise<void> {
    await endWorkers(this.at.home, join(this.at.home, ".."));
    this.at.system.close();
    this.at.owner.close();
    await stopKernelAt(this.at.home);
    await this.at.kernel.exited;
    await backgroundEnds(this.at.home);
    // Only its own home: a test can have another workshop open beside this one.
    await removeHome(this.at.home);
  }

  git(...words: string[]): string {
    const all = ["-C", this.root, "-c", "user.name=t", "-c", "user.email=t", ...words];
    return execFileSync("git", all, { encoding: "utf8" });
  }

  /** `time`: for a model that takes the time that its turns name, or as long as the test wants. Else nothing waits. */
  async scene(turns: unknown[], time?: ReplayServerOptions): Promise<ReplayServer> {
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
    this.#sleep = noWait;
    return this.modelSays(turns, time);
  }

  /** What the model says from now on. It stays at its address, because a model at another one is another model. */
  async modelSays(turns: unknown[], time?: ReplayServerOptions): Promise<ReplayServer> {
    if (time !== undefined) this.#sleep = time.sleep ?? noWait;
    if (this.#model !== null && isOpen(this.#model)) return this.#model.goOn(cassetteOf(turns));
    // The server stays, also when the test gives the model another time.
    const sleep: Sleep = (ms, signal) => this.#sleep(ms, signal);
    const { server } = await replay("openai", turns, {}, { ...time, sleep });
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

  /** The owner says of the model of this scene what one picture costs at most. Null: it gets none. */
  sees(tokens: number | null): void {
    const file = JSON.parse(readFileSync(join(this.at.home, "config", "models.json"), "utf8"));
    const [provider] = file.providers;
    provider.models = [{ ...provider.models[0], most_tokens_per_picture: tokens }];
    this.models(file);
  }

  /** Makes the machine the kernel sees busy (little memory free, a high load) or idle again, without a new kernel. */
  sensors(state: "busy" | "idle"): void {
    writeSensors(`${this.at.home}-machine`, state === "busy");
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
    // Without a folder the name would be one of this checkout, and a test would write over its files.
    if (this.root === "") throw new Error("there is no project yet: a scene makes it");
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
/** A command that changes nothing and that no rule allows, so the run waits for a person. */
export const needsYes = (id = "c1") => bash("date -u", id);
/** Puts one text in the place of another one in a file that is there. */
export const edits = (path: string, old: string, now: string, id = "c1") =>
  calls(call(id, "edit"), args({ path, edits: [{ old, text: now }] }));
