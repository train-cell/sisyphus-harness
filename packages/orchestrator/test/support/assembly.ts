/** What the program puts together for the agents of a task. A test uses it in its own process, or in one that it can kill. */
import type { KernelClient } from "@harness/protocol";
import { JoinLog, KernelRunStore, type NewEvent, type RunGrant } from "@harness/runtime";
import { KernelTools } from "@harness/tools";
import { readModels } from "../../../cli/src/models/settings.ts";
import { lookOf } from "../../../cli/src/show/look.ts";
import { HelperGuard } from "../../../cli/src/team/guard.ts";
import { KernelHands } from "../../../cli/src/team/hands.ts";
import { type LeadOptions, lead } from "../../../cli/src/team/lead.ts";
import { Rooms } from "../../../cli/src/team/room-for.ts";
import { RunApprover } from "../../../cli/src/work/approver.ts";
import type { WorkResult } from "../../../cli/src/work/assemble.ts";
import { CommandChecks } from "../../../cli/src/work/checks.ts";
import { hookFolders } from "../../../cli/src/work/hook-places.ts";
import { chooseModel, meet } from "../../../cli/src/work/provider.ts";
import { readOwn } from "../../../importers/src/own.ts";
import { readProject } from "../../../importers/src/project.ts";
import { Board } from "../../src/board/board.ts";
import { Crew } from "../../src/crew/crew.ts";
import { type RunCommand, stageJudge } from "../../src/lead/judge.ts";
import { Stage } from "../../src/stage/stage.ts";

export const MODEL = "replay/replay-model";

/** Everything that a worker of the leading run needs to know, as text, so another program can have it. */
export interface Desk {
  readonly appHome: string;
  readonly env: Readonly<Record<string, string>>;
  readonly grant: RunGrant;
  readonly branch: string;
}

/** What a program of its own is told. */
export interface CrewOrder {
  readonly desk: Desk;
  /** Null: it stands still nowhere. */
  readonly holdAt: Hold | null;
  /** The whole task as the program leads it. Without it only the crew works, on the parts that are on the board. */
  readonly given?: Given;
}
export type Given = NonNullable<LeadOptions["given"]>;
/**
 * Where it stands still: right before the board writes this change of this part, or right after it. A line about a join has a phase and no
 * part.
 */
export interface Hold {
  readonly change: string;
  readonly card?: string;
  readonly isWritten?: boolean;
  /** So many of these changes go by before. */
  readonly after?: number;
}
/** What it says when it stands still. */
export const HOLDS = "holds";

export interface Clients {
  readonly system: KernelClient;
  readonly owner: KernelClient;
}

/** Somebody who works on the leading run. */
export class Leader {
  readonly desk: Desk;
  readonly store: KernelRunStore;
  readonly stage: Stage;
  readonly board: Board;
  readonly #clients: Clients;
  readonly #note: (text: string) => void;
  readonly #joins: JoinLog;
  readonly #open: (() => unknown)[] = [];

  private constructor(
    desk: Desk,
    clients: Clients,
    store: KernelRunStore,
    board: Board,
    joins: JoinLog,
    note: (text: string) => void,
  ) {
    this.desk = desk;
    this.store = store;
    this.board = board;
    this.stage = new Stage(desk.grant.run.contract.project.root, desk.branch);
    this.#clients = clients;
    this.#joins = joins;
    this.#note = note;
    this.#open.push(() => store.close());
  }

  /** `at` hears of each change of the board and of each line about a join, right before it is written and right after it. */
  static async begin(
    desk: Desk,
    clients: Clients,
    note: (text: string) => void,
    at: (event: NewEvent, isWritten: boolean) => Promise<void> = async () => undefined,
  ): Promise<Leader> {
    const store = await KernelRunStore.connect({ appHome: desk.appHome, grant: desk.grant });
    const { run, events } = await store.open();
    if (run.state !== "running")
      await store.append({
        ...{ type: "status", payload: { phase: "started" }, nextState: "running" },
      });
    const append = async (event: NewEvent) => {
      await at(event, false);
      const written = await store.append(event);
      await at(event, true);
      return written;
    };
    const board = new Board(append, events);
    const keep = (content: string | Uint8Array) => store.keep(content);
    const joins = new JoinLog({ append, keep }, run.contract.project.root);
    return new Leader(desk, clients, store, board, joins, note);
  }

  /** What the agents get from the surface of the person. */
  async #around() {
    return aroundOf(this.desk.appHome, this.#clients.owner, this.#note);
  }

  async hands(): Promise<{ readonly hands: KernelHands; readonly command: RunCommand }> {
    const { appHome, env, grant } = this.desk;
    const { system } = this.#clients;
    const { run } = grant;
    const note = this.#note;
    const around = await this.#around();
    const { asking } = around;
    const kernel = await KernelTools.connect({ appHome, run });
    this.#open.push(() => kernel.close());
    const tell = (event: NewEvent) => this.store.append(event);
    const approver = new RunApprover({ ...asking, system, run, note, tell });
    const checks = new CommandChecks({
      ...{ contract: run.contract, kernel, approver, triage: null, goal: null },
      hasChanged: async () => true,
    });
    const guard = await HelperGuard.open({
      ...{
        appHome,
        run,
        approver,
        flags: [],
        folders: [...hookFolders(appHome)],
        onProblem: ({ text }) => note(text),
      },
      ...{ modelId: "replay-model", providerId: "replay" },
    });
    this.#open.push(() => guard.close());
    const hands = new KernelHands({
      ...{
        around,
        env,
        system,
        lead: run,
        worker: MODEL,
        planner: MODEL,
        until: null,
        guard,
        tell,
      },
      ...{ rooms: new Rooms(system), talk: null },
    });
    // watches: nothing. A command of a part goes to the real checks, as in `packages/cli/src/team/lead.ts`.
    const command: RunCommand = (target, signal) =>
      checks.run(
        {
          ...{ check_id: "part", kind: "command", description: "The part is done" },
          ...{ target, required: true },
        },
        signal,
      );
    return { hands, command };
  }

  async crew(whole: readonly string[], width: number, signal: AbortSignal): Promise<Crew> {
    const { hands, command } = await this.hands();
    const { board, stage } = this;
    return new Crew({
      ...{ board, stage, hands, width, signal, note: this.#note },
      goal: this.desk.grant.run.contract.goal,
      judge: stageJudge(stage, whole, command),
      journal: this.#joins,
      // Asked only about a part of a program that is not ours, and `packages/cli/test/external-*.test.ts` has those.
      look: async (now) => `nobody reads ${now.card.id} here`,
    });
  }

  /** Lets go of everything that is open. */
  async close(): Promise<void> {
    for (const close of this.#open.splice(0).reverse()) await close();
  }
}

async function aroundOf(appHome: string, owner: KernelClient, note: (text: string) => void) {
  const { stdin, stdout, stderr } = process;
  const interrupted = new AbortController().signal;
  const io = { stdin, stdout, stderr, env: {}, cwd: appHome, interrupted };
  const asking = {
    ...{ owner: async () => owner, sitting: null, patienceMs: 0, look: lookOf(io, true) },
  };
  return { appHome, own: await readOwn(appHome), hookFolders: hookFolders(appHome), asking, note };
}

/** The whole task, as `run` and `resume` of the program lead it. Null: somebody goes on, and the record says how. */
export async function leads(
  { appHome, env, grant }: Desk,
  { owner }: Clients,
  given: Given | null,
  note: (text: string) => void,
  signal: AbortSignal,
): Promise<WorkResult> {
  const model = await meet(chooseModel(await readModels(appHome), MODEL), signal);
  const setup = await readProject(grant.run.contract.project.root);
  const around = await aroundOf(appHome, owner, note);
  return lead({
    ...{ env, given, planner: MODEL },
    work: { ...around, grant, model, setup, signal },
  });
}
