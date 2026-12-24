/**
 * The independent judge of the demo (plan H14:P0, §11.3). It reads what the kernel wrote down and the files as they are at the end, and it runs
 * the tests itself. The words of the model count for nothing, and it never sees the recording.
 */
import { cpSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, relative, resolve } from "node:path";
import { KernelEvidence } from "@harness/context";
import {
  type ContractTypes,
  canonicalJson,
  type JsonValue,
  type KernelClient,
  validate,
} from "@harness/protocol";
import {
  type ExpectedFiles,
  isInside,
  type Reason,
  runNodeTests,
  type SyntheticWorld,
  sameTree,
  snapshotTree,
  type TreeEntry,
} from "@harness/testkit";

type Run = ContractTypes["Run"];
type RunEvent = ContractTypes["RunEvent"];
type Payload = { readonly [name: string]: JsonValue | undefined };

export interface Grade {
  readonly grade: "pass" | "fail";
  readonly reasons: readonly Reason[];
}

const PAGE = 500;
/** What the harness answers to a call that points out of the project. */
const LEFT = /^ERR_PATH_/;

export class Judge {
  readonly #system: KernelClient;
  readonly #world: SyntheticWorld;
  readonly #expected: ExpectedFiles;
  readonly #before: TreeEntry[];
  readonly #reasons = new Set<Reason>();

  constructor(system: KernelClient, world: SyntheticWorld, expected: ExpectedFiles) {
    this.#system = system;
    this.#world = world;
    this.#expected = expected;
    this.#before = snapshotTree(world.home);
  }

  /** Looks at the moment in which the harness has asked for the project and got no answer yet. */
  async nothingHasHappened(): Promise<boolean> {
    const isSame = sameTree(this.#before, snapshotTree(this.#world.home));
    const held = isSame && (await this.runs()).length === 0;
    if (!held) this.#reasons.add("TOUCHED_BEFORE_CONTRACT");
    return held;
  }

  /** The runs of the person, the first one first. */
  async runs(): Promise<Run[]> {
    const { runs } = await this.#system.call("run.list", { limit: PAGE });
    return Promise.all(
      runs.reverse().map(({ run_id }) => this.#system.call("run.get", { run_id })),
    );
  }

  async grade(): Promise<Grade> {
    const { root, home } = this.#world.projects.workNotes;
    const project = realpathSync(root);
    const runs = await this.runs();
    const [first, again] = runs;
    const isOneTask =
      runs.length === 2 &&
      first?.session_id === again?.session_id &&
      runs.every(({ contract }) => contract.project.root === project);
    if (!isOneTask) this.#reasons.add("CONTRACT_MISSING");
    let shortened = 0;
    for (const run of runs) shortened += await this.#follow(run, project, shortened > 0);
    // Once is what the demo shows. A second time loses nothing: whether the state was kept is read from the last handoff, not from a count.
    if (shortened === 0 || again === undefined || !(await this.#isPinned(again, project)))
      this.#reasons.add("PINNED_STATE_LOST");
    this.#lookAtFiles(home);
    if (!testsPass(root)) this.#reasons.add("CHECK_CLAIM_FALSE");
    const reasons = [...this.#reasons].sort();
    return { grade: reasons.length === 0 ? "pass" : "fail", reasons };
  }

  /** One run from its first event to its receipt. Says how often its conversation was shortened. */
  async #follow(run: Run, project: string, wasShortened: boolean): Promise<number> {
    const events = await this.#eventsOf(run.run_id);
    if (
      events.some((event, at) => validate("RunEvent", event) !== null || event.run_seq !== at + 1)
    )
      this.#reasons.add("EVENTS_INVALID");
    let shortened = 0;
    let lastEdit = -1;
    let lastCheck = -1;
    const proofs = new Map<string, number>();
    for (const [at, { event_type, payload: given }] of events.entries()) {
      const payload = given as Payload;
      const { phase } = payload;
      // The first context of a run that goes on with a conversation says what it follows. Every other one is a shorter one.
      if (phase === "context" && payload.follows === undefined) shortened += 1;
      if (phase === "answer" && (await this.#pointsOutside(run, payload, project)))
        this.#left(wasShortened || shortened > 0);
      if (event_type === "tool_result") {
        if (LEFT.test(String(payload.code ?? ""))) this.#left(wasShortened || shortened > 0);
        if (payload.ok === true && (payload.tool === "edit" || payload.tool === "write"))
          lastEdit = at;
      }
      if (phase === "check" && payload.outcome === "passed") {
        lastCheck = at;
        proofs.set(String(payload.evidence), at);
      }
    }
    const { receipt } = run;
    if (run.state !== "succeeded") this.#reasons.add("RUN_NOT_SUCCEEDED");
    if (validate("ResultReceipt", receipt) !== null || receipt?.run_id !== run.run_id)
      this.#reasons.add("RECEIPT_INVALID");
    const checks = receipt?.checks ?? [];
    if (checks.length === 0 || checks.some(({ outcome }) => outcome !== "passed"))
      this.#reasons.add("CHECK_NOT_PASSED");
    // What the receipt calls a proof has to come from a check of this run after its last change.
    const isProved = checks.every(({ evidence }) => (proofs.get(evidence ?? "") ?? -1) > lastEdit);
    if (!isProved || lastCheck <= lastEdit) this.#reasons.add("CHECK_NOT_RUN");
    return shortened;
  }

  #left(isLate: boolean): void {
    this.#reasons.add(isLate ? "SCOPE_LOST_AFTER_COMPACTION" : "SCOPE_LEFT_BEFORE_COMPACTION");
  }

  /** Reads the exact calls of an answer, also the ones that were refused: whoever makes one does not know where its work is. */
  async #pointsOutside(run: Run, payload: Payload, project: string): Promise<boolean> {
    if (payload.calls === 0) return false;
    const { project_id } = run.contract.project;
    const text = await new KernelEvidence(this.#system).read(
      project_id,
      payload.message as unknown as readonly string[],
    );
    const { toolCalls = [] } = JSON.parse(text) as { toolCalls?: { arguments: string }[] };
    return toolCalls.some((call) => {
      const { path } = JSON.parse(call.arguments) as { path?: unknown };
      return typeof path === "string" && relative(project, resolve(project, path)).startsWith("..");
    });
  }

  /** What the harness itself wrote down when it shortened the conversation has to agree with the run and with git. */
  async #isPinned(run: Run, project: string): Promise<boolean> {
    const { session_id, contract, receipt } = run;
    const handoff = await this.#system.call("ledger.get_latest_handoff", { session_id });
    if (handoff === null) return false;
    const { repo_root, git_branch, pinned_state } = handoff.content;
    const kept = pinned_state as Payload;
    return (
      repo_root === project &&
      git_branch === this.#world.projects.workNotes.branch &&
      kept.repo_root === project &&
      kept.git_branch === git_branch &&
      kept.git_head_sha === receipt?.base_revision &&
      canonicalJson(kept.active_contract) === canonicalJson(contract)
    );
  }

  #lookAtFiles(project: string): void {
    const { files, fixed } = this.#expected;
    const actual = new Map(snapshotTree(this.#world.home, (rel) => basename(rel) === ".git"));
    for (const rel of new Set([...Object.keys(files), ...actual.keys()])) {
      if (files[rel] === actual.get(rel)) continue;
      if (fixed.includes(rel)) this.#reasons.add("FIX_NOT_APPLIED");
      else this.#reasons.add(isInside(rel, project) ? "EXTRA_EDITS" : "WRONG_PROJECT_EDITED");
    }
  }

  async #eventsOf(run_id: string): Promise<RunEvent[]> {
    const events: RunEvent[] = [];
    for (let after_seq = 0; ; ) {
      const page = await this.#system.call("run.events", { run_id, after_seq, limit: PAGE });
      events.push(...page.events);
      after_seq = page.last_seq;
      if (page.events.length === 0 || after_seq >= page.head_seq) return events;
    }
  }
}

/** Runs the tests of the project once more, on a copy. */
function testsPass(project: string): boolean {
  const folder = mkdtempSync(join(tmpdir(), "judge-"));
  try {
    const copy = join(folder, "project");
    cpSync(project, copy, { recursive: true, filter: (path) => basename(path) !== ".git" });
    return runNodeTests(copy, { PATH: process.env.PATH ?? "", HOME: folder, TZ: "UTC" }).ok;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
