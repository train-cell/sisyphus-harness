/** The budget of whole runs in the real kernel: the limits of the owner and of the runs above (plan 8.5, H8). */
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { killKernel, removeHomes } from "../../../protocol/test/client/support/real-kernel.ts";
import { kernelCarrier } from "../../src/kernel/kernel-carrier.ts";
import { KernelRunStore, type RunGrant } from "../../src/kernel/kernel-store.ts";
import { runTask } from "../../src/loop/run-task.ts";
import { Secret } from "../../src/providers/credentials.ts";
import type { ProviderAdapter } from "../../src/providers/types.ts";
import { type KernelHome, kernelHome, submit, takeOver } from "../support/kernel-run.ts";
import {
  adapterFor,
  args,
  call,
  calls,
  closeReplays,
  replay,
  says,
  testModel,
  text,
} from "../support/replay.ts";
import { allowAll, contractOf, passes, TestClock, World } from "../support/task.ts";

let at: KernelHome;

beforeAll(async () => {
  at = await kernelHome();
});
afterEach(async () => {
  await limits({});
  await closeReplays();
});
afterAll(async () => {
  at.system.close();
  at.owner.close();
  await killKernel(at.kernel);
  await removeHomes();
});

/** What the owner writes. The kernel reads it for every question. */
async function limits(given: unknown): Promise<void> {
  const folder = join(at.home, "config");
  await mkdir(folder, { recursive: true, mode: 0o700 });
  await writeFile(join(folder, "limits.json"), JSON.stringify(given), { mode: 0o600 });
  await chmod(join(folder, "limits.json"), 0o600);
}

const usage = (input: number, output: number) => ({
  usage: { dialect: "openai", prompt_tokens: input, completion_tokens: output, cached_tokens: 0 },
});
const reads = (extra = {}) => ({
  ...calls(call("r", "read"), args({ path: "note.md" })),
  ...extra,
});
const done = (extra = {}) => ({ ...says(text("Έτοιμο")), ...extra });

async function work(grant: RunGrant, provider: ProviderAdapter) {
  const store = await KernelRunStore.connect({ appHome: at.home, grant });
  try {
    return await runTask(grant.run.contract, {
      modelId: "replay-model",
      systemPrompt: "Είσαι βοηθός.",
      host: new World(),
      gate: allowAll,
      checks: passes,
      clock: new TestClock(),
      random: () => 0.5,
      projectExists: async () => true,
      provider,
      store,
    });
  } finally {
    await store.close();
  }
}

/** What the kernel has counted for a run, and for everything below it. */
async function countedFor(run_id: string, lease_epoch: number) {
  const wish = { run_id, lease_epoch, attempt: 1_000, provider_id: "local-replay" };
  const answer = await at.system.call("guards.check_budget", {
    ...wish,
    tokens_high: 0,
    cost_usd_high: 0,
  });
  return answer.run;
}

async function events(run_id: string) {
  const { events: all } = await at.system.call("run.events", { run_id, after_seq: 0, limit: 200 });
  return all.map((event) => event.payload as { [name: string]: unknown });
}

describe("a run and its budget in the kernel", () => {
  it("is counted as the provider has reported it", async () => {
    const { grant } = await submit(at.system, "counted");
    const { adapter } = await replay("openai", [reads(usage(700, 100)), done(usage(900, 50))]);
    expect((await work(grant, adapter)).receipt.terminal_state).toBe("succeeded");
    // The run has ended, so nobody can ask for more. Its charges stand in the list of the day.
    const other = await submit(at.system, "after-counted");
    const answer = await at.system.call("guards.check_budget", {
      run_id: "after-counted",
      lease_epoch: other.grant.run.lease_epoch,
      attempt: 1,
      provider_id: "local-replay",
      tokens_high: 0,
      cost_usd_high: 0,
    });
    expect(answer.provider_day).toMatchObject({
      settled_tokens: 1_750,
      reserved_tokens: 0,
      uncertain_tokens: 0,
      cost_known_usd: 0,
    });
  });

  it("ends at the owner's limit for a turn, before the request, and says which limit it was", async () => {
    await limits({ turn: { max_tokens: 1_000 } });
    const { grant } = await submit(at.system, "turn");
    const { adapter, server } = await replay("openai", [done()]);
    const { receipt } = await work(grant, adapter);
    expect(receipt).toMatchObject({
      terminal_state: "budget_exhausted",
      state_reason: "budget_limit",
    });
    expect(server.player.requests).toHaveLength(0);
    const [said] = (await events("turn")).filter(({ phase }) => phase === "no_budget");
    expect(said).toMatchObject({ code: "ERR_BUDGET_EXHAUSTED", turn: 1 });
    expect(said?.limit).toContain("this turn");
  });

  it("counts what a run below has used against the limit of the run above", async () => {
    const { contract, grant } = await submit(at.system, "above", { caps: { max_tokens: 9_000 } });
    const below = contractOf({ run_id: "below", session_id: contract.session_id });
    const child = await at.system.call("run.submit", {
      contract: below,
      parent_run_id: "above",
    });
    const helper = await replay("openai", [reads(usage(5_000, 100)), done(usage(5_000, 100))]);
    const first = await work(child, helper.adapter);
    // The second request of the helper could take the run above over its limit.
    expect(first.receipt.state_reason).toBe("budget_limit");
    expect(helper.server.player.requests).toHaveLength(1);
    expect(await countedFor("above", grant.run.lease_epoch)).toMatchObject({
      settled_tokens: 5_100,
    });
  });

  it("spends no money until the owner has allowed some", async () => {
    const remote = async () => {
      const { server } = await replay("openai", [done(usage(1_000, 10))]);
      const price = {
        inputPerMtok: 10,
        cachedInputPerMtok: 1,
        outputPerMtok: 100,
        asOf: "2026-03-01",
      };
      const adapter = adapterFor("openai", "https://models.example.com", {
        id: "remote",
        models: [{ ...testModel, price }],
        broker: { credentialFor: async () => ({ scheme: "bearer", secret: new Secret("k") }) },
        fetch: async (input, init) =>
          fetch(String(input).replace("https://models.example.com", server.url), init),
      });
      return { server, adapter };
    };
    const privacy = { local_only: false, allowed_providers: ["remote"] };
    const refused = await remote();
    const { grant } = await submit(at.system, "no-money", { privacy });
    expect((await work(grant, refused.adapter)).receipt.state_reason).toBe("budget_limit");
    expect(refused.server.player.requests).toHaveLength(0);

    await limits({ day: { max_cost_usd: 1 } });
    const allowed = await remote();
    const second = await submit(at.system, "some-money", { privacy });
    const { receipt } = await work(second.grant, allowed.adapter);
    expect(receipt.terminal_state).toBe("succeeded");
    const after = await submit(at.system, "after-money");
    const day = await at.system.call("guards.check_budget", {
      run_id: "after-money",
      lease_epoch: after.grant.run.lease_epoch,
      attempt: 1,
      provider_id: "remote",
      tokens_high: 0,
      cost_usd_high: 0,
    });
    expect(day.provider_day.cost_known_usd).toBeCloseTo((1_000 * 10 + 10 * 100) / 1e6, 9);
  });

  it("asks through the kernel with a reservation for each attempt, and without one nothing is sent", async () => {
    const price = {
      input_per_mtok: 10,
      cached_input_per_mtok: 1,
      output_per_mtok: 100,
      as_of: "2026-03-01",
    };
    const busy = { chunks: [], finish: { error: { status: 429, retry_after_ms: 1_000 } } };
    const turns = [
      busy,
      reads(usage(700, 100)),
      { ...done(), finish: "cut" },
      done(usage(900, 50)),
    ];
    const { server } = await replay("openai", turns);
    const models = [{ id: "replay-model", max_output_tokens: 4_096, price }];
    const provider = { id: "paid", dialect: "openai", base_url: `${server.url}/v1`, models };
    await writeFile(
      join(at.home, "config", "models.json"),
      JSON.stringify({ providers: [provider] }),
      { mode: 0o600 },
    );
    const privacy = { local_only: true, allowed_providers: ["paid"] };
    const through = (grant: RunGrant) =>
      adapterFor("openai", server.url, {
        id: "paid",
        models: [
          {
            ...testModel,
            price: {
              inputPerMtok: 10,
              cachedInputPerMtok: 1,
              outputPerMtok: 100,
              asOf: "2026-03-01",
            },
          },
        ],
        carrier: kernelCarrier({ appHome: at.home, grant, providerId: "paid" }),
      });
    // One request can cost about half a dollar, by its longest answer.
    await limits({ providers: { paid: { max_cost_usd: 0.3 } }, day: { max_cost_usd: null } });
    const poor = await submit(at.system, "poor", { privacy });
    expect((await work(poor.grant, through(poor.grant))).receipt.state_reason).toBe("budget_limit");
    expect(server.player.requests).toHaveLength(0);

    await limits({ providers: { paid: { max_cost_usd: 1.5 } }, day: { max_cost_usd: null } });
    const { grant } = await submit(at.system, "rich", { privacy });
    expect((await work(grant, through(grant))).receipt.terminal_state).toBe("succeeded");
    expect(server.player.requests).toHaveLength(4);
    const day = await at.system.call("guards.owner_budget", {
      provider_id: "paid",
      tokens_high: 0,
      cost_usd_high: 0,
    });
    // The refused one was given back, two were measured, and of the broken one nobody knows how much it was.
    expect(day.provider_day).toMatchObject({ refunded_entries: 1, settled_tokens: 1_750 });
    expect(day.provider_day.uncertain_tokens).toBeGreaterThan(testModel.maxOutputTokens);
    expect(day.provider_day.cost_known_usd).toBeGreaterThan(0.4);
  });

  it("keeps what a lost worker had asked for, and the next worker takes the next number", async () => {
    const { grant } = await submit(at.system, "lost");
    const lost = await KernelRunStore.connect({ appHome: at.home, grant });
    await lost.append({ type: "status", payload: { phase: "started" }, nextState: "running" });
    await lost.append({ type: "status", payload: { phase: "request", turn: 1 } });
    await lost.reserve({
      attempt: 1,
      turn: 1,
      providerId: "local-replay",
      modelId: "replay-model",
      tokensHigh: 4_000,
      costUsdHigh: 0,
    });
    await lost.close();
    const next = await takeOver(at.system, "lost");
    expect(await countedFor("lost", next.run.lease_epoch)).toMatchObject({
      uncertain_tokens: 4_000,
      reserved_tokens: 0,
    });
    const { adapter } = await replay("openai", [done(usage(900, 50))]);
    expect((await work(next, adapter)).receipt.terminal_state).toBe("succeeded");
  });
});
