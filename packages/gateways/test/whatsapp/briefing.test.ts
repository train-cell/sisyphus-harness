/**
 * The daily briefing of the assistant (plan §13 function 5, R5): what the owner asks for, and what the briefing says of the real kernel.
 */

import { join } from "node:path";
import { SimClock } from "@harness/cron";
import { type ContractTypes, KernelClient, Token } from "@harness/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { contractOf } from "../../../runtime/test/support/contract.ts";
import {
  BRIEFING_TEXT,
  briefingAskOf,
  briefingLines,
  MAX_BRIEFING_LINES,
} from "../../src/whatsapp/briefing.ts";
import { openHome, type TestHome } from "../support/kernel.ts";
import { makeCard } from "./cards.ts";

describe("what the owner asks about the briefing", () => {
  it("reads a time in English or Greek, with or without the words for every day", () => {
    expect(briefingAskOf("/briefing 08:00")).toEqual({ kind: "on", hour: 8, minute: 0 });
    expect(briefingAskOf("briefing every day at 8:30")).toEqual({
      kind: "on",
      hour: 8,
      minute: 30,
    });
    expect(briefingAskOf("/ενημέρωση 08:00")).toEqual({ kind: "on", hour: 8, minute: 0 });
    expect(briefingAskOf("ενημέρωση κάθε μέρα στις 07:15")).toEqual({
      kind: "on",
      hour: 7,
      minute: 15,
    });
  });

  it("reads off in both languages, and asks again for a request without a readable time", () => {
    expect(briefingAskOf("/briefing off")).toEqual({ kind: "off" });
    expect(briefingAskOf("/ενημέρωση όχι")).toEqual({ kind: "off" });
    expect(briefingAskOf("/briefing soon")).toBe("unclear");
    expect(briefingAskOf("/briefing 25:00")).toBe("unclear");
  });

  it("leaves free text alone: a sentence that begins with the word is the core's", () => {
    expect(briefingAskOf("briefing is due tomorrow")).toBeUndefined();
    expect(briefingAskOf("ενημέρωση για το έργο")).toBeUndefined();
    expect(briefingAskOf("yes")).toBeUndefined();
  });
});

const NOW = "2026-12-26T06:00:00Z";
let home: TestHome;
beforeEach(async () => {
  home = await openHome();
});
afterEach(() => home.close());

const said = (language: "en" | "el") =>
  briefingLines({
    kernel: home.system,
    clock: new SimClock(NOW),
    zone: "Europe/Athens",
    savedReminders: [],
    language,
  });

type Receipt = ContractTypes["ResultReceipt"];

/** Submits a run, in a session that a person began. */
async function submit(run_id: string, origin_id: string): Promise<string> {
  const { session_id } = await home.system.call("ledger.session_create", {
    ...{ surface: "tui", mode: "accept_edits", model_profile: "replay", project_id: "demo" },
  });
  const contract = contractOf({ run_id, session_id });
  return (await home.system.call("run.submit", { contract, origin_id })).run_token;
}

/** One run from its begin to its end, as its worker writes it. No model has a part in it: the briefing only sees how a run ends. */
async function endRun(
  run_id: string,
  origin_id: ContractTypes["OriginId"],
  terminal_state: Receipt["terminal_state"],
): Promise<void> {
  const run_token = await submit(run_id, origin_id);
  const socketPath = join(home.home, "run", "kernel.sock");
  const worker = await KernelClient.connectWith({ socketPath, token: new Token(run_token) });
  const isDone = terminal_state === "succeeded";
  try {
    for (const next_state of isDone ? (["running", "verifying"] as const) : (["running"] as const))
      await worker.call("run.append_event", {
        ...{ run_id, event_type: "status", payload: { note: "it goes on" }, next_state },
      });
    const now = new Date().toISOString();
    const receipt: Receipt = {
      ...{ run_id, terminal_state, evidence: [], base_revision: null },
      ...(isDone ? {} : { state_reason: "token_limit" }),
      checks: [{ check_id: "note", outcome: isDone ? "passed" : "missing", detail: "seen" }],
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
}

describe("what the briefing says", () => {
  it("says a quiet day in words", async () => {
    const lines = await said("en");
    expect(lines).toContain("Nothing waits for your answer.");
    expect(lines).toContain("No run has ended since yesterday.");
    expect(BRIEFING_TEXT).toBe("assistant briefing");
  });

  it("says what a question is about in the words of a person, and nothing that stands in it", async () => {
    await makeCard(home, "cp a b");
    expect(await said("en")).toContain("Waiting for your answer: a step of a task.");
    const greek = await said("el");
    expect(greek).toContain("Περιμένει την απάντησή σου: ένα βήμα μιας εργασίας.");
    expect(greek.join()).not.toMatch(/cp a b|tool_exec/);
  });

  it("counts the runs of the owner and of the clock, and none of those that the program makes for itself", async () => {
    await endRun("run-1", "user", "succeeded");
    await endRun("run-2", "cron_run", "succeeded");
    for (const own of ["evolve_trial", "growth_trial", "eval_run", "replay"] as const)
      await endRun(`run-${own}`, own, "failed");
    expect(await said("en")).toContainEqual(
      expect.stringMatching(/^Runs since yesterday: 2 ended/),
    );
  });

  it("a run that ended because its budget was used up did not succeed, and the owner hears it", async () => {
    await endRun("run-1", "user", "succeeded");
    await endRun("run-2", "user", "failed");
    await endRun("run-3", "user", "budget_exhausted");
    expect(await said("en")).toContain(
      "Runs since yesterday: 3 ended, and 2 of them did not succeed.",
    );
    expect(await said("el")).toContain(
      "Εκτελέσεις από χθες: 3 τελείωσαν, 2 από αυτές χωρίς επιτυχία.",
    );
  });

  it("a day with more runs than one list of the kernel has is told as at least so many", async () => {
    for (let at = 0; at <= 500; at += 1) {
      await submit(`run-${at}`, "user");
      await home.owner.call("run.cancel", { run_id: `run-${at}`, reason: "user_cancelled" });
    }
    expect(await said("en")).toContain(
      "Runs since yesterday: at least 500 ended, and at least 500 of them did not succeed.",
    );
  });

  it("is at most twenty lines, and says how many more there are", async () => {
    for (let made = 0; made < 22; made += 1) await makeCard(home);
    const lines = await said("en");
    expect(lines).toHaveLength(MAX_BRIEFING_LINES + 1);
    expect(lines.at(-1)).toBe("and 5 more");
  });
});
