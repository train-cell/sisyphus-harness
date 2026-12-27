import { afterEach, describe, expect, it } from "vitest";

import { KernelClient } from "../../src/client/client.ts";
import { METHODS, type MethodName } from "../../src/client/methods.ts";
import type { NoteDraft } from "../../src/client/table/memory.ts";
import {
  killKernel,
  makeHome,
  type RunningKernel,
  removeHomes,
  startKernel,
} from "./support/real-kernel.ts";
import { sample } from "./support/samples.ts";

/** A SHA-256 of nothing: a valid digest for the calls that need one. */
const DIGEST = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const UTC = "2020-01-01T00:00:00.000Z";
const now = (): string => new Date().toISOString();

/** The object without the named keys: a run that starts has no finish time and no report. */
function without(value: Record<string, unknown>, ...keys: string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
}

/** A valid parameter object for a method: the sample of its table type, from the schemas' good examples. */
function valid(method: MethodName): Record<string, unknown> {
  return sample(METHODS[method].params.desc) as Record<string, unknown>;
}

/** A claim as the vault sends it. */
const NOTE: NoteDraft = {
  note_id: "n",
  rel_path: "20_semantic/n.md",
  source_sha256: "ab".repeat(32),
  project_id: "proj-alpha",
  layer: "semantic",
  title: "Σημείωση",
  body: "το x",
  tags: [],
  valid_from: UTC,
  replaces: [],
  derived_from: [],
  pinned: false,
  ai_visible: true,
  probation: false,
  origin_id: "user",
  evidence: [],
  confidence: 0.8,
};

const running: RunningKernel[] = [];
const clients: KernelClient[] = [];
afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  for (const kernel of running.splice(0)) await killKernel(kernel);
  await removeHomes();
});

interface Outcome {
  readonly method: string;
  readonly code: string | null;
}

/** The string at a path of keys in an answer, or "none" when the answer does not have it (a placeholder ID). */
function field(answer: unknown, ...keys: string[]): string {
  let value: unknown = answer;
  for (const key of keys) {
    if (typeof value !== "object" || value === null) return "none";
    value = (value as Record<string, unknown>)[key];
  }
  return typeof value === "string" ? value : "none";
}

/**
 * The client checks every answer against the table. A call that the kernel refuses with a kernel code is accepted;
 * an answer that does not have its table type (ERR_ANSWER_INVALID) is a fault of the kernel, and the test names it.
 */
describe("the typed table against the real kernel", () => {
  it("every ledger, store and records method answers its table type, or is refused with a kernel code", async () => {
    const home = await makeHome();
    running.push(await startKernel(home));
    const client = await KernelClient.connect({ appHome: home, as: "system" });
    clients.push(client);
    const outcomes: Outcome[] = [];
    // Calls a method by its name. The answer is kept for the calls that follow; a failure is recorded, not thrown.
    const step = async (method: string, params: object): Promise<unknown> => {
      try {
        const answer = await (client.call as (m: string, p: object) => Promise<unknown>)(
          method,
          params,
        );
        outcomes.push({ method, code: null });
        return answer;
      } catch (error) {
        outcomes.push({ method, code: (error as { code?: string }).code ?? "unknown" });
        return undefined;
      }
    };

    await step("kernel.ping", {});
    await step("kernel.version", {});
    await step("kernel.health", {});
    await step("kernel.resource_status", {});
    await step("ledger.session_create", {
      session_id: "sess-s",
      surface: "tui",
      mode: "ask",
      model_profile: "default",
      project_id: "proj-alpha",
    });
    await step("ledger.session_get", { session_id: "sess-s" });
    await step("ledger.session_list", { project_id: "proj-alpha", limit: 10 });
    await step("ledger.session_update", { session_id: "sess-s", status: "idle" });
    await step("ledger.record_telemetry", {
      origin_id: "user",
      session_hash: DIGEST,
      model_id: "m",
      provider_id: "p",
      kind: "task_done",
      artifact_versions: {},
      prompt_tokens: 1,
      cached_tokens: 0,
      completion_tokens: 1,
      wall_ms: 1,
      metadata: {},
    });
    await step("ledger.record_telemetry", {
      origin_id: "user",
      session_hash: DIGEST,
      model_id: "m",
      provider_id: "p",
      kind: "retry",
      artifact_versions: {},
      metadata: {},
    });
    await step("ledger.query_telemetry", { kind: null, since_utc: UTC, limit: 10 });
    // A run that has ended, for the observer.
    const { contract } = valid("run.submit") as { contract: Record<string, unknown> };
    const project = { ...(contract.project as object), project_id: "proj-alpha" };
    await step("run.submit", {
      contract: { ...contract, run_id: "run-seen", session_id: "sess-s", project },
    });
    await step("run.cancel", { command_id: "cmd-seen", run_id: "run-seen" });
    const page = (await step("ledger.observe", { limit: 10 })) as {
      runs: unknown[];
      after: number;
      through: number;
    };
    expect(page.runs).toHaveLength(1);
    const { after, through } = page;
    await step("ledger.keep_findings", { after, through, events: [] });
    await step("ledger.query_gaps", { since_utc: UTC });
    await step("ledger.write_span", {
      trace_id: "t1",
      name: "harness.turn",
      start_ns: 1,
      end_ns: 2,
      status: "OK",
      attributes: {},
      events: [],
    });
    await step("ledger.query_trace", { trace_id: "t1" });
    await step("ledger.list_traces", {});
    await step("ledger.save_turn_snapshot", {
      session_id: "sess-s",
      turn_index: 0,
      model_id: "m",
      tokenizer_profile_id: "tp",
      context_budget: {},
      messages_manifest: {},
      hooks_executed: [],
      pinned_state: {},
    });
    await step("ledger.get_turn_snapshots", { session_id: "sess-s", turn_index: 0 });
    await step("ledger.session_turns", { session_id: "sess-s" });
    await step("ledger.fork_session", { source_id: "sess-s", at_turn: 0 });
    await step("ledger.append_stream_event", { run_id: "run-none", lease_epoch: 1, text: "x" });
    await step("ledger.replay_stream_events", { run_id: "run-none", after_seq: 0, limit: 10 });
    const enqueued = await step("ledger.outbox_enqueue", {
      target: "t",
      key: "k1",
      payload: {},
      next_retry_utc: UTC,
    });
    await step("ledger.session_entries", { session_id: "sess-s", after: 0, limit: 10 });
    await step("ledger.outbox_pending", { target: "t", limit: 10 });
    await step("ledger.outbox_ack", { outbox_id: field(enqueued, "outbox", "outbox_id") });
    await step("ledger.save_handoff", {
      project_id: "proj-alpha",
      repo_root: "/Users/example/projects/alpha",
      session_id: "sess-s",
      compaction_epoch: 0,
      pinned_state: {},
      summary_md: "x",
    });
    await step("ledger.get_latest_handoff", { session_id: "sess-s" });
    await step("ledger.prune_expired", {});
    const entry = await step("ledger.append_entry", {
      session_id: "sess-s",
      turn_index: 0,
      role: "user",
      body: "hi",
    });
    await step("ledger.get_branch", { leaf_entry_id: field(entry, "entry_id") });
    const place = { entry_id: field(entry, "entry_id"), project_id: "proj-alpha" };
    await step("ledger.get_entry", place);
    await step("ledger.session_search", { project_id: "proj-alpha", query: "hi", limit: 5 });
    await step("ledger.record_organ", {
      organ_id: "skill.table",
      organ_kind: "skill_hook",
      provenance: "human",
      state: "active",
      state_since_utc: "2026-12-01T10:00:00Z",
      invocations_30d: 0,
      errors_30d: 0,
      avg_prompt_tokens: 0,
      avg_wall_ms: 0,
      installed_sha256: "ab".repeat(32),
    });
    await step("ledger.organ_accounts", {});
    await step("ledger.organ_usage", { since_utc: "2026-12-01T10:00:00Z" });
    await step("tokenizer.tokenize_search", { texts: ["Θύρες"] });

    const job = await step("cron.register", {
      ...valid("cron.register"),
      name: "j",
      timezone: "UTC",
      blueprint_sha256: DIGEST,
      next_run_utc: UTC,
    });
    const jobId = field(job, "job_id");
    await step("cron.list", {});
    await step("cron.pause", { job_id: jobId });
    await step("cron.resume", { job_id: jobId, next_run_utc: UTC });
    await step("cron.trigger_now", { job_id: jobId });
    await step("cron.record_execution", {
      job_id: jobId,
      scheduled_utc: UTC,
      status: "running",
      at_utc: UTC,
      next_run_utc: null,
      summary: { missed: 1 },
    });
    await step("cron.record_execution", {
      job_id: jobId,
      scheduled_utc: UTC,
      status: "succeeded",
      at_utc: UTC,
      lease_epoch: 0,
      tokens_used: null,
    });
    await step("cron.history", { job_id: jobId });
    // A first write has no revision to expect; an `expected` of a record that is not there is a stale base.
    const flag = { ...valid("flags.set"), flag_id: "f", model_id: "m" };
    const profile = { ...valid("profiles.stage"), profile_id: "p", model_id: "m" };
    await step("flags.set", without(flag, "expected"));
    await step("flags.get", { flag_id: "f", model_id: "m" });
    await step("flags.list", {});
    await step("profiles.stage", without(profile, "expected"));
    await step("profiles.get", { profile_id: "p" });
    await step("profiles.list", {});
    await step("memory.index_sync", { project_id: "proj-alpha", notes: [NOTE] });
    await step("memory.fts_search", {
      project_id: "proj-alpha",
      query: "x",
      for_ai: false,
      limit: 5,
    });
    const stored = await step("memory.get_note", { note_id: "n" });
    const claim = { note_id: "n", content_sha256: field(stored, "content_sha256") };
    await step("memory.reject_probation", { ...claim, reason: "λάθος" });
    await step("memory.list_probation", { project_id: "proj-alpha" });
    const experiment: Record<string, unknown> = {
      ...valid("arena.register_experiment"),
      registered_utc: UTC,
    };
    await step("arena.register_experiment", experiment);
    const arenaRun = await step(
      "arena.record_run",
      without(
        {
          ...valid("arena.record_run"),
          experiment_id: experiment.experiment_id,
          // A run begins after its experiment was registered, and the kernel says when that was.
          started_utc: now(),
          attempts: [],
        },
        "finished_utc",
        "report",
      ),
    );
    await step("arena.record_result", {
      ...valid("arena.record_result"),
      arena_run_id: field(arenaRun, "arena_run_id"),
    });
    await step("arena.finish_run", {
      arena_run_id: field(arenaRun, "arena_run_id"),
      finished_utc: now(),
      journal_sha256: DIGEST,
    });
    await step("arena.report", { experiment_id: experiment.experiment_id });
    await step("arena.list_runs", {});
    await step("arena.get_run", { arena_run_id: field(arenaRun, "arena_run_id") });
    await step("memory.graph", { project_id: "proj-alpha" });

    const idea = await step("ideas.add", { source_url: "https://example.com/x", summary: "s" });
    await step("ideas.list", {});
    await step("ideas.resolve", { idea_id: field(idea, "idea_id"), to: "testing" });

    const blob = await step("store.put_blob", {
      project_id: "proj-alpha",
      retention_class: "session",
      data_hex: "00ff",
    });
    await step("store.get_blob", {
      sha256: field(blob, "sha256") === "none" ? DIGEST : field(blob, "sha256"),
      project_id: "proj-alpha",
      offset: 0,
      length: 2,
    });
    const counted = { provider_id: "cloud", model_id: "big" };
    await step("tokenizer.count", {
      text: "Δες γιατί σπάει το τεστ",
      text_class: "greek",
      calibrated: { ...counted, model_version: "1", quantization: null },
    });
    await step("tokenizer.calibrate_drift", counted);
    await step("tokenizer.compress_tool_output", {
      run_id: "run-none",
      sha256: DIGEST,
      room: 4_000,
    });
    await step("tokenizer.discover_local", { root: home });
    await step("tokenizer.list_profiles", {});
    await step("store.list_artifacts", {});
    await step("store.list_organs", {});
    await step("store.check_drift", { artifact_id: "a" });
    await step("store.get_manifest", { artifact_id: "a", sha256: DIGEST });

    // Refused with a kernel code is the expected answer for a placeholder ID; anything else is a fault.
    const expectedRefusals = new Set(["ERR_NOT_FOUND"]);
    const wrongAnswers = outcomes
      .filter((o) => o.code === "ERR_ANSWER_INVALID")
      .map((o) => o.method);
    const unexpected = outcomes
      .filter(
        (o) => o.code !== null && o.code !== "ERR_ANSWER_INVALID" && !expectedRefusals.has(o.code),
      )
      .map((o) => `${o.method}: ${o.code}`);
    expect(wrongAnswers).toEqual([]);
    expect(unexpected).toEqual([]);
  }, 120_000);

  it("a person confirms a claim, and the answer has its table type", async () => {
    const home = await makeHome();
    running.push(await startKernel(home));
    const system = await KernelClient.connect({ appHome: home, as: "system" });
    const owner = await KernelClient.connect({ appHome: home, as: "owner" });
    clients.push(system, owner);
    await system.call("memory.index_sync", { project_id: "proj-alpha", notes: [NOTE] });
    const waiting = await owner.call("memory.list_probation", { project_id: "proj-alpha" });
    const claim = { note_id: "n", content_sha256: waiting.items[0]?.content_sha256 ?? "" };
    const done = await owner.call("memory.approve_probation", claim);
    expect(done.note.probation).toBe(false);
    expect(done.still_in_force).toEqual([]);
  });
});
