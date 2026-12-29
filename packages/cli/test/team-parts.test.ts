/** The small rules of the command line about several agents. */

import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Errand } from "@harness/orchestrator";
import type { ContractTypes } from "@harness/protocol";
import { KernelRunStore } from "@harness/runtime";
import { describe, expect, it } from "vitest";
import {
  kernelBinary,
  killKernel,
  removeHomes,
} from "../../protocol/test/client/support/real-kernel.ts";
import { contractOf } from "../../runtime/test/support/contract.ts";
import { type KernelHome, kernelHome } from "../../runtime/test/support/kernel-run.ts";
import { closeReplays, replay, says, text } from "../../runtime/test/support/replay.ts";
import { modelsIn } from "../src/models/settings.ts";
import { lookOf } from "../src/show/look.ts";
import { boardLine, secondLookText } from "../src/show/team.ts";
import { changedBy, misfitOfErrand, requestsOfErrand } from "../src/team/guard.ts";
import { endedOf } from "../src/team/hands.ts";
import { agentsFor, bestOf, placesAt } from "../src/team/room-for.ts";
import { inTurn } from "../src/team/sitting.ts";
import type { Asked } from "../src/work/approver.ts";
import { chooseModel, type KnownModel, meet } from "../src/work/provider.ts";

type Receipt = ContractTypes["ResultReceipt"];
type AbilityReceipt = ContractTypes["AbilityReceipt"];

describe("a change of a hook for an agent", () => {
  const first = {
    ...{ run_id: "run-1", role: "worker", title: "τα κείμενα", goal: "γράψε" },
    ...{ scope: ["docs", "src/Κώδικας.ts"], done: ["npm test"] },
  };

  it.each<[string, object]>([
    ["nothing", {}],
    ["fewer places", { scope: ["docs"] }],
    ["a place inside", { scope: ["docs/guide/x.md"] }],
    [
      "the same place in another spelling",
      { scope: ["DOCS/x", "src/Κώδικας.ts".normalize("NFD")] },
    ],
    ["more words", { goal: "γράψε, και σύντομα" }],
    ["one more check", { done: ["npm test", "npm run lint"] }],
  ])("may be %s", (_what, change) => {
    expect(misfitOfErrand(first, { ...first, ...change })).toBeNull();
  });

  it.each<[string, object, string]>([
    ["another place", { scope: ["src/other.ts"] }, "was not to change src/other.ts"],
    ["the whole project", { scope: ["."] }, "was not to change ."],
    ["a way out", { scope: ["docs/../src"] }, "no place in the project"],
    ["an absolute place", { scope: ["/etc"] }, "no place in the project"],
    ["no place at all", { scope: [] }, "Refuse it instead"],
    ["a place that is no text", { scope: [7] }, "lists of texts"],
    ["no check", { done: [] }, "npm test cannot be taken away"],
    ["no goal", { goal: "  " }, "needs a goal"],
    ["another role", { role: "planner" }, "stay as they are"],
    ["another title", { title: "άλλος" }, "stay as they are"],
    ["a new word", { mode: "accept_edits" }, "has no mode"],
  ])("may not be %s", (_what, change, why) => {
    expect(misfitOfErrand(first, { ...first, ...change })).toContain(why);
  });

  it("may not give a place to an agent that was to change nothing", () => {
    const reader = { ...first, scope: [] };
    expect(misfitOfErrand(reader, reader)).toBeNull();
    expect(misfitOfErrand(reader, { ...reader, scope: ["docs"] })).toContain("not to change docs");
  });

  it("may not name the run of another agent, whose places would count then", () => {
    const errand: Errand = {
      ...{ run_id: "run-1", role: "worker", title: "τα κείμενα", goal: "γράψε", folder: "/x" },
      ...{ scope: ["docs"], done: [], session_id: null, tools: [] },
    };
    const own = { ...first, scope: ["docs/x"] };
    expect(changedBy(errand, own)).toMatchObject({ run_id: "run-1", scope: ["docs/x"] });
    expect(changedBy(errand, { ...own, run_id: "run-2", scope: ["src"] })).toEqual({
      refusal: "a hook has named the run of another agent",
    });
  });

  it("is looked at by the kernel as what the agent would do", () => {
    const asks = (scope: string[]) => requestsOfErrand({ arguments: { ...first, scope } } as never);
    expect(asks(["docs"])).toEqual([
      { permission: "fs_write", tool_class: "edit", paths: ["docs"] },
    ]);
    expect(asks([])).toEqual([{ permission: "fs_read", tool_class: "read", paths: ["."] }]);
  });
});

/** A finished measurement with this speed and one exercise that a real run did. The functions of the ledger itself write it down. */
async function measured(
  { system, home }: KernelHome,
  speed: AbilityReceipt["speed"],
): Promise<void> {
  const project_id = "model-measurement";
  const { session_id } = await system.call("ledger.session_create", {
    ...{ surface: "eval", mode: "accept_edits", model_profile: "here/small", project_id },
  });
  const project = { project_id, root: "/tmp", display_name: "exam" };
  const contract = contractOf({ run_id: "run-exam", session_id, project });
  const grant = await system.call("run.submit", { contract, origin_id: "eval_run" });
  const store = await KernelRunStore.connect({ appHome: home, grant });
  await store.append({ type: "status", payload: { phase: "setup", model_version: "v1" } });
  await store.close();
  await system.call("run.cancel", { run_id: "run-exam" });
  const asked = { provider_id: "here", model_id: "small", version: "v1", quantization: "Q4" };
  const { rules } = await system.call("ability.level", asked);
  if (rules === null) throw new Error("this build has no rules");
  const why = "it was stopped";
  const told = {
    model: { ...asked, revision: "v1" },
    suite: { ...rules.suite, seed: "b".repeat(64) },
    attempts: [{ run_id: "run-exam", family: "small_change", exercise: 0, why }],
    speed,
  };
  const probe = join(dirname(kernelBinary()), "exam-probe");
  const { status, stderr } = spawnSync(probe, [join(home, "state", "ledger.sqlite")], {
    ...{ input: JSON.stringify(told), encoding: "utf8" },
  });
  if (status !== 0) throw new Error(`the measurement was not kept: ${stderr}`);
}

describe("how many work at once", () => {
  const speed = (one: number | null, ...more: [number, number | null][]) => ({
    ttft_ms: null,
    tokens_per_second: one,
    at_once: more.map(([requests, tokens_per_second]) => ({
      requests,
      ttft_ms: null,
      tokens_per_second,
    })),
  });

  it("is where the model gives the most words in all, as it was measured", () => {
    expect(bestOf(speed(40, [2, 30], [4, 20]))).toBe(4);
    expect(bestOf(speed(40, [2, 30], [4, 10]))).toBe(2);
    expect(bestOf(speed(40, [2, 18], [4, 9]))).toBe(1);
    expect(bestOf(speed(40, [16, 30]))).toBe(4);
    expect(bestOf(speed(40))).toBe(1);
    expect(bestOf(speed(null, [2, null]))).toBe(1);
  });

  it("follows the measurement of exactly this model, as the kernel has it", async () => {
    const at = await kernelHome();
    try {
      const { server } = await replay("openai", [says(text("Ναι."))]);
      const provider = { id: "here", dialect: "openai", base_url: `${server.url}/v1` };
      const file = modelsIn(
        JSON.stringify({
          default: "here/small",
          providers: [
            { ...provider, models: [{ id: "small" }] },
            {
              ...provider,
              id: "far",
              base_url: "https://models.example/v1",
              models: [{ id: "big" }],
            },
          ],
        }),
      );
      const known = async (name: string, version: string): Promise<KnownModel> => {
        const model = await meet(chooseModel(file, name), new AbortController().signal);
        return { ...model, facts: { ...model.facts, version, quantization: "Q4" } };
      };
      const small = await known("here/small", "v1");
      // A model far away is not measured here, and has room for everybody.
      expect(await placesAt(at.system, await known("far/big", "v1"))).toBe(4);
      expect(await placesAt(at.system, small)).toBe(1);
      await measured(at, speed(40, [2, 30], [4, 10]));
      expect(await placesAt(at.system, small)).toBe(2);
      expect(await placesAt(at.system, await known("here/small", "v2"))).toBe(1);
      const ledger = new DatabaseSync(join(at.home, "state", "ledger.sqlite"), { timeout: 5_000 });
      ledger.exec("UPDATE ability_receipts SET receipt_json = '{}'");
      ledger.close();
      expect(await placesAt(at.system, small)).toBe(1);
    } finally {
      at.system.close();
      at.owner.close();
      await killKernel(at.kernel);
      await Promise.all([removeHomes(), closeReplays()]);
    }
  });

  it("is two agents for each place at the model, and never more than four", () => {
    expect([1, 2, 4].map(agentsFor)).toEqual([2, 4, 4]);
  });
});

describe("one person for several agents", () => {
  const asked = (reason: string): Asked => ({
    question: {
      ...{ contract: contractOf(), tool: "write", summary: "write a", reason, request: null },
      ...{ ring: null, inKernel: false, answeredBy: "person" },
    },
    kept: null,
    others: [],
    files: null,
  });
  const never = new AbortController().signal;

  it("hears one question after the other, each with the name of its agent", async () => {
    const heard: string[] = [];
    const answers: ((yes: boolean) => void)[] = [];
    // stands in: a person at the terminal, who answers when the test says so.
    const shared = inTurn({
      ask: (words, _signal, { question }) => {
        heard.push(`${words} | ${question.reason}`);
        return new Promise((answer) => answers.push(answer));
      },
    });
    const one = shared?.of("το ένα").ask("write a", never, asked("δεν το λέει κανόνας"));
    const two = shared?.of("το δύο").ask("write b", never, asked("κι αυτό"));
    await new Promise((next) => setTimeout(next, 5));
    expect(heard).toEqual(["το ένα\nwrite a | το ένα: δεν το λέει κανόνας"]);
    answers[0]?.(true);
    expect(await one).toBe(true);
    await new Promise((next) => setTimeout(next, 5));
    expect(heard).toHaveLength(2);
    answers[1]?.(false);
    expect(await two).toBe(false);
  });

  it("is not asked for an agent that has ended while it waited, and a broken question stops nobody", async () => {
    let times = 0;
    // stands in: a person at the terminal, who answers when the test says so.
    const shared = inTurn({
      ask: async () => {
        times += 1;
        if (times === 1) throw new Error("η οθόνη έκλεισε");
        return true;
      },
    });
    const first = shared?.ask("α", never, asked(""));
    const gone = shared?.of("β").ask("β", AbortSignal.abort(), asked(""));
    const last = shared?.of("γ").ask("γ", never, asked(""));
    await expect(first).rejects.toThrow("η οθόνη έκλεισε");
    expect([await gone, await last, times]).toEqual([null, true, 2]);
  });

  it("is nobody when there is nobody", () => {
    expect(inTurn(null)).toBeNull();
  });
});

describe("the end of the run of an agent", () => {
  const receipt = (terminal_state: Receipt["terminal_state"], state_reason?: string, checks = []) =>
    ({
      ...{ terminal_state, checks },
      ...(state_reason === undefined ? {} : { state_reason }),
    }) as unknown as Receipt;

  it("says whether its work counts, whether somebody can try again, and whether the task is over", () => {
    const end = (given: Receipt) => {
      const { outcome, why, over } = endedOf(given, "α", "session-1");
      return [outcome, why, over?.terminal ?? null, over?.reason ?? null];
    };
    expect(end(receipt("succeeded"))).toEqual(["done", null, null, null]);
    expect(end(receipt("failed", "no_progress"))).toEqual(["failed", "no_progress", null, null]);
    expect(end(receipt("failed", "effect_unknown"))).toEqual([
      ...["uncertain", "effect_unknown", null, null],
    ]);
    // Of turns each agent has its own. Tokens, money and time are of the whole task.
    expect(end(receipt("budget_exhausted", "turn_limit"))).toEqual([
      ...["failed", "turn_limit", null, null],
    ]);
    for (const reason of ["token_limit", "cost_limit", "time_limit", "deadline", "budget_limit"])
      expect(end(receipt("budget_exhausted", reason))).toEqual([
        ...["failed", reason, "budget_exhausted", reason],
      ]);
    expect(end(receipt("cancelled", "user_cancelled"))).toEqual([
      ...["failed", "user_cancelled", "cancelled", "user_cancelled"],
    ]);
  });

  it("has the words of the check that failed, for whoever tries it again", () => {
    const checks = [
      { check_id: "a", outcome: "passed", detail: "εντάξει" },
      { check_id: "b", outcome: "failed", detail: "exit 1: λείπει ένας τόνος" },
    ];
    expect(endedOf(receipt("failed", "check_failed", checks as never), "", "s").why).toBe(
      "a check has failed. exit 1: λείπει ένας τόνος",
    );
  });
});

describe("what a person reads", () => {
  it("is a line for what matters on the board, and none for the rest", () => {
    const lines = [
      { change: "take", card: "docs" },
      { change: "accept", card: "docs", commit: "abc" },
      { change: "accept", card: "docs", commit: null },
      { change: "return", card: "docs", why: "δεν πέρασε" },
      { change: "give_up", card: "docs", why: "δύο φορές" },
      { change: "uncertain", card: "docs", why: "κόπηκε" },
      { change: "note", card: "docs", text: "άλλαξα\u001b[31m το API" },
      { change: "alone", why: "δεν χωρίζεται" },
      { change: "step", key: "plan" },
    ].map((payload) => boardLine(payload));
    expect(lines.map((line) => `${line?.tone} ${line?.text}`)).toEqual([
      "quiet docs is worked on",
      "good docs is done, and its work is taken",
      "warn docs is done, and it has changed nothing",
      "warn docs goes back: δεν πέρασε",
      "warn nobody tries docs again: δύο φορές",
      "warn nobody knows how docs has ended: κόπηκε",
      expect.not.stringContaining("\u001b"),
      "warn one agent does the rest: δεν χωρίζεται",
      "quiet a plan is made",
    ]);
    for (const change of ["card", "begin", "hand_in", "step_end", "way"])
      expect(boardLine({ change })).toBeNull();
    expect(boardLine({ change: "step", key: "s-1" })).toBeNull();
  });

  it("is a second look with its findings, and never with signs that a terminal obeys", () => {
    const look = lookOf({ stdout: {}, env: {} } as Parameters<typeof lookOf>[0], true);
    const seen = { run_id: "run-1", reasons: [], problem: null };
    expect(secondLookText({ ...seen, is_good: true, findings: [] }, look)).toContain(
      "found nothing wrong",
    );
    const found = secondLookText({ ...seen, is_good: false, findings: ["α\u001b[2J"] }, look);
    expect(found).toContain("- α");
    expect(found).not.toContain("\u001b[2J");
    const none = { ...seen, is_good: null, findings: [], problem: "κανείς" };
    expect(secondLookText(none, look)).toContain("nobody has judged the change: κανείς");
  });
});
