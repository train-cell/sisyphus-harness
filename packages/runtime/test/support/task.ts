/**
 * A task as the program does it: the loop, the real kernel with its record and its sandbox, the tools and the checks that ask it, and a
 * folder with files. Only the model is scripted, behind a real server (`replay.ts`). All tasks of a test file have one kernel.
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ContractTypes, MethodResults } from "@harness/protocol";
import { killKernel, removeHomes } from "../../../protocol/test/client/support/real-kernel.ts";
import { shortDigest } from "../../../tools/src/files/edit-format.ts";
import { sha256Of } from "../../../tools/src/files/text-file.ts";
import { KernelTools } from "../../../tools/src/kernel/access.ts";
import { ToolRegistry } from "../../../tools/src/registry.ts";
import { RunTools } from "../../../tools/src/run/run-tools.ts";
import { ALL_OFF } from "../../../tools/src/settings.ts";
import type { Tool } from "../../../tools/src/tool.ts";
import { checksOf } from "../../../tools/test/support/checks.ts";
import { fill } from "../../../tools/test/support/parts.ts";
import { OwnerRules } from "../../../tools/test/support/rules.ts";
import { WatchedKernel } from "../../../tools/test/support/watched-kernel.ts";
import { SessionMessages } from "../../src/interaction/messages.ts";
import { KernelRunStore, type RunGrant } from "../../src/kernel/kernel-store.ts";
import type { CheckRunner, PlannedCall, TaskContract, ToolHost } from "../../src/loop/ports.ts";
import { type RunDeps, type RunResult, runTask } from "../../src/loop/run-task.ts";
import type { ProviderAdapter } from "../../src/providers/types.ts";
import { TestClock } from "./contract.ts";
import { eventsOf, type KernelHome, kernelHome, saidIn, submit, takeOver } from "./kernel-run.ts";

export type RunEvent = ContractTypes["RunEvent"];
type Effect = MethodResults["run.review"]["effects"][number];

const NOTE = "παλιό κείμενο";
/** What `write` has to be told about the file that is there from the beginning. */
export const OLD_NOTE = { path: "note.md", digest: shortDigest(sha256Of(NOTE)) } as const;

let kernel: Promise<KernelHome> | null = null;
const open: (() => Promise<void> | void)[] = [];
let places = 0;

/** The kernel of this test file. */
export function sharedKernel(): Promise<KernelHome> {
  kernel ??= kernelHome();
  return kernel;
}

/** For `afterEach`: the workers let go, because the kernel takes only so many clients. */
export async function closePlaces(): Promise<void> {
  for (const close of open.splice(0).reverse()) await close();
}

/** For `afterAll`. */
export async function closeTasks(): Promise<void> {
  await closePlaces();
  const running = await kernel;
  kernel = null;
  if (running === null) return;
  running.system.close();
  running.owner.close();
  await killKernel(running.kernel);
  await removeHomes();
}

/** Something that happens right before the tool begins its work, or right after it. */
type Moment = (call: PlannedCall, signal: AbortSignal) => Promise<void> | void;

export interface PlaceOptions {
  /** A function gets the time at which the run is submitted. */
  readonly contract?: Partial<TaskContract> | ((now: number) => Partial<TaskContract>);
  readonly files?: Readonly<Record<string, string>>;
  /** Tools beside the ones of the harness, as a server of a stranger brings them. */
  readonly more?: readonly Tool[];
}

/** What a worker and a surface have of a kernel. */
export type Door = Pick<KernelHome, "home" | "system" | "owner">;

/** A folder and one run of the real kernel in it, with the worker that holds it. */
export class Place {
  readonly root: string;
  readonly contract: TaskContract;
  readonly grant: RunGrant;
  readonly store: KernelRunStore;
  readonly tools: RunTools;
  readonly checks: CheckRunner;
  readonly rules: OwnerRules;
  /** The kernel, with somebody who reads along what the tools ask. */
  readonly asked: WatchedKernel;
  readonly clock: TestClock;
  readonly messages: SessionMessages;
  /** By the name of a tool. The tool itself does its real work. */
  readonly before = new Map<string, Moment>();
  readonly after = new Map<string, Moment>();
  readonly #home: Door;

  private constructor(home: Door, grant: RunGrant, parts: Parts) {
    this.#home = home;
    this.grant = grant;
    this.contract = grant.run.contract;
    this.root = this.contract.project.root;
    this.store = parts.store;
    this.asked = parts.asked;
    this.rules = new OwnerRules(home.home);
    this.clock = new TestClock(Date.parse(grant.run.created_at));
    this.messages = new SessionMessages(home.system, this.contract.session_id);
    this.checks = checksOf(this.contract, parts.asked);
    this.tools = new RunTools({
      ...{ contract: this.contract, kernel: parts.asked, record: parts.store },
      ...{ registry: new ToolRegistry(parts.more), settings: ALL_OFF },
    });
  }

  static async make(options: PlaceOptions = {}): Promise<Place> {
    const { home, grant } = await Place.submit(options);
    return Place.hold(home, grant, options.more);
  }

  /** A run that no worker holds yet, with its folder. */
  static async submit({ contract = {}, files }: PlaceOptions = {}) {
    const home = await sharedKernel();
    places += 1;
    const folder = join(home.home, "..", "έργα", String(places));
    mkdirSync(folder, { recursive: true });
    fill(folder, files ?? { "note.md": NOTE });
    const root = realpathSync(folder);
    const { grant } = await submit(home.system, `run-${places}`, {
      project: { project_id: `demo-${places}`, root, display_name: "Δοκιμή" },
      ...(typeof contract === "function" ? contract(Date.now()) : contract),
    });
    return { home, grant };
  }

  /** Works on a run. A worker in a program of its own begins here. */
  static async hold(home: Door, grant: RunGrant, more?: readonly Tool[]): Promise<Place> {
    const store = await KernelRunStore.connect({ appHome: home.home, grant });
    const access = await KernelTools.connect({ appHome: home.home, run: grant.run });
    const place = new Place(home, grant, { store, asked: new WatchedKernel(access), more });
    open.push(async () => {
      await place.close();
      place.rules.clear();
      place.limits(null);
    });
    return place;
  }

  /** The tools, with the moments of the test around their work. */
  get host(): ToolHost {
    const { tools, before, after } = this;
    // watches: the real tools, and does what the test wants right before and after their work.
    return {
      tools: tools.tools,
      plan: (call, signal) => tools.plan(call, signal),
      probe: (effect, signal) => tools.probe(effect, signal),
      run: async (call, signal) => {
        await before.get(call.tool.name)?.(call, signal);
        const outcome = await tools.run(call, signal);
        await after.get(call.tool.name)?.(call, signal);
        return outcome;
      },
    };
  }

  get runId(): string {
    return this.contract.run_id;
  }

  /** A file of the project, or null when it is not there. */
  text(name: string): string | null {
    const path = join(this.root, name);
    return existsSync(path) ? readFileSync(path, "utf8") : null;
  }

  /** The whole record of the run, from the kernel. */
  events(): Promise<RunEvent[]> {
    return eventsOf(this.#home.system, this.runId);
  }

  async effects(): Promise<Effect[]> {
    return (await this.#home.system.call("run.review", { run_id: this.runId })).effects;
  }

  /** What was said in the session of this run by one role, in the order of the session. */
  async said(role: string): Promise<string[]> {
    const { session_id, project } = this.contract;
    return saidIn(this.#home.system, { session_id, project_id: project.project_id }, role);
  }

  /** What the record of the kernel has as the receipt. */
  async receipt() {
    return (await this.#home.system.call("run.receipt", { run_id: this.runId })).receipt;
  }

  /** What the owner allows at most, for every run of this kernel. The kernel reads it for every question. */
  limits(given: unknown): void {
    const file = join(this.#home.home, "config", "limits.json");
    if (given === null) rmSync(file, { force: true });
    else writeFileSync(file, JSON.stringify(given), { mode: 0o600 });
  }

  /** What a provider, and all of them together, have used by now, as the kernel counts it. */
  async budgetAt(provider_id: string) {
    const nothing = { tokens_high: 0, cost_usd_high: 0 };
    return this.#home.system.call("guards.owner_budget", { provider_id, ...nothing });
  }

  /** What a provider has used on this day. */
  async usedAt(provider_id: string) {
    return (await this.budgetAt(provider_id)).provider_day;
  }

  /** Somebody else ends the run: its owner, or the system. */
  async cancel(as: "owner" | "system" = "owner"): Promise<void> {
    const command_id = `cancel-${this.runId}`;
    await this.#home[as].call("run.cancel", { command_id, run_id: this.runId, reason: "τέλος" });
  }

  /** This worker is gone, and the kernel gives its run to another one. That takes the five seconds that the kernel waits for a sign of life. */
  async takeOver(): Promise<Place> {
    await this.close();
    const grant = await takeOver(this.#home.system, this.runId);
    return Place.hold(this.#home, grant);
  }

  /** Runs the task with the real tools and checks, unless the test says otherwise. */
  async run(provider: ProviderAdapter, deps: TaskDeps = {}): Promise<Ran> {
    const result = await runTask(this.contract, {
      modelId: "replay-model",
      systemPrompt: "Είσαι βοηθός. Answer in the language of the user.",
      random: () => 0.5,
      ...{ gate: this.tools, checks: this.checks, host: this.host },
      ...{ store: this.store, clock: this.clock },
      ...deps,
      provider,
    });
    const [events, effects] = await Promise.all([this.events(), this.effects()]);
    return { ...result, at: this, events, effects };
  }

  async close(): Promise<void> {
    this.tools.close();
    this.asked.close();
    await this.store.close();
  }
}

interface Parts {
  readonly store: KernelRunStore;
  readonly asked: WatchedKernel;
  readonly more: readonly Tool[] | undefined;
}

export type TaskDeps = Partial<Omit<RunDeps, "provider">>;

export interface Ran extends RunResult {
  readonly at: Place;
  /** The whole record, as the kernel has it after the run. */
  readonly events: readonly RunEvent[];
  readonly effects: readonly Effect[];
}

export interface TaskOptions extends TaskDeps, PlaceOptions {}

/** Runs a task in a place of its own. */
export async function run(provider: ProviderAdapter, options: TaskOptions = {}): Promise<Ran> {
  const { contract, files, more, ...deps } = options;
  const at = await Place.make({
    ...(contract === undefined ? {} : { contract }),
    ...(files === undefined ? {} : { files }),
    ...(more === undefined ? {} : { more }),
  });
  return at.run(provider, deps);
}

/** Waits for what a real program does. */
export async function until(isSo: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 60_000;
  while (!isSo()) {
    if (Date.now() > end) throw new Error(`never came: ${what}`);
    await new Promise((done) => setTimeout(done, 10));
  }
}

/** Waits until a tool is told to stop, also when that was before it asked. */
export async function told(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  await new Promise((done) => signal.addEventListener("abort", done, { once: true }));
}

/** The payloads of the events of one type or phase. */
export function payloads(events: readonly RunEvent[], kind: string): Record<string, unknown>[] {
  return events
    .map((event) => ({ type: event.event_type, payload: event.payload as Record<string, unknown> }))
    .filter(({ type, payload }) => type === kind || payload.phase === kind)
    .map(({ payload }) => payload);
}

/** The events of a run as short lines, without the frames of text. */
export function lines(events: readonly RunEvent[]): string[] {
  return events
    .filter((event) => event.event_type !== "token_delta")
    .map((event) => {
      const { phase, tool, ok, state, code, terminal_state } = event.payload as Record<
        string,
        unknown
      >;
      const parts = [event.event_type, phase, tool, ok, code, state ?? terminal_state];
      return parts.filter((part) => part !== undefined).join(" ");
    });
}
