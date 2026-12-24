/**
 * A task of several agents as the program works on it: a kernel of its own with the run that leads, a project with git, the hands that begin
 * the runs of the agents, their tools in the sandbox, and the checks. Only the model is played. It answers over HTTP, each agent by the
 * branch that it works on.
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BRAND, type ContractTypes, type MethodResults } from "@harness/protocol";
import type { RunGrant, TaskContract } from "@harness/runtime";
import type { ReplayServer } from "@harness/testkit";
import { expect } from "vitest";
import type { WorkResult } from "../../../cli/src/work/assemble.ts";
import { newRunId } from "../../../cli/src/work/begin.ts";
import { checksFor } from "../../../cli/src/work/checks.ts";
import { contractOf } from "../../../cli/src/work/contract.ts";
import { projectAt } from "../../../cli/src/work/project.ts";
import { guardAtStart } from "../../../cli/test/support/guards.ts";
import { at as only, partOf } from "../../../cli/test/support/team.ts";
import { bash, Workshop, writes } from "../../../cli/test/support/workshop.ts";
import { takeOver } from "../../../runtime/test/support/kernel-run.ts";
import { cassetteOf, noWait, replay, says, text } from "../../../runtime/test/support/replay.ts";
import { Board } from "../../src/board/board.ts";
import { inOrder, type NewCard } from "../../src/board/card.ts";
import { type BoardState, cardOn } from "../../src/board/state.ts";
import type { Crew } from "../../src/crew/crew.ts";
import { Stage } from "../../src/stage/stage.ts";
import { type CrewOrder, type Desk, type Given, HOLDS, Leader, leads, MODEL } from "./assembly.ts";

type Run = MethodResults["run.get"];
type RunEvent = ContractTypes["RunEvent"];
/** One answer of the model. */
export type Turn = object;
/** What an agent says that works in the stage itself: a planner, the executor, or the one for the rest. They come one after the other. */
const IN_STAGE = "stage";
/** What is said to whoever asks. */
const ANYBODY = "any";
/**
 * What the agents of each part are told by their model: the first worker, the second one, and so on. Under `stage` it is what the agents
 * say that work in the stage itself, one after the other.
 */
export type Plays = Readonly<Record<string, readonly (readonly Turn[])[]>>;

/** A model on another computer gets as many requests at once as there are agents. One on this computer would have to be measured before. */
const FAR = "https://models.example:443";
export const STAGE = `${BRAND.command}/whole`;

const tagged = (id: string, attempt: number, turn: Turn): Turn => {
  if (id === ANYBODY) return turn;
  return id === IN_STAGE ? only(`branch ${STAGE}, at`, turn) : partOf(id, turn, attempt);
};

export const git = (folder: string, ...words: string[]): string =>
  execFileSync("git", ["-C", folder, "-c", "user.name=t", "-c", "user.email=t", ...words], {
    encoding: "utf8",
  });
export const put = (folder: string, name: string, text: string): void => {
  mkdirSync(join(folder, name, ".."), { recursive: true });
  writeFileSync(join(folder, name), text);
};
export const read = (folder: string, name: string): string =>
  readFileSync(join(folder, name), "utf8");

export const card = (id: string, scope: string[], more: Partial<NewCard> = {}): NewCard => ({
  ...{ id, scope, title: `Μέρος ${id}`, goal: `Κάνε το ${id}`, done: [], after: [] },
  ...more,
});

/** The last answer of an agent. */
export const answers = (words = "Έτοιμο."): Turn => says(text(words));
/** An agent that writes files with its tool and says so. */
export const wrote = (files: Readonly<Record<string, string>>, words?: string): readonly Turn[] => [
  ...Object.entries(files).map(([path, content], at) => writes(path, content, `w${at}`)),
  answers(words ?? `Έγραψα το ${Object.keys(files).join(", ")}.`),
];
/** An agent that runs a command, and then answers. */
export const ran = (command: string, words?: string): readonly Turn[] => [
  bash(command),
  answers(words),
];
/** An agent that asks three times for the same thing that cannot be. Then its run ends with `repeated_failure`. */
export const stuck = (): readonly Turn[] =>
  Array.from({ length: 3 }, (_, at) => bash("test -f there-is-no-such-file", `s${at}`));
/** A provider that has too much to do, for all three tries of a run. */
export const away = (): readonly Turn[] =>
  Array.from({ length: 3 }, () => ({
    chunks: [],
    finish: { error: { status: 529, retry_after_ms: 1 } },
  }));

/** An answer that has used up so many tokens. */
export const spends = (turn: Turn, tokens: number): Turn => ({
  ...turn,
  usage: {
    dialect: "openai",
    prompt_tokens: tokens,
    completion_tokens: 1,
  },
});
/** An answer that waits until the test lets it go. */
export const held = (turn: Turn): Turn => {
  const { chunks } = turn as { readonly chunks: readonly object[] };
  return {
    ...turn,
    chunks: chunks.map((chunk, at) => (at === 0 ? { ...chunk, delay_ms: 1 } : chunk)),
  };
};

export interface SiteOptions {
  readonly contract?: Partial<TaskContract>;
  /** The program leads the whole task itself, so nobody works on its run yet. */
  readonly isLed?: boolean;
  /** The conversation works in the folder of the person, and not in a copy. */
  readonly isInFolder?: boolean;
}

const PROGRAM = join(import.meta.dirname, "crew-program.ts");

export class Site {
  readonly shop: Workshop;
  readonly project: string;
  readonly base: string;
  readonly notes: string[] = [];
  stop = new AbortController();
  /** Asked before each answer that is `held`. */
  hold: () => Promise<void> = async () => undefined;
  /** The run that leads the task, as whoever works on it now has it. */
  #desk: Desk;
  #leader: Leader | null = null;
  #model: ReplayServer | null = null;

  private constructor(shop: Workshop, project: string, grant: RunGrant) {
    this.shop = shop;
    this.project = project;
    this.base = git(project, "rev-parse", "HEAD").trim();
    this.#desk = { appHome: shop.at.home, env: shop.env, grant, branch: STAGE };
  }

  static async open({
    contract = {},
    isLed = false,
    isInFolder = false,
  }: SiteOptions = {}): Promise<Site> {
    const shop = await Workshop.open();
    const place = realpathSync(join(shop.at.home, ".."));
    const project = join(place, "έργο");
    mkdirSync(project);
    shop.root = project;
    git(project, "init", "--quiet", "-b", "main");
    put(project, "α.txt", "ένα\nδύο\nτρία\n");
    git(project, "add", ".");
    git(project, "commit", "--quiet", "-m", "first");
    const whole = join(place, "whole");
    git(project, "worktree", "add", "--quiet", "-b", STAGE, whole);
    const site = new Site(
      shop,
      project,
      await leadIn(shop, project, isInFolder ? null : whole, contract),
    );
    if (!isLed) await site.#begin();
    return site;
  }

  /** Where the copy for this try of a part will be. */
  placeFor(card: string, attempt: number): { readonly folder: string; readonly branch: string } {
    return new Stage(this.folder, STAGE).placeFor(card, attempt);
  }
  /** The folder of the stage. */
  get folder(): string {
    return this.#desk.grant.run.contract.project.root;
  }

  /** The conversation of the task. */
  get session(): string {
    return this.#desk.grant.run.session_id;
  }

  /** The owner has a hook that lets no agent begin with an errand of this title. */
  refuses(title: string, reason: string): Promise<void> {
    const no = JSON.stringify({ action: "deny", reason });
    const yes = JSON.stringify({ action: "allow", reason: "ναι" });
    const wanted = JSON.stringify(title);
    return guardAtStart(
      this.shop,
      "no-agent",
      `({ title }) => title === ${wanted} ? ${no} : ${yes}`,
    );
  }

  /** Who works on the task now. */
  get leader(): Leader {
    if (this.#leader === null) throw new Error("nobody works on the task");
    return this.#leader;
  }
  get board(): Board {
    return this.leader.board;
  }
  get stage(): Stage {
    return this.leader.stage;
  }

  async #begin(): Promise<void> {
    const { system, owner } = this.shop.at;
    const note = (text: string) => this.notes.push(text);
    this.#leader = await Leader.begin(this.#desk, { system, owner }, note);
  }

  async leave(): Promise<void> {
    await this.#leader?.close();
    this.#leader = null;
  }

  /** The one who worked on the task is gone. Another one takes the run over, and has only what is in the record and on the disk. */
  async again(): Promise<void> {
    await this.leave();
    await this.takeOver();
    await this.#begin();
  }
  async takeOver(): Promise<void> {
    this.stop = new AbortController();
    const { run_id } = this.#desk.grant.run;
    this.#desk = { ...this.#desk, grant: await takeOver(this.shop.at.system, run_id) };
  }

  /** The program leads the whole task. Null: somebody goes on with it, and the record says how. */
  leads(given: Given | null): Promise<WorkResult> {
    const { system, owner } = this.shop.at;
    const note = (text: string) => this.notes.push(text);
    return leads(this.#desk, { system, owner }, given, note, this.stop.signal);
  }

  /** The events of the run that leads, as the kernel has them. */
  async events(): Promise<readonly RunEvent[]> {
    const { run_id } = this.#desk.grant.run;
    const all: RunEvent[] = [];
    for (let after_seq = 0; ; ) {
      const ask = { run_id, after_seq, limit: 200 };
      const page = await this.shop.at.system.call("run.events", ask);
      all.push(...page.events);
      after_seq = page.last_seq;
      if (page.events.length === 0 || after_seq >= page.head_seq) return all;
    }
  }
  /** The board as whoever reads the record sees it. */
  async recorded(): Promise<BoardState> {
    const nobody = async () => Promise.reject(new Error("this board is only read"));
    return new Board(nobody, await this.events()).state;
  }

  /**
   * The crew works in a program of its own and is killed, either right before the board writes this change, or when `until` says so. The
   * program has the lease of the worker that was here, so this one lets go of it before.
   */
  async killed(
    holdAt: CrewOrder["holdAt"],
    until?: () => boolean | Promise<boolean>,
    given?: Given,
  ): Promise<void> {
    await this.leave();
    const order: CrewOrder = {
      desk: this.#desk,
      holdAt,
      ...(given === undefined ? {} : { given }),
    };
    const { PATH = "", TMPDIR = "" } = process.env;
    const child = spawn(process.execPath, [PROGRAM], {
      env: { PATH, TMPDIR, ...this.shop.env },
      stdio: ["pipe", "pipe", "inherit"],
    });
    const gone = new Promise<string>((done) =>
      child.once("close", (code, signal) => done(`${code} ${signal}`)),
    );
    let said = "";
    child.stdout.setEncoding("utf8").on("data", (words: string) => {
      said += words;
    });
    child.stdin.end(JSON.stringify(order));
    const isThere = until ?? (() => said.includes(HOLDS));
    let ended: string | null = null;
    void gone.then((how) => {
      ended = how;
    });
    while (!(await isThere())) {
      if (ended !== null) throw new Error(`the crew has ended before it could be killed: ${ended}`);
      await new Promise((next) => setTimeout(next, 20));
    }
    child.kill("SIGKILL");
    expect(await gone).toBe("null SIGKILL");
  }

  async close(): Promise<void> {
    await this.leave();
    await this.shop.close();
  }

  async cards(...given: NewCard[]): Promise<void> {
    for (const one of inOrder(given)) await this.board.write({ change: "card", card: one });
  }

  /** The model says these things from now on, each one to its agent. */
  async says(plays: Plays): Promise<void> {
    const turns = Object.entries(plays).flatMap(([id, tries]) =>
      tries.flatMap((all, at) => all.map((turn) => tagged(id, at + 1, turn))),
    );
    const all = turns.length === 0 ? [answers("Κανείς δεν με ρώτησε.")] : turns;
    // It stays at its address, because a model at another one is another model.
    if (this.#model !== null) {
      this.#model = this.#model.goOn(cassetteOf(all));
      return;
    }
    const sleep = async (_ms: number, signal: AbortSignal | undefined) => {
      await this.hold();
      await noWait(0, signal);
    };
    const { server } = await replay("openai", all, {}, { sleep, handsOnTo: FAR });
    this.#model = server;
    const info = { id: "replay-model", context_window: 128_000, max_output_tokens: 4_096 };
    const provider = { id: "replay", dialect: "openai", base_url: `${server.url}/v1` };
    this.shop.models({ default: MODEL, providers: [{ ...provider, models: [info] }] });
  }

  /** A crew as the program makes it, over the model that is played. */
  async crew(plays: Plays, whole: readonly string[] = [], width = 4): Promise<Crew> {
    await this.says(plays);
    return this.leader.crew(whole, width, this.stop.signal);
  }

  /** What the model was asked, the oldest first. */
  get requests(): ReplayServer["player"]["requests"] {
    return this.#model?.player.requests ?? [];
  }

  state = (id: string) => cardOn(this.board.state, id);
  states = (): Record<string, string> =>
    Object.fromEntries(this.board.state.cards.map((one) => [one.card.id, one.state]));

  /** The runs of the agents as the kernel has them, the oldest first. */
  async runs(): Promise<readonly Run[]> {
    const { system } = this.shop.at;
    const { runs } = await system.call("run.list", { limit: 500 });
    const below = runs.filter(({ parent_run_id }) => parent_run_id === this.#desk.grant.run.run_id);
    return Promise.all(below.toReversed().map(({ run_id }) => system.call("run.get", { run_id })));
  }
  /** What each agent was asked to do. */
  goals = async (): Promise<readonly string[]> =>
    (await this.runs()).map(({ contract }) => contract.goal);
  /** The part of each agent. */
  parts = async (): Promise<readonly string[]> =>
    (await this.goals()).map((goal) => /Your part is (\S+):/.exec(goal)?.[1] ?? "?");
  /** The most agents that were at work at one moment, by the times in the record. */
  async most(): Promise<number> {
    const times = (await this.runs()).map(({ created_at, receipt }) => ({
      from: Date.parse(created_at),
      to: Date.parse(receipt?.finished_utc ?? new Date().toISOString()),
    }));
    return Math.max(
      0,
      ...times.map(({ from }) => times.filter((one) => one.from <= from && from < one.to).length),
    );
  }

  /** What is accepted, as a file of the branch. Null when it is not there. */
  accepted(name: string): string | null {
    return git(this.project, "ls-tree", "-z", STAGE, "--", name) === ""
      ? null
      : git(this.project, "show", `${STAGE}:${name}`);
  }
  /** Names of the folders and branches that are left. */
  left = () => ({
    folders: git(this.project, "worktree", "list", "--porcelain")
      .split("\n")
      .filter((line) => line.startsWith("worktree "))
      .map((line) => line.slice(line.lastIndexOf("/") + 1)),
    branches: git(this.project, "for-each-ref", "--format=%(refname:short)", "refs/heads")
      .trim()
      .split("\n"),
  });
  has = (name: string): boolean => existsSync(join(this.folder, name));
  look = (name: string): string => read(this.folder, name);
}

/** The run that leads: in a conversation of its own, in the copy where the parts come together. */
async function leadIn(
  { at: { system }, env }: Workshop,
  project: string,
  whole: string | null,
  more: Partial<TaskContract>,
): Promise<RunGrant> {
  const found = await projectAt(project, env);
  const at = { ...found, ref: { ...found.ref, root: whole ?? project } };
  const { project_id } = found.ref;
  const { session_id } = await system.call("ledger.session_create", {
    ...{ surface: "tui", mode: "worktree", model_profile: MODEL, project_id },
    repo_root: project,
    ...(whole === null ? {} : { worktree_path: whole, git_branch: STAGE }),
  });
  const contract = {
    ...contractOf({
      ...{ runId: newRunId(), sessionId: session_id, project: at, goal: "Όλη η δουλειά" },
      ...{
        mode: "worktree",
        privacy: { local_only: false, allowed_providers: ["replay"] },
        scope: ["."],
      },
      ...{ checks: checksFor("worktree", ["test -f α.txt"], null), caps: {}, hasServers: false },
    }),
    ...more,
  };
  return system.call("run.submit", { contract, command_id: contract.run_id });
}
