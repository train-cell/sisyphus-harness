/** A whole task that a program leads, with the record in memory, real git, and runs that a test plays by the title of their errand. */
import type { TaskContract } from "@harness/runtime";
import {
  type Leading,
  leadTask,
  MemoryRunStore,
  NO_USE,
  type ResultReceipt,
} from "@harness/runtime";
import { Board } from "../../src/board/board.ts";
import type { Ended, Errand, Hands, Listening } from "../../src/crew/hands.ts";
import type { RunCommand } from "../../src/lead/judge.ts";
import type { Site } from "./site.ts";

/** What a run does. `at` counts the runs with this title from 1. */
export type Act = (errand: Errand, at: number, signal: AbortSignal) => Ended | Promise<Ended>;

export class Team {
  readonly site: Site;
  readonly contract: TaskContract;
  store: MemoryRunStore;
  board: Board | null = null;
  readonly errands: Errand[] = [];
  readonly notes: string[] = [];
  /** Commands that were run as checks, in order. */
  readonly commands: string[] = [];
  readonly stop = new AbortController();
  readonly #known = new Map<string, Ended | null>();

  constructor(site: Site, more: Partial<TaskContract> = {}) {
    this.site = site;
    this.contract = {
      ...{ run_id: "lead", session_id: "talk", base_revision: site.base, contract_revision: 1 },
      project: { project_id: "p", root: site.stage.folder, display_name: "Έργο" },
      goal: "Όλη η δουλειά",
      acceptance_checks: [
        {
          ...{ check_id: "tests", kind: "command", description: "Τα τεστ περνούν" },
          ...{ target: "α.txt", required: true },
        },
      ],
      ...{ mode: "worktree", editable_scope: ["."], tool_classes: ["read", "edit"] },
      ...{ privacy: { local_only: true, allowed_providers: [] }, caps: {} },
      ...more,
    };
    this.store = new MemoryRunStore(this.contract);
  }

  /** A check is the name of a file. It passes when the file is in the stage and does not say "χαλασμένο". */
  readonly command: RunCommand = async (command) => {
    this.commands.push(command);
    const isThere = this.site.has(command);
    const isGood = isThere && !this.site.look(command).includes("χαλασμένο");
    const detail = isGood ? "exit 0" : isThere ? `χαλασμένο: ${command}` : `λείπει: ${command}`;
    return { check_id: "x", outcome: isGood ? "passed" : "failed", detail };
  };

  hands(acts: Readonly<Record<string, Act>>): Hands {
    const counts = new Map<string, number>();
    const work = async (errand: Errand, listening: Listening, signal: AbortSignal) => {
      const [name = ""] = errand.title.split(":");
      const at = (counts.get(name) ?? 0) + 1;
      counts.set(name, at);
      this.errands.push(errand);
      this.#known.set(errand.run_id, null);
      const session_id = errand.session_id ?? `s-${errand.run_id}`;
      await listening.began({ lease_epoch: 0, session_id });
      const act = acts[name];
      if (act === undefined) throw new Error(`nobody plays "${name}"`);
      const ended = { ...(await act(errand, at, signal)), session_id };
      this.#known.set(errand.run_id, ended);
      return ended;
    };
    return {
      newRunId: () => `run-${this.errands.length + 1}-${Math.random().toString(36).slice(2, 8)}`,
      work,
      goOn: async (errand, listening, signal) => {
        const known = this.#known.get(errand.run_id);
        return known === undefined ? null : (known ?? work(errand, listening, signal));
      },
    };
  }

  async run(
    lead: (at: Leading, board: Board) => Promise<{ text: string; isSaid: boolean }>,
  ): Promise<{
    receipt: ResultReceipt;
    answer: string;
  }> {
    const checks = {
      run: async (check: { check_id: string; target: string }, signal: AbortSignal) => ({
        ...(await this.command(check.target, signal)),
        check_id: check.check_id,
      }),
    };
    const { store, stop } = this;
    const deps = { store, checks, usage: async () => NO_USE, signal: stop.signal };
    return leadTask(this.contract, deps, (at) => {
      this.board = new Board(at.append, at.events);
      return lead(at, this.board);
    });
  }

  /** Another program takes the task over. */
  takeOver(): void {
    this.store = this.store.takeOver();
  }

  titles = (): readonly string[] => this.errands.map(({ title }) => title.split(":")[0] ?? "");
}
