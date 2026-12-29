/** Conversations in a real kernel, and a learner over them with the real memory program. */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import type { ContractTypes, KernelClient } from "@harness/protocol";
import {
  kernelBinary,
  killKernel,
  type RunningKernel,
  removeHomes,
  startKernel,
} from "../../../protocol/test/client/support/real-kernel.ts";
import { commandContract } from "../../src/interaction/command-run.ts";
import { rewindContract } from "../../src/interaction/rewind-run.ts";
import { KernelRunStore } from "../../src/kernel/kernel-store.ts";
import { LEARNING_FLAGS } from "../../src/learning/flags.ts";
import { type KeptLesson, LESSONS_FILE } from "../../src/learning/kept.ts";
import type { Learned } from "../../src/learning/learned.ts";
import { Learner, type LearnerDeps } from "../../src/learning/learner.ts";
import type { OriginOf } from "../../src/learning/origin.ts";
import { MemoryProgram } from "../../src/learning/skill-desk.ts";
import { type ReplayPlace, replayIn } from "../../src/learning/trial.ts";
import type { TaskContract } from "../../src/loop/ports.ts";
import { receiptOf } from "../../src/loop/receipt.ts";
import { runTask } from "../../src/loop/run-task.ts";
import { NO_USE } from "../../src/loop/spend.ts";
import { switchRow } from "../support/flag-row.ts";
import type { KernelHome } from "../support/kernel-run.ts";
import { allowAll, contractOf, passes, TestClock } from "../support/made-up.ts";
import { replay } from "../support/replay.ts";
import { answers, bash, CONTRACT, type Habit, rooms, Shop } from "./support.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
export const never = new AbortController().signal;

/** Reads the origin that the kernel keeps for a run. No method of the kernel shows it yet. */
export function originIn(home: string): OriginOf {
  return async (runId) => {
    const ledger = new DatabaseSync(join(home, "state", "ledger.sqlite"), { readOnly: true });
    try {
      const row = ledger.prepare("SELECT origin_id FROM run_origins WHERE run_id = ?").get(runId);
      return typeof row?.origin_id === "string" ? row.origin_id : null;
    } finally {
      ledger.close();
    }
  };
}

const ROUTE = "local-replay";
/** The only model of these conversations. It is on this computer and has no price. */
const routeOf = (run_id: string): ContractTypes["RouteDecision"] => ({
  ...{ run_id, step: 0, task_class: "bug_fix", language: "el", project_type: "typescript" },
  ...{ selected: ROUTE, reason: "το μόνο μοντέλο" },
  eligible: [
    {
      ...{ route_id: ROUTE, provider_id: MODEL.provider_id, model_id: MODEL.model_id },
      ...{ model_revision: "rev-1", local: true },
    },
  ],
});

let numbers = 0;

/** A person who talks with the harness: every message is a run of the same conversation. */
export class Talk {
  readonly runs: string[] = [];
  readonly project_id: string;
  readonly #at: KernelHome;
  readonly #surface: "tui" | "eval";
  #session: string | null = null;
  #goal: string | null = null;

  constructor(at: KernelHome, project_id: string, surface: "tui" | "eval" = "tui") {
    this.#at = at;
    this.project_id = project_id;
    this.#surface = surface;
  }

  async say(
    words: string,
    turns: unknown[],
    more: {
      readonly shop?: Shop;
      readonly origin_id?: string;
      /** What the command line writes down about the exact model before the work begins. */
      readonly setup?: { readonly [name: string]: string | null };
      /** What the harness lets a helper look at: the goal, and the run whose work it is. */
      readonly below?: string;
    } = {},
  ): Promise<string> {
    const { system, home } = this.#at;
    this.#session ??= (
      await system.call("ledger.session_create", {
        surface: this.#surface,
        mode: "accept_edits",
        model_profile: "replay",
        project_id: this.project_id,
      })
    ).session_id;
    const run_id = `talk-${++numbers}`;
    const { origin_id, below } = more;
    const isOwn = below === undefined;
    const goal: string = this.#goal === null || !isOwn ? words : `${this.#goal}\n\n${words}`;
    if (isOwn) this.#goal = goal;
    const { project } = contractOf();
    const contract: TaskContract = contractOf({
      ...CONTRACT,
      run_id,
      session_id: this.#session,
      goal,
      project: { ...project, project_id: this.project_id },
      ...(isOwn ? {} : { mode: "plan", editable_scope: [], tool_classes: ["read"] }),
    });
    const grant = await system.call("run.submit", {
      contract,
      ...(below === undefined ? {} : { parent_run_id: below }),
      ...(origin_id === undefined ? {} : { origin_id }),
    });
    // As the command line does it: who does the work is in the record before anything is asked.
    await system.call("route.record", routeOf(run_id));
    const store = await KernelRunStore.connect({ appHome: home, grant });
    try {
      if (more.setup !== undefined) {
        await store.append({ type: "status", payload: { ...more.setup, phase: "setup" } });
      }
      const { adapter } = await replay("openai", turns);
      await runTask(contract, {
        provider: adapter,
        modelId: "replay-model",
        systemPrompt: "Είσαι βοηθός.",
        host: more.shop ?? new Shop(),
        gate: allowAll,
        checks: passes,
        clock: new TestClock(),
        random: () => 0.5,
        projectExists: async () => true,
        store,
      });
    } finally {
      await store.close();
    }
    this.runs.push(run_id);
    return run_id;
  }

  /** The person brings the files of a run back, as the command `rewind` does it: a run in the same conversation, and no words. */
  rewinds(of: string): Promise<string> {
    return this.#byProgram((about) => rewindContract({ ...about, goal: `Rewind of run ${of}` }));
  }

  /** The person runs a command by themselves, as `!` does it: a run in the same conversation, and no words either. */
  commands(line: string): Promise<string> {
    const more = { goal: `! ${line}`, isKept: false, editable_scope: ["."] };
    return this.#byProgram((about) => commandContract({ ...about, ...more, mode: "ask" }));
  }

  async #byProgram(
    contractWith: (
      about: Pick<TaskContract, "run_id" | "session_id" | "project" | "privacy">,
    ) => TaskContract,
  ): Promise<string> {
    if (this.#session === null) throw new Error("there is no conversation yet");
    const run_id = `talk-${++numbers}`;
    const contract = contractWith({
      run_id,
      session_id: this.#session,
      privacy: contractOf().privacy,
      project: { ...contractOf().project, project_id: this.project_id },
    });
    const grant = await this.#at.system.call("run.submit", { contract });
    const store = await KernelRunStore.connect({ appHome: this.#at.home, grant });
    try {
      await store.append({ type: "status", payload: { phase: "started" }, nextState: "running" });
      await store.append({ type: "status", payload: { phase: "verify" }, nextState: "verifying" });
      await store.finish(
        receiptOf(contract, {
          ...{ stop: null, answer: [], usage: NO_USE, nowMs: Date.now() },
          results: [{ check_id: "person", outcome: "passed", detail: "yes" }],
          ...(await store.account()),
          canRewind: await store.canRewind(),
          startedUtc: grant.run.created_at,
        }),
      );
    } finally {
      await store.close();
    }
    this.runs.push(run_id);
    return run_id;
  }
}

export const MODEL = { model_id: "replay-model", provider_id: "local-replay" };
/** Both flags of this part, on for every model. */
export const ON = Object.values(LEARNING_FLAGS).map(({ flag_id }) => switchRow(flag_id, true));

/** `asOwner`: a person has started it, for what only a person decides. */
export const memoryProgram = (home: string, { asOwner = false } = {}) =>
  new MemoryProgram({
    command: join(ROOT, ".venv/bin/python"),
    args: ["-m", "harness_memory", "--app-home", home, ...(asOwner ? ["--as-owner"] : [])],
    cwd: join(ROOT, "python"),
  });

export function learnerFor(
  at: KernelHome,
  project_id: string,
  habit: Habit,
  more: Partial<LearnerDeps> = {},
): { learner: Learner; deps: LearnerDeps; prompts: readonly string[]; left: () => number } {
  const place = rooms(habit);
  // A room is a copy of the project that the lesson is about, so its contract has that project's ID.
  const ofProject: ReplayPlace = {
    root: place.root,
    open: async (signal) => {
      const room = await place.open(signal);
      const { project } = room.contract;
      return { ...room, contract: { ...room.contract, project: { ...project, project_id } } };
    },
  };
  const deps: LearnerDeps = {
    system: at.system,
    appHome: at.home,
    project: { project_id, root: contractOf().project.root },
    model: MODEL,
    originOf: originIn(at.home),
    redact: (text) => text.replaceAll(/sk-live-A+/g, "[secret]"),
    replay: replayIn(ofProject),
    skills: null,
    digestNow: async () => undefined,
    flags: ON,
    ...more,
  };
  return { learner: new Learner(deps), deps, prompts: place.prompts, left: place.left };
}

/** What the store has of an artifact: its versions, oldest first, with their files. */
export async function versionsOf(at: KernelHome, artifactId: string) {
  const folder = join(at.home, "store", "artifacts", artifactId);
  if (!existsSync(folder)) return [];
  const found = [];
  for (const name of await readdir(join(folder, "manifests"))) {
    const sha256 = name.replace(".json", "");
    const manifest = await at.system.call("store.get_manifest", {
      artifact_id: artifactId,
      sha256,
    });
    const texts: Record<string, string> = {};
    for (const { path } of manifest.files) {
      texts[path] = await readFile(join(folder, "versions", sha256, path), "utf8");
    }
    found.push({ manifest, texts });
  }
  return found.sort((a, b) => a.manifest.version.localeCompare(b.manifest.version));
}

export const artifactsOf = async (system: KernelClient) =>
  (await system.call("store.list_artifacts", { limit: 200 })).items;

export const candidatesIn = async (home: string): Promise<string[]> => {
  const folder = join(home, "candidates");
  return existsSync(folder) ? readdir(folder) : [];
};

/** The codes that the record has, newest first or not, for these notes only. */
export async function notedIn(system: KernelClient, code: Learned["code"]): Promise<number> {
  const records = await system.call("ledger.query_telemetry", {
    since_utc: "2000-01-01T00:00:00.000Z",
    limit: 500,
  });
  return records.filter((record) => record.failure_class === code).length;
}

/** Makes a version live as the gate will do it, while no kernel runs. */
export async function promoted(
  at: KernelHome,
  artifactId: string,
  sha256: string,
): Promise<RunningKernel> {
  await killKernel(at.kernel);
  const probe = join(dirname(kernelBinary()), "store-probe");
  const done = spawnSync(probe, [join(at.home, "store"), "promote", artifactId, sha256], {
    encoding: "utf8",
    timeout: 60_000,
  });
  if (done.status !== 0) throw new Error(`the version was not promoted: ${done.stderr}`);
  return startKernel(at.home);
}

/** The owner's two switches: the harness may make new parts, and it may change parts that are in use. */
export const switches = (
  at: KernelHome,
  growth_enabled: boolean,
  evolution_enabled = growth_enabled,
) => at.owner.call("guards.set_killswitch", { growth_enabled, evolution_enabled });

export async function endOf(at: KernelHome): Promise<void> {
  at.system.close();
  at.owner.close();
  await killKernel(at.kernel);
  await removeHomes();
}

export const INSTALL = "Εγκατάστησε τις εξαρτήσεις.";
export const PNPM = "Χρησιμοποίησε `pnpm`, όχι `npm`.";
/** The turns of a model that runs one command and says that it is done. */
export const runs = (command: string) => () => [bash(command), answers("Έγινε.")];
export const habit = (rule: string, right: string, wrong = "npm install"): Habit => ({
  knows: [rule],
  taught: runs(right),
  otherwise: runs(wrong),
});
export const pnpm = habit(PNPM, "pnpm install");

/** A person who gets npm and corrects it. */
export async function correctedIn(
  at: KernelHome,
  project: string,
  words = "Όχι, βάλε pnpm αντί για npm.",
): Promise<Talk> {
  const talk = new Talk(at, project);
  await talk.say(INSTALL, runs("npm install")());
  await talk.say(words, runs("pnpm install")());
  return talk;
}

/** Every artifact whose newest text has a lesson of this project. */
export async function rulesIn(at: KernelHome, project: string) {
  const found = [];
  for (const { artifact_id, current_sha256 } of await artifactsOf(at.system)) {
    const versions = await versionsOf(at, artifact_id);
    const newest = versions.at(-1);
    const { lessons } = JSON.parse(newest?.texts[LESSONS_FILE] ?? '{"lessons":[]}') as {
      lessons: KeptLesson[];
    };
    const mine = lessons.filter((lesson) => lesson.project_id === project);
    if (mine.length === 0) continue;
    const lines = mine.map((lesson) => lesson.line);
    found.push({ artifact_id, isLive: current_sha256 !== null, versions: versions.length, lines });
  }
  return found;
}

/** A task that works only after two failures. */
export const HARD = [
  bash("make all"),
  bash("make all"),
  bash("make gen"),
  bash("make all"),
  answers("Έτοιμο."),
];
/** `make all` fails until `make gen` has run. */
export function hardShop(): Shop {
  const shop = new Shop();
  let isMade = false;
  shop.acts.set("bash", (call) => {
    const command = String(call.values.command);
    if (command === "make gen") isMade = true;
    const ok = command !== "make all" || isMade;
    return ok ? { ok, text: "ok" } : { ok, code: "ERR_COMMAND", text: "no rule for gen.h" };
  });
  return shop;
}
export const HARD_HABIT: Habit = {
  knows: ["`make gen`"],
  taught: () => [bash("make gen"), bash("make all"), answers("Έτοιμο.")],
  otherwise: () => [bash("make all"), bash("make gen"), bash("make all"), answers("Έτοιμο.")],
  broken: [],
};
