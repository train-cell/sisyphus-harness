/** `demo --studio` as a program of its own, in a home full of things that it may not read, and the terminal that belongs to it. */
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { BRAND } from "@harness/protocol";
import { kernelBinary } from "../../../protocol/test/client/support/real-kernel.ts";

const PROGRAM = join(import.meta.dirname, "../../src/bin.ts");
/** Whoever reads one of these fails: they are broken, or nobody may open them. */
const TRAPS = {
  ".gitconfig": "[this is no configuration",
  [`${BRAND.homeDir}/config/models.json`]: "{ this is no JSON",
  [`${BRAND.homeDir}/config/limits.json`]: "{ this is no JSON",
};
const ALL_PROCESSES = 64 * 1024 * 1024;

export class Trial {
  readonly #folder: string;
  readonly #child: ChildProcess;
  readonly ended: Promise<number | null>;
  /** Each program that was seen at work, with the time at which it began: a number is given again to another program. */
  readonly #seen = new Map<string, string>();
  said = "";

  private constructor(words: readonly string[]) {
    // The trial makes its own folder inside of this one, and the path of a socket may have about a hundred letters.
    this.#folder = realpathSync(mkdtempSync("/tmp/trial-"));
    for (const [name, text] of Object.entries(TRAPS)) {
      const place = join(this.home, name);
      mkdirSync(dirname(place), { recursive: true });
      writeFileSync(place, text);
      chmodSync(place, 0o000);
    }
    mkdirSync(this.temporary);
    this.#child = spawn(process.execPath, [PROGRAM, "demo", "--studio", "--print-code", ...words], {
      env: {
        ...{ PATH: process.env.PATH ?? "", HOME: this.home, TMPDIR: this.temporary },
        HARNESS_KERNEL_BIN: kernelBinary(),
      },
      cwd: this.home,
      stdio: ["ignore", "pipe", "pipe"],
    });
    for (const pipe of [this.#child.stdout, this.#child.stderr])
      pipe?.setEncoding("utf8").on("data", (piece: string) => {
        this.said += piece;
      });
    this.ended = new Promise((done) => this.#child.once("close", done));
  }

  /** `until`: what it has to say first. Without it the page is open, and somebody can sign in. */
  static async open(words: readonly string[], until = /code for the page: \S+/): Promise<Trial> {
    const trial = new Trial(words);
    while (!until.test(trial.said)) {
      if (trial.#child.exitCode !== null) throw new Error(`it has ended: ${trial.said}`);
      await new Promise((done) => setTimeout(done, 50));
    }
    return trial;
  }

  get home(): string {
    return join(this.#folder, "home");
  }
  get temporary(): string {
    return join(this.#folder, "tmp");
  }
  get url(): string {
    return /http:\/\/127\.0\.0\.1:\d+/.exec(this.said)?.[0] ?? "";
  }
  get code(): string {
    return /code for the page: (\S+)/.exec(this.said)?.[1] ?? "";
  }

  /** What a person types in the terminal of the trial, after the line that they were shown. */
  types(line: string): { exit: number | null; screen: string } {
    const shown = /^ {2}(\. '.+')$/m.exec(this.said)?.[1] ?? "exit 99";
    const { status, stdout, stderr } = spawnSync("/bin/bash", ["-c", `${shown}\n${line}`], {
      env: { PATH: process.env.PATH ?? "" },
      encoding: "utf8",
    });
    return { exit: status, screen: `${stdout}${stderr}` };
  }

  /** The ID of the run with this task. */
  runWith(goal: string): string {
    const { screen } = this.types(`${BRAND.command} history --json`);
    const { runs } = JSON.parse(screen) as { runs: { goal: string; run_id: string }[] };
    return runs.find((run) => run.goal === goal)?.run_id ?? "";
  }

  signal(name: NodeJS.Signals): void {
    this.atWork();
    this.#child.kill(name);
  }

  /** The programs that work in the folders of the trial. A run does not name its place in its words, so this asks where each program stands. */
  atWork(): string[] {
    const { stdout } = spawnSync(
      "lsof",
      ["-a", "-d", "cwd", "-u", String(process.getuid?.()), "-Fpn"],
      {
        ...{ encoding: "utf8", maxBuffer: ALL_PROCESSES },
      },
    );
    let pid = "";
    const inside = new Set<string>();
    for (const line of stdout.split("\n")) {
      if (line.startsWith("p")) pid = line.slice(1);
      if (line.startsWith("n") && line.includes(this.temporary)) inside.add(pid);
    }
    const programs = processes().filter(
      ({ id, words }) => inside.has(id) || words.includes(this.temporary),
    );
    for (const { id, began } of programs) this.#seen.set(id, began);
    return programs.map(({ words }) => words);
  }

  /** What is still there of it: folders, programs that name its place, and those that were seen at work there. */
  left(): string[] {
    const programs = processes().filter(
      ({ id, began, words }) => this.#seen.get(id) === began || words.includes(this.temporary),
    );
    return [...readdirSync(this.temporary), ...programs.map(({ words }) => words)];
  }

  /** What the programs of the trial have for a name in their surroundings. */
  given(name: string): string {
    return this.types(`printf %s "$${name}"`).screen;
  }

  /** What Node.js keeps of compiled code in the home of the trial. */
  compiled(): string[] {
    const folder = join(this.given("APP_HOME"), "cache/code");
    return readdirSync(folder, { recursive: true }).map(String);
  }

  /** Whether the traps of the home stand there as they were, and nothing beside them. */
  homeFiles(): string[] {
    return readdirSync(this.home, { recursive: true }).map(String).sort();
  }

  async close(): Promise<void> {
    if (this.#child.exitCode === null && this.#child.signalCode === null) this.signal("SIGINT");
    await this.ended;
    rmSync(this.#folder, { recursive: true, force: true });
  }
}

/** Without the surroundings of any program, which may hold secrets of others. */
function processes(): { id: string; began: string; words: string }[] {
  const { stdout } = spawnSync("ps", ["-axo", "pid=,lstart=,command="], {
    ...{
      encoding: "utf8",
      maxBuffer: ALL_PROCESSES,
      env: { PATH: process.env.PATH ?? "", LC_ALL: "C" },
    },
  });
  return stdout.split("\n").flatMap((line) => {
    const [, id, began, words] =
      /^\s*(\d+)\s+(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(.*)$/.exec(line) ?? [];
    return id === undefined || began === undefined || words === undefined
      ? []
      : [{ id, began, words }];
  });
}
