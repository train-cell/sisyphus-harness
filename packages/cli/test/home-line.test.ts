/**
 * The line before a model server of this computer (plan §7.3 "one active generation at a time"). The kernel, its locks and the program are
 * real. stands in: a server that answers slowly and counts, for a real model.
 */
import { writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as pause } from "node:timers/promises";
import { KernelClient } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  killKernel,
  removeHome,
  startKernel,
} from "../../protocol/test/client/support/real-kernel.ts";
import { kernelHome } from "../../runtime/test/support/kernel-run.ts";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { HomeLine, type OnWait, serverOf } from "../src/team/home-line.ts";
import { startProgram } from "./support/cut-off.ts";
import { Thinking, twoModels } from "./support/two-models.ts";
import { bash, Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

const open: KernelClient[] = [];
afterEach(() => {
  for (const one of open.splice(0)) one.close();
});
const never = new AbortController().signal;

/** Another program of the same home: it has a connection of its own. */
async function program(places = 1, server = "here", onWait?: OnWait, appHome = shop.at.home) {
  const system = await KernelClient.connect({ appHome, as: "system" });
  open.push(system);
  const line = new HomeLine({ system, server, places, ...(onWait && { onWait }) });
  return { system, line };
}
/** Whether it gets a place within this time. */
const isLetIn = (entering: Promise<unknown>, ms: number) =>
  Promise.race([entering.then(() => true), pause(ms, false)]);

describe("the line before a model server of this computer", () => {
  it("lets one request in at a time, whichever program asks", async () => {
    const [one, other] = [await program(), await program()];
    const leave = await one.line.enter(never);
    const waits = other.line.enter(never);
    expect(await isLetIn(waits, 700)).toBe(false);
    leave();
    // Said twice it gives back one place and not two.
    leave();
    const out = await waits;
    expect(
      await isLetIn(
        one.line.enter(AbortSignal.timeout(900)).catch(() => pause(5_000)),
        700,
      ),
    ).toBe(false);
    out();
  });

  it("has as many places as the measurement of the model allows, for each server", async () => {
    const [one, two, three] = [await program(2), await program(2), await program(2)];
    const leaves = [await one.line.enter(never), await two.line.enter(never)];
    const waits = three.line.enter(never);
    expect(await isLetIn(waits, 600)).toBe(false);
    // Another server has a line of its own.
    const elsewhere = await program(1, "there");
    (await elsewhere.line.enter(never))();
    for (const leave of leaves) leave();
    (await waits)();
  });

  it("is the same one for every name of one server", () => {
    const of = (address: string) => serverOf(`http://${address}/v1`);
    expect(new Set(["localhost:8000", "127.0.0.1:8000", "[::1]:8000"].map(of)).size).toBe(1);
    expect(of("127.0.0.1:8000")).not.toBe(of("127.0.0.1:8001"));
    expect(serverOf("http://localhost/v1")).not.toBe(serverOf("https://localhost/v1"));
  });

  it("gives the place of a program that is gone to the next one", async () => {
    const [gone, next] = [await program(), await program()];
    await gone.line.enter(never);
    const waits = next.line.enter(never);
    expect(await isLetIn(waits, 500)).toBe(false);
    gone.system.close();
    (await waits)();
  });

  it("goes on when the kernel was killed and started again while somebody waited", async () => {
    const at = await kernelHome();
    let kernel = at.kernel;
    try {
      const of = () => program(1, "here", undefined, at.home);
      const [one, other] = [await of(), await of()];
      const leave = await one.line.enter(never);
      const waits = other.line.enter(never);
      expect(await isLetIn(waits, 500)).toBe(false);
      await killKernel(kernel);
      kernel = await startKernel(at.home);
      // The request of the first one has died with its kernel, so there is nothing left to wait for.
      const out = await waits;
      leave();
      const again = one.line.enter(never);
      expect(await isLetIn(again, 500)).toBe(false);
      out();
      (await again)();
    } finally {
      for (const client of [at.system, at.owner]) client.close();
      await killKernel(kernel);
      await removeHome(at.home);
    }
  });

  it("takes no place for a run that was stopped while it waited", async () => {
    const [one, other, third] = [await program(), await program(), await program()];
    const leave = await one.line.enter(never);
    const stop = new AbortController();
    const waits = other.line.enter(stop.signal);
    await pause(500);
    stop.abort(new Error("stopped"));
    await expect(waits).rejects.toThrow("stopped");
    leave();
    (await third.line.enter(never))();
  });

  it("says that a request waits, and how long it took, each time that this is more than a moment", async () => {
    const told: (number | null)[] = [];
    const [one, other] = [await program(), await program(1, "here", (ms) => told.push(ms))];
    const waitsFor = async (ms: number) => {
      const leave = await one.line.enter(never);
      const waits = other.line.enter(never);
      await pause(ms);
      leave();
      (await waits)();
    };
    await waitsFor(300);
    expect(told).toEqual([]);
    for (let time = 0; time < 2; time += 1) {
      await waitsFor(2_600);
      expect(told.splice(0)).toEqual([null, expect.toSatisfy((ms: number) => ms >= 2_600)]);
    }
  });

  it("lets nobody pass who asks again and again while another one waits", async () => {
    const [busy, waiting] = [await program(), await program()];
    let leave = await busy.line.enter(never);
    let turns = 0;
    let isIn = false;
    const waits = waiting.line.enter(never).then((out) => {
      isIn = true;
      out();
    });
    // So it stands in the line before the other one asks again.
    await pause(500);
    while (!isIn && turns < 20) {
      leave();
      leave = await busy.line.enter(never);
      turns += 1;
    }
    leave();
    await waits;
    expect(turns).toBeLessThan(3);
  });
});

/** A server that needs a moment for each answer. */
class Slow {
  readonly #server: Server;
  now = 0;
  most = 0;
  asked = 0;

  constructor() {
    this.#server = createServer(async (request, response) => {
      request.resume();
      if (request.url !== "/v1/chat/completions") {
        response.writeHead(404).end();
        return;
      }
      this.asked += 1;
      this.now += 1;
      this.most = Math.max(this.most, this.now);
      await pause(2_500);
      const chunk = (more: object) =>
        `data: ${JSON.stringify({ id: "a", object: "chat.completion.chunk", model: "slow", ...more })}\n\n`;
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(
        chunk({ choices: [{ index: 0, delta: { role: "assistant", content: "Ναι." } }] }),
      );
      response.write(chunk({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }));
      const usage = { prompt_tokens: 9, completion_tokens: 2, total_tokens: 11 };
      this.now -= 1;
      response.end(`${chunk({ choices: [], usage })}data: [DONE]\n\n`);
    });
  }

  async url(): Promise<string> {
    if (!this.#server.listening)
      await new Promise<void>((done) => this.#server.listen(0, "127.0.0.1", done));
    return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}/v1`;
  }

  close(): Promise<void> {
    this.#server.closeAllConnections();
    return new Promise((done) => this.#server.close(() => done()));
  }
}

/** A project whose model answers slowly and counts. */
async function slowModel(): Promise<Slow> {
  // The folder of the project. The model that says this is never asked.
  await shop.scene([says(text("Κανείς δεν με ρώτησε."))]);
  const slow = new Slow();
  const model = { id: "slow", context_window: 64_000, max_output_tokens: 1_024 };
  const provider = { id: "slow", dialect: "openai", base_url: await slow.url(), models: [model] };
  shop.models({ default: "slow/slow", providers: [provider] });
  return slow;
}

it("three tasks at once ask a model of this computer one after the other, and who waits says so", async () => {
  const slow = await slowModel();
  try {
    const said = await Promise.all(
      ["ένα;", "δύο;", "τρία;"].map((goal) => shop.cli(["run", `Τι είναι το ${goal}`])),
    );
    expect(said.map(({ exit }) => exit)).toEqual([0, 0, 0]);
    expect([slow.asked, slow.most]).toEqual([3, 1]);
    const waited = said.filter(({ screen }) => screen.includes("another task asks this model now"));
    expect(waited.length).toBeGreaterThanOrEqual(1);
    // Whoever looks from elsewhere, or later, finds it in the record.
    const { runs } = await shop.at.system.call("run.list", { limit: 500 });
    const ofTurn: { readonly phase?: string; readonly waited_ms?: number }[][] = [];
    for (const { run_id } of runs.filter(({ goal }) => goal.startsWith("Τι είναι το"))) {
      const { events } = await shop.at.system.call("run.events", { run_id, limit: 500 });
      const said = events.map(({ payload }) => payload as { readonly phase?: string });
      ofTurn.push(said.filter(({ phase }) => /^(?:waits_for|has)_turn$/u.test(phase ?? "")));
    }
    const [first] = ofTurn.filter(({ length }) => length > 0);
    expect(ofTurn.filter(({ length }) => length > 0)).toHaveLength(waited.length);
    expect(first?.map(({ phase }) => phase)).toEqual(["waits_for_turn", "has_turn"]);
    expect(first?.[1]?.waited_ms).toBeGreaterThan(1_999);
  } finally {
    await slow.close();
  }
});

it("Ctrl-C ends a task that waits for its turn, and the model never hears of it", async () => {
  const slow = await slowModel();
  try {
    const { line } = await program(1, serverOf(await slow.url()));
    const leave = await line.enter(never);
    const { child, gone } = startProgram(shop, ["run", "Τι περιμένει;"]);
    const runOf = async () =>
      (await shop.at.system.call("run.list", { limit: 500 })).runs.find(
        ({ goal }) => goal === "Τι περιμένει;",
      );
    await expect.poll(async () => (await runOf())?.state, { timeout: 60_000 }).toBe("running");
    await pause(1_000);
    child.kill("SIGINT");
    // The place is not given back before this, so nothing but the stop can end the wait.
    expect(await gone).toBe(130);
    expect([(await runOf())?.state, slow.asked]).toEqual(["cancelled", 0]);
    leave();
    // It has left no place taken.
    (await line.enter(AbortSignal.timeout(5_000)))();
  } finally {
    await slow.close();
  }
});

const phasesOf = async (run_id: string) =>
  (await shop.at.system.call("run.events", { run_id, limit: 500 })).events.map(
    ({ payload }) => (payload as { readonly phase?: string }).phase,
  );
/** The newest task of the person, once it has begun, and the runs below it. */
async function family(goal: string) {
  const { runs } = await shop.at.system.call("run.list", { limit: 500 });
  const lead = runs.find((run) => run.goal === goal);
  const below = runs.filter(({ parent_run_id }) => parent_run_id === lead?.run_id);
  return { lead, below: lead === undefined ? [] : below };
}
const untilItWaits = (goal: string) =>
  expect
    .poll(async () => phasesOf((await family(goal)).lead?.run_id ?? ""), { timeout: 60_000 })
    .toContain("waits_for_turn");

it("a review in the place of the person has all of its time from its turn on", async () => {
  expect((await shop.cli(["flags", "set", "trust.auto_review", "on"])).exit).toBe(0);
  const yes = JSON.stringify({ decision: "allow", reason: "Συνηθισμένο βήμα" });
  const { large } = await twoModels(
    shop,
    [bash("sh φτιάξε.sh"), says(text("Έτοιμο."))],
    [says(text(yes))],
    { routing: { reviewer: "large/replay-model" } },
  );
  writeFileSync(shop.inProject("φτιάξε.sh"), "echo έγινε > νέο.txt\n");
  const leave = await (await program(1, serverOf(large.url))).line.enter(never);
  const goal = "Φτιάξε το νέο αρχείο";
  const going = shop.cli(["run", goal, "--mode", "accept-edits", "--check", "true"]);
  await untilItWaits(goal);
  // The limit of a review counts from the beginning of its run.
  expect((await family(goal)).below).toEqual([]);
  leave();
  const ran = await going;
  expect(ran.exit, ran.screen).toBe(0);
  expect((await family(goal)).below).toMatchObject([{ state: "succeeded" }]);
});

it("whoever follows a task hears that a helper of it waits", async () => {
  expect((await shop.cli(["flags", "set", "tools.helper", "on"])).exit).toBe(0);
  const time = new Thinking();
  const asks = calls(
    text("Ρωτώ.", 1),
    call("h1", "helper"),
    args({ question: "Τι λέει το a.txt;" }),
  );
  const server = await shop.scene([asks, says(text("Λέει ένα.")), says(text("Έτοιμο."))], {
    sleep: time.sleep,
  });
  const goal = "Ρώτα κάποιον";
  const going = shop.cli(["run", goal, "--mode", "accept-edits"]);
  await expect.poll(() => server.player.requests.length, { timeout: 60_000 }).toBe(1);
  // Another program comes behind the first request of the task, and before the helper.
  const entering = (await program(1, serverOf(server.url))).line.enter(never);
  await pause(500);
  time.goOn();
  const leave = await entering;
  await untilItWaits(goal);
  leave();
  const ran = await going;
  expect(ran.exit, ran.screen).toBe(0);
  expect(ran.screen).toMatch(/^· .+: another task asks this model now/mu);
});
