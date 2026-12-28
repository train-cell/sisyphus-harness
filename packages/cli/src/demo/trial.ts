/**
 * `demo --studio`: a home with six tasks in it, and the Studio beside it, for a trial with somebody who does not know the program (plan H13,
 * "Usability trial"). Every task was given to the real program, with the real kernel, and has ended or stopped there. Only the model is
 * played. Nothing of the person is read, and at the end nothing of it is left: no folder, no kernel, no page.
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { BRAND, KernelClient } from "@harness/protocol";
import { parseCassette, type ReplayServer } from "@harness/testkit";
import type { ExitCode } from "../exit.ts";
import type { Language } from "../history/language.ts";
import type { Io } from "../io.ts";
import { main } from "../main.ts";
import { actsOf, keepAnswer } from "../work/folders.ts";
import { projectAt } from "../work/project.ts";
import { openScene, type Scene } from "./scene.ts";
import * as tasks from "./trial-tasks.ts";

const PROGRAM = fileURLToPath(new URL("../bin.ts", import.meta.url));
const WINDOW = 128_000;
/** A trial takes an hour at the most. So long the open question waits, and so long its run may work. */
const MINUTES = "240";
/** Only nets under a program that hangs. On a busy computer a run needs its time to begin. */
const BEGINS_MS = 120_000;
const LOOK_MS = 50;
/** The kernel gives a run to somebody else five seconds after its program has gone. */
const LOST_MS = 6_000;
const EDITS = ["--mode", "accept-edits"];

export interface TrialOptions {
  readonly binary: string;
  readonly language: Language;
  /** The words for `web`: its port, and whether the code is shown without a terminal. */
  readonly web: readonly string[];
  /** The terminal of whoever leads the trial. */
  readonly io: Io;
  readonly tell: (text: string) => void;
}

export async function playTrial(options: TrialOptions): Promise<ExitCode> {
  const { binary, language, web, io, tell } = options;
  const words = tasks.WORDS_OF_TRIAL[language];
  const first = parseCassette(tasks.lastRecording(language));
  const scene = await openScene(binary, first, io.interrupted, WINDOW);
  // The clock of the person, so that the terminal and the page say the same time.
  const { TZ: _, ...world } = scene.env;
  const env = { ...world, LC_ALL: language === "el" ? "el_GR.UTF-8" : "C.UTF-8" };
  const trial = new Trial(scene, env, language, io.interrupted);
  try {
    tell(`${words.begins}\n`);
    await trial.playAll((at) => tell(`· ${at}/6\n`));
    tell(`\n${words.terminal}\n\n  . '${trial.terminal()}'\n\n${words.ends}\n\n`);
    // The page shows the runs of every project, and begins new ones in this one alone. So here the last task of the trial goes on.
    return await main(["web", ...web], { ...io, env, cwd: scene.world.projects.diary.root });
  } finally {
    // A run ends when its kernel has gone, also one that the page or the other terminal has begun.
    await scene.close();
    tell(`${words.gone}\n`);
  }
}

class Trial {
  readonly #scene: Scene;
  readonly #env: Record<string, string>;
  readonly #language: Language;
  readonly #signal: AbortSignal;
  #model: ReplayServer;

  constructor(scene: Scene, env: Record<string, string>, language: Language, signal: AbortSignal) {
    this.#scene = scene;
    this.#env = env;
    this.#language = language;
    this.#signal = signal;
    this.#model = scene.server;
  }

  async playAll(step: (at: number) => void): Promise<void> {
    const goals = tasks.GOALS[this.#language];
    const recordings = tasks.recordingsOf(this.#language);
    const { home, projects } = this.#scene.world;
    const { workNotes, archiveNotes, ledger, diary, archiveDiary } = projects;
    const prices = join(home, "work", "prices");
    this.#git(home, "init", "-q", "-b", "main", prices);
    this.#addFiles(prices, tasks.PRICE_FILES);
    this.#git(ledger.root, "checkout", "-q", "-b", tasks.OTHER_BRANCH);
    this.#addFiles(archiveNotes.root, { "old-exports/2024.csv": "day;note\n2024-01-05;first\n" });
    this.#addFiles(diary.root, { [tasks.DIARY_FILE]: tasks.DIARY });
    const known = [archiveDiary, ledger, workNotes, diary, archiveNotes].map(({ root }) => root);
    for (const root of [...known, prices]) await this.#isKnown(root);
    // Each project has one task, so the changes that the page shows are those of that task alone.
    const all = [
      () => this.#play(archiveDiary.root, goals.rightBranch),
      () => this.#play(ledger.root, goals.wrongBranch),
      () => this.#play(workNotes.root, goals.twice),
      () => this.#play(prices, goals.failedCheck),
      () => this.#cutOff(diary.root, goals.cutOff),
      () => this.#asks(archiveNotes.root, goals.risky),
    ];
    const says = [
      ...[recordings.rightBranch, recordings.wrongBranch, recordings.twice],
      ...[recordings.failedCheck, recordings.cutOff, tasks.lastRecording(this.#language)],
    ];
    for (const [at, one] of all.entries()) {
      this.#signal.throwIfAborted();
      step(at + 1);
      this.#model = this.#scene.server.goOn(parseCassette(says[at]));
      await one();
    }
  }

  /** The files belong to the project from its beginning, so no task has made them. */
  #addFiles(root: string, files: Readonly<Record<string, string>>): void {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, name)), { recursive: true });
      writeFileSync(join(root, name), text);
    }
    this.#git(root, "add", "-A");
    this.#git(root, "commit", "-q", "-m", "Add the files of the project");
  }

  /** The person of this home has worked here before, so they have said long ago that the tests of the project may start. */
  async #isKnown(cwd: string): Promise<void> {
    const { root } = (await projectAt(cwd, this.#env)).ref;
    const acts = await actsOf(root);
    if (acts.length > 0) await keepAnswer(this.#env.APP_HOME ?? "", { root, answer: "yes", acts });
  }

  #git(cwd: string, ...words: string[]): void {
    const who = ["-c", "user.name=Synthetic Builder", "-c", "user.email=builder@example.com"];
    execFileSync("git", [...who, ...words], { cwd, env: this.#env, stdio: "ignore" });
  }

  async #play(cwd: string, goal: string): Promise<void> {
    await this.#scene.play(["run", goal, ...EDITS], { cwd, env: this.#env });
  }

  /** It has read the diary, and its model thinks for so long that nobody sees the end of it. */
  async #cutOff(cwd: string, goal: string): Promise<void> {
    const child = this.#begin(cwd, ["run", goal, ...EDITS]);
    const { player } = this.#model;
    await this.#until(child, async () => player.requests.length > 0 && player.remaining() === 0);
    child.kill("SIGKILL");
    if (!hasEnded(child)) await once(child, "exit");
    await pause(LOST_MS, undefined, { signal: this.#signal });
  }

  /** It stops at a question, and goes on when somebody answers. */
  async #asks(cwd: string, goal: string): Promise<void> {
    const waits = ["--wait-minutes", MINUTES, "--max-minutes", MINUTES];
    const child = this.#begin(cwd, ["run", goal, ...EDITS, ...waits]);
    await this.#asOwner((owner) =>
      this.#until(child, async () => {
        const { questions } = await owner.call("trust.approval_list", {});
        return questions.length > 0;
      }),
    );
  }

  /** A run in a program of its own, as in another terminal. */
  #begin(cwd: string, words: readonly string[]): ChildProcess {
    const child = spawn(process.execPath, [PROGRAM, ...words], {
      ...{ cwd, env: this.#env, stdio: "ignore" as const },
    });
    // intentionally ignored: whoever waits for its work sees that there is no program
    child.on("error", () => undefined);
    return child;
  }

  async #until(child: ChildProcess, isSo: () => Promise<boolean>): Promise<void> {
    for (const last = Date.now() + BEGINS_MS; !(await isSo()); ) {
      if (hasEnded(child) || Date.now() > last)
        throw new Error("a task of the trial did not come to the place where it has to stop");
      await pause(LOOK_MS, undefined, { signal: this.#signal });
    }
  }

  async #asOwner<Result>(work: (owner: KernelClient) => Promise<Result>): Promise<Result> {
    const owner = await KernelClient.connect({ appHome: this.#env.APP_HOME ?? "", as: "owner" });
    try {
      return await work(owner);
    } finally {
      owner.close();
    }
  }

  /** What makes another terminal one of this trial. It is read by the shell and not started, and it has no secret in it. */
  terminal(): string {
    const { world } = this.#scene;
    const place = join(world.root, "terminal");
    const lines = Object.entries(this.#env)
      .filter(([name]) => name !== "PATH")
      .map(([name, value]) => `export ${name}=${quoted(value)}`);
    const program = [process.execPath, PROGRAM].map(quoted).join(" ");
    const text = [
      ...lines,
      `${BRAND.command}() { ${program} "$@"; }`,
      `cd ${quoted(world.home)}`,
      "",
    ].join("\n");
    writeFileSync(place, text, { mode: 0o600 });
    return place;
  }
}

const quoted = (word: string): string => `'${word.replaceAll("'", "'\\''")}'`;
const hasEnded = ({ exitCode, signalCode, pid }: ChildProcess): boolean =>
  exitCode !== null || signalCode !== null || pid === undefined;
