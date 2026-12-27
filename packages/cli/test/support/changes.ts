/**
 * Changes of the harness itself, in the real kernel of a workshop: proposed, accepted, watched and in use. One thing comes from the test and
 * not from its real maker: the word of the gate, because a whole trial has some thousand attempts. The function of the kernel writes it down
 * (`word-probe`). How the gate comes to it stands in `python/tests/harness_eval/gate`.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  type ContractTypes,
  canonicalJson,
  canonicalSha256,
  KernelClient,
  type MethodParams,
  Token,
} from "@harness/protocol";
import { probeWord } from "../../../protocol/test/client/support/real-kernel.ts";
import { contractOf } from "../../../runtime/test/support/contract.ts";
import { policyId, ruleId } from "../../src/parts/rules.ts";
import { switchesId } from "../../src/parts/switches.ts";
import type { Workshop } from "./workshop.ts";

const RULES = readFileSync(new URL("../../../../policy/promotion.json", import.meta.url));
export const MODEL = "replay-model";
export const SETTING = policyId(MODEL);
export const RULE = ruleId(MODEL);
export const SWITCHES = switchesId(MODEL);
/** The run of the calendar that the changes are from. It stays open. */
export const NIGHT = "run-night";
const PILOT = "pilot";

export type Texts = Readonly<Record<string, string>>;

/** Who decides after the gate: the owner, or nobody but the gate (Ring 2A with the switch of the owner). */
type Decides = "owner" | "automatic";
/** The way in which the owner says yes, when it is another one than the usual. */
type SaysYes = () => Promise<void>;

/** The place of a version of the harness's own parts: a skill, a policy or a context, in ring 2A when the test names no other ring. */
export function placeOf(artifact_id: string, ring: Place["ring"] = "ring_2a"): Place {
  const kind = KINDS[artifact_id.split(".")[0] ?? ""] ?? "prompt_module";
  return { kind, ring };
}

/** The files of a setting for a model. */
export const settingOf = (trigger_ratio: number, procedural_allowance_tokens: number): Texts => ({
  "compaction.json": JSON.stringify({
    trigger_ratio,
    template_id: "handoff-1",
    procedural_allowance_tokens,
  }),
});
/** What a measurement has found for a model, as the flag lab writes it. */
export const switchesOf = (isOn: Readonly<Record<string, boolean>>, model = MODEL): Texts => ({
  "flags.json": JSON.stringify({
    model_id: model,
    switches: Object.entries(isOn).map(([flag_id, is_on]) => ({ flag_id, is_on })),
  }),
});
export const ruleOf = (...lines: readonly string[]): Texts => ({
  "RULE.md": `---\nname: κανόνας\n---\n${lines.map((line) => `- ${line}\n`).join("")}`,
});
/** A rule as the learner writes it: each line with the lesson that taught it, and its project. */
export const learnedOf = (project_id: string, ...lines: readonly string[]): Texts => ({
  ...ruleOf(...lines),
  "lessons.json": lessonsOf(...lines.map((line) => [project_id, line] as const)),
});
/** Lessons of these projects. */
export const lessonsOf = (...lessons: readonly (readonly [string, string])[]): string =>
  JSON.stringify({
    format: 1,
    lessons: lessons.map(([project_id, line]) => ({
      ...{ project_id, line, source: "session://s/1/e", why: "said_again" },
      claim: { uses: [], avoids: [], leaves: [], only: [] },
      test: { expects: [] },
    })),
  });

type System = Pick<KernelClient, "call">;
type Manifest = MethodParams["store.stage_candidate"]["manifest"];
/** As the engine names them. */
const KINDS: Readonly<Record<string, Manifest["kind"]>> = {
  skill: "skill",
  context: "context_policy",
  flags: "context_policy",
};

/** Where a version goes in the store: its kind and its ring. A tool pack is `mcp_policy` in ring 2B (`organ-sdk` kinds.ts and policy.ts). */
export interface Place {
  readonly kind: Manifest["kind"];
  readonly ring: Manifest["ring"];
  /** The files that are programs: they get the execute bit, and the manifest says so. */
  readonly executable?: readonly string[];
}
export const TOOL_PACK: Place = { kind: "mcp_policy", ring: "ring_2b" };
/** A hook that a plugin brings: a hook file puts it in ring 2B, and the store keeps it as a `hook`. */
export const HOOK_PLACE: Place = { kind: "hook", ring: "ring_2b" };
/** The code of the harness itself. Its files have the paths of the checkout, and a new one must not stand there yet (`core_base.rs`). */
export const CORE: Place = { kind: "core_code", ring: "ring_1" };

type Checks = ContractTypes["GateDecision"]["checks"];

/** The text of every file of a folder, with the names that it has inside it. The modes are not kept: no part of a test has one that runs. */
export function folderTexts(folder: string): Texts {
  const texts: Record<string, string> = {};
  const walk = (dir: string, prefix: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory()) walk(join(dir, entry.name), path);
      else texts[path] = readFileSync(join(dir, entry.name), "utf8");
    }
  };
  walk(folder, "");
  return texts;
}

export class Changes {
  readonly #home: string;
  readonly #system: System;
  readonly #owner: System;
  #number = 0;

  private constructor({ at }: Workshop) {
    this.#home = at.home;
    this.#system = at.system;
    this.#owner = at.owner;
  }

  /** The owner has switched the engine on, and the calendar works. */
  static async in(workshop: Workshop): Promise<Changes> {
    const changes = new Changes(workshop);
    workshop.limits({ trials: { max_per_cluster: 100, cooldown_hours: 0, max_per_day: 100 } });
    const wish = { evolution_enabled: true, growth_enabled: true };
    await workshop.at.owner.call("guards.set_killswitch", wish);
    const { system } = workshop.at;
    const { project } = contractOf();
    const { session_id } = await system.call("ledger.session_create", {
      ...{ surface: "cron", mode: "ask", model_profile: "default", project_id: project.project_id },
    });
    const contract = contractOf({ run_id: NIGHT, session_id, caps: { max_tokens: 1_000 } });
    await system.call("run.submit", { contract, origin_id: "cron_run" });
    return changes;
  }

  /** Puts a version into the folder for candidates and gives its digest. It names the version before, as the engine does. */
  async #stage(
    artifact_id: string,
    texts: Texts,
    old: string | null,
    place: Place,
  ): Promise<string> {
    const folder = join(this.#home, "candidates", artifact_id);
    rmSync(folder, { recursive: true, force: true });
    const files = Object.entries(texts)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([path, text]) => {
        mkdirSync(dirname(join(folder, path)), { recursive: true });
        const executable = place.executable?.includes(path) ?? false;
        writeFileSync(join(folder, path), text, { mode: executable ? 0o755 : 0o644 });
        const sha256 = createHash("sha256").update(text).digest("hex");
        return { path, sha256, bytes: Buffer.byteLength(text), executable };
      });
    const sha256 = canonicalSha256(files);
    this.#number += 1;
    const before =
      old === null
        ? null
        : await this.#system.call("store.get_manifest", { artifact_id, sha256: old });
    const manifest: Manifest = {
      ...{
        artifact_id,
        kind: place.kind,
        ring: place.ring,
        version: `1.0.${this.#number}`,
        sha256,
        files,
      },
      origin: { kind: "harness", reference: "case-1" },
      ...(before === null
        ? {}
        : { previous_version: before.version, previous_sha256: before.sha256 }),
    };
    await this.#system.call("store.stage_candidate", { candidate: artifact_id, manifest });
    return sha256;
  }

  async live(artifact_id: string): Promise<string | null> {
    const { items } = await this.#system.call("store.list_artifacts", { limit: 200 });
    return items.find((one) => one.artifact_id === artifact_id)?.current_sha256 ?? null;
  }

  /** A change that waits for the gate. Gives the digest of its version. */
  async propose(
    id: string,
    artifact_id: string,
    texts: Texts,
    cluster = `case-${id}`,
    place: Place = placeOf(artifact_id),
    authors: MethodParams["promotion.propose"]["authors"] = [],
  ) {
    const old = await this.live(artifact_id);
    const sha256 = await this.#stage(artifact_id, texts, old, place);
    const lock = { kind: "artifact", name: artifact_id } as const;
    const { trial } = await this.#system.call("guards.acquire_lock", {
      ...{ locks: [lock], owner: id, wait_ms: 0 },
      trial: {
        ...{ cluster_id: cluster, artifact_id, run_id: NIGHT },
        part: old === null ? "growth" : "evolution",
      },
    });
    await this.#system.call("guards.release_lock", { locks: [lock], owner: id });
    if (trial == null) throw new Error("the kernel has given no trial");
    const wish: MethodParams["promotion.propose"] = {
      ...{ trial_id: trial.trial_id, cluster_id: cluster, artifact_id, sha256, authors },
      baseline_sha256: old,
      contract: {
        candidate_id: id,
        mode: old === null ? "organic_growth" : "repair_optimize",
        weakness: "Χάνει τον κλάδο μετά τη σύμπτυξη",
        change: "Κρατά και τον κλάδο",
        expected_fixes: [{ task_id: "follow-up-el", outcome: "solved" }],
        expected_risks: [],
        expected_cost_delta: null,
        expected_time_delta: null,
        undo: [{ step: 1, action: "roll back to the version before" }],
      },
      economics: {
        ...{ candidate_id: id, trial_cost_usd: null, expected_saving_30d_usd: null },
        ...{ measured_saving_30d_usd: null, trial_cost_tokens: 120_000 },
        ...{ expected_saving_30d_tokens: 123_000, measured_saving_30d_tokens: null },
        ...{ trial_cost_minutes: 0.5, expected_saving_30d_minutes: 2.5 },
        measured_saving_30d_minutes: null,
      },
    };
    await this.#system.call("promotion.propose", wish);
    return sha256;
  }

  /** A comparison below the open run of the calendar, with what it has used. A month with one and with no saving has not paid. */
  async spends(run_id: string, tokens: number): Promise<void> {
    const night = await this.#system.call("run.get", { run_id: NIGHT });
    const contract = contractOf({
      ...{ run_id, session_id: night.contract.session_id, caps: { max_tokens: tokens } },
      editable_scope: [],
    });
    const wish = { contract, parent_run_id: NIGHT, origin_id: "evolve_trial" } as const;
    await this.#system.call("run.submit", { ...wish, command_id: randomUUID() });
    const asks = { run_id, lease_epoch: 0, attempt: 1, provider_id: "local" };
    const most = { tokens_high: tokens, cost_usd_high: 0 };
    const { entry_id } = await this.#system.call("guards.reserve", { ...asks, ...most });
    const used = { outcome: "used", tokens, cost_usd: 0 } as const;
    await this.#system.call("guards.settle", { run_id, lease_epoch: 0, entry_id, ...used });
  }

  async #candidate(id: string) {
    const { items } = await this.#system.call("promotion.candidates", { limit: 100 });
    const found = items.find(({ candidate }) => candidate.candidate_id === id);
    if (found === undefined) throw new Error(`there is no change ${id}`);
    return found.candidate;
  }

  /**
   * The word of the gate, with these checks when the test wants others than one. A part of ring 2B has the receipt of the kit first: the
   * kernel starts the kit itself. `decides` says who decides after the gate: the owner, or the gate itself (`automatic`, Ring 2A: the change
   * is then a line of the daily digest, and no card).
   */
  async decide(
    id: string,
    decision: ContractTypes["GateDecision"]["decision"],
    decides?: Decides,
    checks?: Checks,
  ): Promise<void> {
    const candidate = await this.#candidate(id);
    if (candidate.trust_ring === "ring_2b")
      await this.#system.call("promotion.check_part", { candidate_id: id });
    if (candidate.trust_ring === "ring_1") this.#judged(id, candidate.candidate_sha256);
    const passed = { state: "passed", code: "PASS" };
    const failed = { state: "failed", code: "REJECT_REGRESSION" };
    const said = {
      ...{ format: "gate_decision/1", candidate_id: id, artifact_id: candidate.artifact_id },
      ...{ trust_ring: candidate.trust_ring, candidate_sha256: candidate.candidate_sha256 },
      ...{ baseline_sha256: candidate.baseline_sha256, experiment_id: "plan-of-a-test" },
      decision,
      decides: decides ?? (candidate.trust_ring === "ring_1" ? "owner_merge" : "owner"),
      checks: checks ?? [
        {
          ...{ check: "regression", ...(decision === "accept" ? passed : failed) },
          ...{ text: "για τη σύγκριση", value: 0.01, needed: -0.05 },
        },
      ],
      policy_sha256: createHash("sha256").update(RULES).digest("hex"),
      evidence_sha256: "ab".repeat(32),
    };
    // stands in: a whole trial of the arena, some two thousand attempts. Everything after the word is the kernel's own work.
    probeWord(this.#home, JSON.stringify(said));
  }

  /**
   * What the judge of the core has found about a version.
   * stands in: that judge, which runs every test of a checkout. Tests of its own: `python/tests/harness_evolve/core`.
   */
  #judged(candidate_id: string, candidate_sha256: string): void {
    const receipt = {
      ...{ receipt_id: `conf-${candidate_id}`, candidate_id, candidate_sha256 },
      ...{ kit_sha256: "a".repeat(64), checks_total: 17, checks_passed: 17, not_judged: 0 },
      ...{ negative_total: 10, negative_refused: 10, passed: true, failed: [] },
      checked_utc: "2026-12-25T10:00:00.000Z",
    };
    const [mark, now] = [canonicalSha256(receipt), new Date().toISOString()];
    this.#write((ledger) => {
      ledger
        .prepare(
          "INSERT INTO conformance_receipts (candidate_id, receipt_json, receipt_sha256, checked_at) VALUES (?, ?, ?, ?)",
        )
        .run(candidate_id, canonicalJson(receipt), mark, now);
      ledger
        .prepare(
          "UPDATE evolution_candidates SET conformance_receipt_sha256 = ? WHERE candidate_id = ?",
        )
        .run(mark, candidate_id);
    });
  }

  /** A change that the gate has let through and that waits for the yes of the owner now. Gives the digest of its version. */
  async waits(
    id: string,
    artifact_id: string,
    texts: Texts,
    { place, checks }: { readonly place?: Place; readonly checks?: Checks } = {},
  ): Promise<string> {
    const sha256 = await this.propose(id, artifact_id, texts, undefined, place);
    await this.decide(id, "accept", "owner", checks);
    await this.step("promotion.start_shadow", id, PILOT);
    const { status } = await this.story(id);
    if (status !== "awaiting_approval") throw new Error(`${id} is ${status}`);
    return sha256;
  }

  async yes(id: string): Promise<void> {
    const candidate = await this.#candidate(id);
    const { candidate_sha256 } = candidate;
    await this.#owner.call("promotion.approve", { candidate_id: id, candidate_sha256 });
  }

  async reject(id: string): Promise<void> {
    await this.#owner.call("promotion.reject", { candidate_id: id, reason: "NOT_WANTED" });
  }

  /** The owner takes a change back, with every later one that stands on it. */
  async takeBack(id: string): Promise<void> {
    await this.#owner.call("promotion.roll_back", {
      ...{ command_id: randomUUID(), candidate_id: id, reason: "OWNER_UNDO", with_later: true },
    });
  }

  /** The next step on the way. Each one is a new wish, because a refused one may be asked again later. */
  async step(
    method: "promotion.start_shadow" | "promotion.start_canary" | "promotion.promote",
    id: string,
    pilot_project_id = "",
  ): Promise<string> {
    const wish = { command_id: randomUUID(), candidate_id: id };
    const { status } =
      method === "promotion.start_shadow"
        ? await this.#system.call(method, { ...wish, pilot_project_id })
        : await this.#system.call(method, wish);
    return status;
  }

  /** What a person has taught and has said yes to. It is in use at once. */
  async taught(id: string, artifact_id: string, texts: Texts): Promise<string> {
    const sha256 = await this.propose(id, artifact_id, texts, id);
    await this.yes(id);
    await this.step("promotion.promote", id);
    return sha256;
  }

  /**
   * A change that the gate and the owner have accepted, and that is watched in a project. With `automatic` nobody is asked after the gate:
   * the kernel allows that only with a sealed Ring 0 and the switch of the owner (`sealedKernel`).
   */
  async watched(
    id: string,
    artifact_id: string,
    texts: Texts,
    project: string,
    place: Place = placeOf(artifact_id),
    decides: Decides = "owner",
  ): Promise<string> {
    const sha256 = await this.propose(id, artifact_id, texts, undefined, place);
    await this.#watch(id, project, decides);
    return sha256;
  }

  async #watch(id: string, project: string, decides: Decides | SaysYes = "owner"): Promise<void> {
    const isAutomatic = decides === "automatic";
    await this.decide(id, "accept", isAutomatic ? "automatic" : "owner");
    if (!isAutomatic) {
      await this.step("promotion.start_shadow", id, project);
      await (decides === "owner" ? this.yes(id) : decides());
    }
    await this.step("promotion.start_shadow", id, project);
  }

  /** The same, up to the moment from which some of the new conversations of the project "pilot" get it. */
  async onTrial(id: string, artifact_id: string, texts: Texts): Promise<string> {
    const sha256 = await this.watched(id, artifact_id, texts, PILOT);
    await this.#toTrial(id);
    return sha256;
  }

  async #toTrial(id: string): Promise<void> {
    while ((await this.story(id)).waits_for === "choices") await this.conversation();
    await this.step("promotion.start_canary", id);
  }

  /** The same, and then tried in conversations that all go well, until it is in use. */
  async tried(
    id: string,
    artifact_id: string,
    texts: Texts,
    place?: Place,
    decides: Decides = "owner",
  ): Promise<string> {
    const sha256 = await this.propose(id, artifact_id, texts, undefined, place);
    await this.wins(id, decides);
    return sha256;
  }

  /** A change that stands at the gate, whoever has proposed it, on its whole way until it is in use. A function in `decides` is how the owner says yes to it. */
  async wins(id: string, decides: Decides | SaysYes = "owner"): Promise<void> {
    await this.#watch(id, PILOT, decides);
    await this.#toTrial(id);
    while ((await this.story(id)).status === "canary") {
      await this.conversation();
      await this.step("promotion.promote", id);
    }
    const { status, reason } = await this.story(id);
    if (status !== "promoted") throw new Error(`${id} is ${status}: ${reason}`);
  }

  /** A change of the gate alone that cannot choose in a conversation, so that the kernel takes it back by itself. */
  async failed(id: string, artifact_id: string, texts: Texts): Promise<void> {
    const project = "pilot-of-a-failure";
    await this.watched(id, artifact_id, texts, project, undefined, "automatic");
    await this.conversation(project, "error");
    await this.step("promotion.start_canary", id);
  }

  /**
   * One new conversation of a project, "pilot" when nothing is said, with one task that is solved. No model has a part in it: the kernel only
   * sees how it ends. Gives the version that it had of each change.
   */
  async conversation(
    project_id = PILOT,
    new_choice = "yes",
  ): Promise<Readonly<Record<string, string>>> {
    this.#number += 1;
    const run_id = `run-talk-${this.#number}`;
    const { session_id } = await this.#system.call("ledger.session_create", {
      ...{ surface: "tui", mode: "ask", model_profile: "default", project_id },
    });
    const project = { ...contractOf().project, project_id };
    const contract = contractOf({ run_id, session_id, project, caps: { max_tokens: 1_000 } });
    const { run_token } = await this.#system.call("run.submit", { contract });
    const { versions } = await this.#system.call("promotion.versions", { run_id });
    for (const { arm, candidate_id } of versions)
      if (arm === "shadow") {
        const choices = [{ what: "compaction", old_choice: "no", new_choice }];
        await this.#system.call("promotion.note_shadow", { candidate_id, run_id, choices });
      }
    if (run_token == null) throw new Error("the run has begun without a token");
    const socketPath = join(this.#home, "run", "kernel.sock");
    const worker = await KernelClient.connectWith({ socketPath, token: new Token(run_token) });
    try {
      for (const next_state of ["running", "verifying"] as const) {
        const payload = { note: "προχωρά" };
        await worker.call("run.append_event", {
          ...{ run_id, event_type: "status", payload, next_state },
        });
      }
      const now = new Date().toISOString();
      const receipt: ContractTypes["ResultReceipt"] = {
        ...{ run_id, terminal_state: "succeeded", evidence: [], base_revision: null },
        checks: [{ check_id: "note", outcome: "passed", detail: "seen" }],
        ...{ approvals: [], outstanding_effects: [], corrections: [], rollback_available: false },
        ...{ started_utc: now, finished_utc: now },
        usage: {
          ...{ input_uncached_tokens: null, input_cached_tokens: null },
          ...{ output_tokens: null, cost_usd: null },
        },
      };
      await worker.call("run.finish", { run_id, receipt });
    } finally {
      worker.close();
    }
    return Object.fromEntries(versions.map(({ candidate_id, arm }) => [candidate_id, arm]));
  }

  /** Somebody else writes into the ledger, for example a program that has no business there. `?` is the name of what changes. */
  damage(name: string, sql: string): void {
    this.#write((ledger) => {
      const { changes } = ledger.prepare(sql).run(name);
      if (changes !== 1) throw new Error(`nothing was changed: ${sql}`);
    });
  }

  #write(how: (ledger: DatabaseSync) => void): void {
    const ledger = new DatabaseSync(join(this.#home, "state", "ledger.sqlite"), { timeout: 5_000 });
    try {
      how(ledger);
    } finally {
      ledger.close();
    }
  }

  story(id: string) {
    return this.#system.call("promotion.rollout", { candidate_id: id });
  }

  /** Where the files of a part lie that are in use. */
  liveFile(artifact_id: string, name: string): string {
    return join(this.#home, "store", "artifacts", artifact_id, "live", name);
  }
}
