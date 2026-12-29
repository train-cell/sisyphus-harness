/**
 * `GET /metrics` on this computer (plan §15 "Prometheus /metrics"): the numbers of the record, read from the kernel by the program that
 * serves the page. A number that nobody measured is not in the text, never 0, and no label holds an ID. Anybody at this computer may ask,
 * so one reading serves everybody, and a question starts no kernel. The page, the kernel and the runs are real.
 * stands in: the replay server, for a real model, which would cost money.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { HardwareStatus } from "@harness/bff/wire";
import { KernelClient } from "@harness/protocol";
import { afterAll, beforeAll, expect, it } from "vitest";
import { folderWith, removeFolders } from "../../../importers/test/support/folder.ts";
import { kernelBinary, kernelsOf } from "../../../protocol/test/client/support/real-kernel.ts";
import { says, text } from "../../../runtime/test/support/replay.ts";
import { RecordNumbers } from "../../src/web/numbers.ts";
import { portsOf } from "../../src/web/ports.ts";
import { hookAt } from "../support/guards.ts";
import { writesLargeTrace } from "../support/large-trace.ts";
import { pageInside } from "../support/page-inside.ts";
import { startPage, stopPages } from "../support/web-page.ts";
import { Workshop } from "../support/workshop.ts";

const MEASURED = [
  "harness_turns_total",
  "harness_llm_ttft_seconds",
  "harness_llm_decode_tps",
  "harness_tokenizer_mape_ratio",
  "harness_compaction_recall_ratio",
];
const DAY = 86_400_000;
/** These tests are about what a reading says, so they wait for it however long a busy computer needs. */
const PATIENT = { patienceMs: 120_000 };

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Γεια."))]);
}, 120_000);
afterAll(async () => {
  await stopPages();
  await shop.close();
  removeFolders();
});

async function metricsText(): Promise<string> {
  const { origin } = await startPage(shop);
  const response = await fetch(`${origin}/metrics`);
  expect(response.status).toBe(200);
  return response.text();
}

/** The model says how long the prompt was, so the count of the harness can be compared with it. */
const DONE = {
  ...says(text("Έγινε.")),
  usage: { dialect: "openai", prompt_tokens: 4_000, completion_tokens: 3 },
};
const works = async (goal: string): Promise<void> => {
  await shop.modelSays([DONE]);
  expect((await shop.cli(["run", goal])).exit).toBe(0);
};

/** The numbers of the shop with a clock of the test, and how often they went to the kernel. */
function numbers({
  held,
  ...more
}: {
  mostBefore?: number;
  patienceMs?: number;
  held?: Promise<void>;
} = {}) {
  const clock = { ms: Date.now() };
  const asked: string[] = [];
  const open = async () => {
    await held;
    const real = await KernelClient.connect({ appHome: shop.at.home, as: "system" });
    // watches: which methods the reading asks the real kernel for. Every call goes on to it.
    const call: KernelClient["call"] = (method, ...rest) => {
      asked.push(method);
      return real.call(method, ...rest);
    };
    return { call, close: () => real.close() };
  };
  return {
    clock,
    asked,
    record: new RecordNumbers({ open, now: () => clock.ms, ...PATIENT, ...more }),
  };
}

it("has none of the numbers of the runs while no run has been measured, and never writes them as 0", async () => {
  const body = await metricsText();
  expect(body).toContain("harness_web_runs_begun_total 0");
  for (const name of MEASURED) expect(body).not.toContain(name);
  // What the kernel says of this computer needs no run.
  expect(body).toMatch(/^harness_host_ram_pressure_ratio (?:0|1|0\.\d+)$/m);
});

it("counts the turns of the runs, says since when, and names no run, session, folder or word", async () => {
  await works("Πρώτο βήμα");
  await works("Δεύτερο βήμα");
  const body = await metricsText();
  expect(body).toMatch(
    /^# HELP harness_turns_total Turns of the runs since \d{4}-\d\d-\d\dT[\d:.]+Z\.$/m,
  );
  expect(body).toMatch(/^# TYPE harness_turns_total counter\nharness_turns_total 2$/m);
  expect(body).toMatch(/^harness_web_record_runs_total 2$/m);
  expect(body).toMatch(/^harness_tokenizer_mape_ratio 0\.\d+$/m);
  expect(body).toMatch(/^harness_web_record_read_timestamp_seconds \d{10}(?:\.\d+)?$/m);
  expect(body).not.toMatch(/run-|session-|έργο|βήμα/);
  // Neither run compacted its conversation, so no compaction was checked: that number is not written at all.
  expect(body).not.toContain("harness_compaction_recall_ratio");
});

it("reads the record once for many who ask at once, and again only after half a minute", async () => {
  const { asked, clock, record } = numbers();
  // The two runs have ended a minute ago.
  clock.ms += 60_000;
  const all = await Promise.all(Array.from({ length: 20 }, () => record.read()));
  expect(new Set(all.map((one) => one?.read_at)).size).toBe(1);
  const lists = () => asked.filter((method) => method === "run.list").length;
  expect(lists()).toBe(1);
  clock.ms += 29_000;
  await record.read();
  expect(lists()).toBe(1);

  const before = asked.length;
  clock.ms += 2_000;
  expect((await record.read())?.runs).toBe(2);
  expect(lists()).toBe(2);
  // A run that has ended is not read again.
  expect(asked.slice(before)).not.toContain("ledger.query_trace");
});

it("lets nobody wait for a reading that takes long, and has it for a later question", async () => {
  const { promise: held, resolve: goesOn } = Promise.withResolvers<void>();
  const { asked, record } = numbers({ held, patienceMs: 50 });
  expect(await record.read()).toBeNull();
  expect(asked).toEqual([]);
  goesOn();
  await expect.poll(async () => (await record.read())?.runs, { timeout: 120_000 }).toBe(2);
  expect(asked.filter((method) => method === "run.list")).toHaveLength(1);
});

it("never lets a count fall: a run that is older than a week stays in it, and leaves only the means", async () => {
  const { clock, record } = numbers();
  const young = await record.read();
  expect([young?.turns, young?.mape?.runs]).toEqual([2, 2]);
  await works("Τρίτο βήμα");
  clock.ms += 8 * DAY;
  const old = await record.read();
  expect(old?.turns).toBe(3);
  expect(old?.ttft?.count).toBeGreaterThanOrEqual(young?.ttft?.count ?? Number.NaN);
  expect([old?.since, old?.mape]).toEqual([young?.since, null]);
});

it("says that there were more runs than it read, and counts each run that comes after them", async () => {
  const { clock, record } = numbers({ mostBefore: 2 });
  expect(await record.read()).toMatchObject({ runs: 2, turns: 2, most_before: 2 });
  await works("Τέταρτο βήμα");
  clock.ms += 60_000;
  expect(await record.read()).toMatchObject({ runs: 3, turns: 3, most_before: 2 });
  // All of the four are fewer than 200, so nothing was left out.
  expect(await numbers().record.read()).toMatchObject({ runs: 4, turns: 4, most_before: null });
});

it("counts a run that goes on, and counts it once when it has ended", async () => {
  const { clock, record } = numbers();
  const before = (await record.read())?.runs ?? Number.NaN;
  let answers = () => {};
  const waits = new Promise<void>((done) => {
    answers = done;
  });
  await shop.scene([says(text("Αργά.", 1))], { sleep: () => waits });
  const { run_id } = (await shop.cli(["run", "--detach", "--json", "Πέμπτο βήμα"])).json() as {
    run_id: string;
  };
  clock.ms += 60_000;
  const during = await record.read();
  expect(during?.runs).toBe(before + 1);
  answers();
  await expect
    .poll(async () => (await shop.at.system.call("run.get", { run_id })).state, { timeout: 60_000 })
    .toBe("succeeded");
  // Its program writes the last turn of the trace when the run has ended already, and the clock of this test does not wait for that.
  await expect
    .poll(
      async () => {
        const spans = await shop.at.system.call("ledger.query_trace", { trace_id: run_id });
        return spans.filter(({ name }) => name === "harness.turn").length;
      },
      { timeout: 60_000 },
    )
    .toBe(1);
  clock.ms += 60_000;
  expect(await record.read()).toMatchObject({ runs: before + 1, turns: before + 1 });
  clock.ms += 60_000;
  expect(await record.read()).toMatchObject({ runs: before + 1, turns: before + 1 });
}, 120_000);

it("has the spans too that a run writes a moment after its end", async () => {
  const { clock, record } = numbers();
  await works("Έκτο βήμα");
  clock.ms = Date.now();
  const before = (await record.read())?.turns ?? Number.NaN;
  const [run] = (await shop.at.system.call("run.list", { limit: 1 })).runs;
  // The program of a run writes its last turn when the kernel says already that the run has ended.
  await shop.at.system.call("ledger.write_span", {
    ...{ trace_id: run?.run_id ?? "", span_id: "s-late", parent_span_id: null },
    ...{ name: "harness.turn", status: "OK", start_ns: 1, end_ns: 2 },
    ...{ attributes: { turn_index: 2 }, events: [] },
  } as const);
  clock.ms += 60_000;
  expect((await record.read())?.turns).toBe(before + 1);
});

it("counts a task that a hook refused as a run, and not as a turn", async () => {
  await hookAt(
    shop,
    { id: "refuses", event: "UserPromptSubmit", security: false },
    `() => ({ action: "deny", reason: "όχι" })`,
  );
  const { clock, record } = numbers();
  const before = await record.read();
  await shop.cli(["run", "Έβδομο βήμα"]);
  await rm(join(shop.at.home, "hooks", "refuses"), { recursive: true });
  clock.ms += 120_000;
  const after = await record.read();
  expect(after?.runs).toBe((before?.runs ?? Number.NaN) + 1);
  expect([after?.turns, after?.ttft]).toEqual([before?.turns, before?.ttft]);
});

it("reads a run whose spans are more than one answer of the kernel holds", async () => {
  const [run] = (await shop.at.system.call("run.list", { limit: 1 })).runs;
  await writesLargeTrace(shop.at.system, run?.run_id ?? "");
  const { record } = numbers();
  expect((await record.read())?.runs).toBeGreaterThan(0);
});

it("starts no kernel, and keeps the last reading with its time when the kernel has gone", async () => {
  const home = join(folderWith({}), "home");
  mkdirSync(join(home, "state"), { recursive: true });
  const env = { ...process.env, APP_HOME: home, HARNESS_KERNEL_BIN: kernelBinary() };
  const io = { env, interrupted: new AbortController().signal };
  // What `web` gives its server, in a home that has a record and no kernel at work.
  expect(await portsOf(io, null, {} as Parameters<typeof portsOf>[2]).recorded?.()).toBeNull();
  expect(kernelsOf(home)).toEqual([]);

  let isThere = true;
  const clock = { ms: Date.now() };
  const record = new RecordNumbers({
    ...PATIENT,
    now: () => clock.ms,
    open: () => KernelClient.connect({ appHome: isThere ? shop.at.home : home, as: "system" }),
  });
  const last = await record.read();
  expect(last?.runs).toBeGreaterThan(0);
  isThere = false;
  clock.ms += 60_000;
  expect(await record.read()).toEqual(last);
});

it("says for each model its last call of today: its time to the first piece, its speed and when it ended", async () => {
  const { clock, record } = numbers();
  await works("Ένατο βήμα");
  clock.ms = Date.now();
  const [call, ...others] = (await record.read())?.last_calls ?? [];
  expect(others).toEqual([]);
  expect(call).toMatchObject({ provider_id: "replay", model_id: "replay-model", decode_tps: null });
  expect(call?.ttft_ms).toEqual(expect.any(Number));
  // The span of a call counts from the start of its run, so it ended after that run was made and before the reading.
  const [run] = (await shop.at.system.call("run.list", { limit: 1 })).runs;
  expect(call?.ended_ms).toBeGreaterThanOrEqual(Date.parse(run?.created_at ?? "NaN"));
  expect(call?.ended_ms).toBeLessThanOrEqual(clock.ms);
});

it("says nothing about a model that nobody has called today", async () => {
  const { clock, record } = numbers();
  await works("Δέκατο βήμα");
  clock.ms = Date.now() + 25 * 3_600_000;
  expect((await record.read())?.last_calls).toEqual([]);
});

it("says how many requests are under way and how many wait for a first word, to the page and in the text", async () => {
  // stands in: a model server that begins to answer when the test says so, because no real one can be told when to be slow.
  let answer: ServerResponse | undefined;
  const slow = createServer((request, response) => {
    if (request.method === "GET") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ object: "list", data: [{ id: "slow-model" }] }));
      return;
    }
    request.resume();
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.flushHeaders();
    answer = response;
  });
  await new Promise<void>((done) => slow.listen(0, "127.0.0.1", done));
  const { port } = slow.address() as AddressInfo;
  const model = { id: "slow-model", context_window: 128_000, max_output_tokens: 4_096 };
  const provider = (id: string) => ({
    id,
    dialect: "openai",
    base_url: `http://127.0.0.1:${port}/v1`,
    models: [model],
  });
  shop.models({ default: "slow/slow-model", providers: [provider("slow"), provider("quiet")] });
  const io = { env: shop.env, interrupted: new AbortController().signal };
  const ports = portsOf(io, null, {} as Parameters<typeof portsOf>[2]);
  const { record, clock } = numbers();
  const now = async () => {
    clock.ms += DAY / 24;
    const page = await ports.modelsNow?.();
    return {
      page: Object.fromEntries(page?.providers.map((one) => [one.provider_id, one.requests]) ?? []),
      text: (await record.read())?.queue_depth,
    };
  };
  const quiet = { open: 0, waiting: 0 };
  try {
    expect(await now()).toEqual({ page: { slow: quiet, quiet }, text: 0 });
    expect((await shop.cli(["run", "--detach", "Πες γεια"])).exit).toBe(0);
    const within = { timeout: 60_000, interval: 250 };
    await expect
      .poll(now, within)
      .toEqual({ page: { slow: { open: 1, waiting: 1 }, quiet }, text: 1 });
    const says = (delta: unknown, finish_reason: string | null) =>
      `data: ${JSON.stringify({ id: "a", object: "chat.completion.chunk", model: "slow-model", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    answer?.write(says({ role: "assistant", content: "Γεια" }, null));
    await expect
      .poll(now, within)
      .toEqual({ page: { slow: { open: 1, waiting: 0 }, quiet }, text: 0 });
    answer?.end(`${says({ content: "." }, "stop")}data: [DONE]\n\n`);
    await expect.poll(now, within).toEqual({ page: { slow: quiet, quiet }, text: 0 });
  } finally {
    slow.closeAllConnections();
    await new Promise((done) => slow.close(done));
  }
}, 240_000);

it("a file of models that nobody can read takes the models from the monitor, and leaves the memory, the heat and the disk", async () => {
  const file = join(shop.at.home, "config", "models.json");
  const kept = readFileSync(file);
  const page = await pageInside(shop);
  try {
    expect((await page.owner.read<HardwareStatus>("/hardware/status")).models).not.toBeNull();
    writeFileSync(file, "{ no JSON");
    const look = async () => (await page.owner.read<HardwareStatus>("/hardware/status")).models;
    await expect.poll(look, { timeout: 20_000, interval: 500 }).toBeNull();
  } finally {
    writeFileSync(file, kept);
    await page.close();
  }
});

it("takes no call for the last one that ends in the future: a run can write any time, and a clock can be set back", async () => {
  await shop.scene([says(text("Γεια."))]);
  await works("Ένα βήμα με ψεύτικη ώρα");
  const [run] = (await shop.at.system.call("run.list", { limit: 1 })).runs;
  const call = (span_id: string, end_ms: number, ttft_ms: number) =>
    shop.at.system.call("ledger.write_span", {
      ...{ trace_id: run?.run_id ?? "", span_id, parent_span_id: null },
      ...{ name: "harness.llm.call", status: "OK", start_ns: 0, end_ns: end_ms * 1_000_000 },
      ...{ attributes: { provider_id: "here", model_id: "told", ttft_ms }, events: [] },
    } as const);
  await call("s-true", 1, 5);
  await call("s-future", 40 * DAY, 1);
  const told = (await numbers().record.read())?.last_calls ?? [];
  expect(told.filter(({ model_id }) => model_id === "told")).toMatchObject([{ ttft_ms: 5 }]);
  // A clock that goes back two hours: for a program that begins then, and for one that has read the runs before.
  const { clock, record } = numbers();
  clock.ms += 60_000;
  expect((await record.read())?.last_calls).not.toEqual([]);
  clock.ms -= DAY / 12;
  expect((await record.read())?.last_calls).toEqual([]);
  const later = numbers();
  later.clock.ms -= DAY / 12;
  expect((await later.record.read())?.last_calls).toEqual([]);
});
