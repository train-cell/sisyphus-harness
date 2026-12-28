/** `--effort`, `/effort` and the effort of the profile: what really goes to the model (plan §8.1, H8). Real program, kernel and runs. */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ModelFacts } from "@harness/router";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { carefulProfile } from "../../router/src/profiles/careful.ts";
import {
  closeRawServers,
  openaiSse,
  piece,
  type RawServer,
  rawServer,
} from "../../runtime/test/support/raw-server.ts";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { modelsIn } from "../src/models/settings.ts";
import { cutOff } from "./support/cut-off.ts";
import { Workshop } from "./support/workshop.ts";
import { Opened, until } from "./tui/support/desk.ts";

let shop: Workshop;
const open: Opened[] = [];
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(async () => {
  for (const { desk, kernel } of open.splice(0)) {
    await desk.close(5_000);
    await kernel.close();
  }
  await closeReplays();
  await closeRawServers();
});
afterAll(() => shop.close());

const USE = { prompt_tokens: 5_000, completion_tokens: 20, total_tokens: 5_020 };
const DONE = openaiSse([{ content: "έτοιμο" }], "stop", USE);
const LIST = JSON.stringify({
  object: "list",
  data: [{ id: "thinker" }, { id: "plain" }, { id: "calm" }],
});

/** A server that says the same each time, and keeps the bodies. */
async function thinker(
  more: object = {},
  answers: readonly string[] = [DONE],
  beside: readonly object[] = [],
): Promise<RawServer> {
  await shop.scene([says(text("—"))]);
  let given = 0;
  const json = { "content-type": "application/json" };
  const server = await rawServer(({ url }) => {
    if (url.endsWith("/chat/completions"))
      return { body: answers[Math.min(given++, answers.length - 1)] ?? DONE };
    // It is asked too whether it is a server of another kind.
    return url.endsWith("/v1/models")
      ? { headers: json, body: LIST }
      : { status: 404, headers: json, body: "{}" };
  });
  const model = { id: "thinker", context_window: 128_000, max_output_tokens: 4_096, ...more };
  const provider = {
    ...{ id: "far", dialect: "openai", base_url: `${server.url}/v1` },
    models: [model, ...beside],
  };
  shop.models({ default: "far/thinker", providers: [provider] });
  return server;
}

type Body = { readonly reasoning_effort?: string; readonly max_tokens?: number };
const sent = (server: RawServer): Body[] =>
  server.seen.filter(({ body }) => body !== "").map(({ body }) => JSON.parse(body) as Body);
const efforts = (server: RawServer) => sent(server).map((body) => body.reasoning_effort);
const NOW = "2026-12-28T08:00:00.000Z";
/** The model as its last run has named it. */
async function exact() {
  const { setup } = (await shop.cli(["inspect", "last", "--json"])).json() as {
    setup: { model_version: string };
  };
  return { model_id: "thinker", model_version: setup.model_version };
}
const THREE = { efforts: ["low", "medium", "high"] };

describe("the effort of a task", () => {
  it("is the one of the profile for this kind of task, when the model takes one", async () => {
    const server = await thinker(THREE);
    expect((await shop.cli(["run", "--mode", "plan", "Τι κάνει το a.txt;"])).exit).toBe(0);
    expect(efforts(server)).toEqual(["medium"]);
    // The owner has written a profile for exactly this model, with another effort for each kind of task.
    const { model_id, model_version } = await exact();
    const profile = carefulProfile({ model_id, version: model_version } as ModelFacts, NOW);
    const { settings } = profile;
    const effort = { ...settings.effort, question: "low", bug_fix: "high" };
    mkdirSync(join(shop.at.home, "profiles"), { recursive: true });
    const place = join(shop.at.home, "profiles", "thinker.json");
    writeFileSync(place, JSON.stringify({ ...profile, settings: { ...settings, effort } }));
    try {
      await shop.cli(["run", "--mode", "plan", "Τι κάνει το a.txt;"]);
      await shop.cli(["run", "--mode", "ask", "--no-check", "Διόρθωσε το λάθος στο a.txt"]);
      expect(efforts(server).slice(1)).toEqual(["low", "high"]);
    } finally {
      rmSync(place);
    }
  });

  it("is the one that the person has said, also for the worker that goes on, and the record says it", async () => {
    // A command that nobody knows asks first, and the program is killed while it waits.
    const touch = JSON.stringify({ command: "touch γ.txt" });
    const call = openaiSse([piece(0, "c1", "bash", touch)], "tool_calls", USE);
    const server = await thinker(THREE, [call, DONE]);
    const run_id = await cutOff(shop, "Φτιάξε το γ.txt", undefined, ["--effort", "high"]);
    const done = await shop.cli(["resume", run_id]);
    expect(done.err).not.toContain("unknown");
    expect(efforts(server)).toEqual(["high", "high"]);
    const { out } = await shop.cli(["inspect", run_id]);
    expect(out).toMatch(/model far\/thinker · effort high/u);
  }, 60_000);

  it("is the nearest that the model takes, and says so", async () => {
    const server = await thinker(THREE);
    const said = await shop.cli(["run", "--mode", "plan", "--effort", "max", "Τι κάνει;"]);
    expect(said.exit).toBe(0);
    expect(said.err).toContain("far/thinker takes low, medium, high, so it works with high");
    expect(efforts(server)).toEqual(["high"]);
  });

  it("is refused for a model of which nobody has said that it takes one, with the way out", async () => {
    const server = await thinker();
    const said = await shop.cli(["run", "--mode", "plan", "--effort", "high", "Τι κάνει;"]);
    expect(said.exit).toBe(2);
    expect(said.err).toContain("models add far thinker --efforts low,medium,high");
    expect(sent(server)).toEqual([]);
    const plain = await shop.cli(["run", "--mode", "plan", "Τι κάνει;"]);
    expect(plain.exit).toBe(0);
    expect(efforts(server)).toEqual([undefined]);
    const wrong = await shop.cli(["run", "--effort", "much", "Τι κάνει;"]);
    expect(wrong.exit).toBe(2);
    expect(wrong.err).toContain('--effort is low, medium, high, xhigh, max, not "much"');
  });

  it("goes to each agent of a team, also to the one that judges", async () => {
    await shop.cli(["flags", "set", "orchestration.parallel", "on"]);
    const server = await thinker(THREE);
    const parts = ["--part", "one: write one/x.txt", "--part", "two: write two/x.txt"];
    const words = ["Γράψε δύο", "-m", "accept-edits", "--effort", "high", ...parts];
    const ran = await shop.cli(["run", ...words]);
    await shop.cli(["flags", "set", "orchestration.parallel", "off"]);
    expect(ran.err).not.toContain("ERR_USAGE");
    const said = efforts(server);
    expect(said.length).toBeGreaterThanOrEqual(2);
    expect(new Set(said)).toEqual(new Set(["high"]));
  });

  it("lets a model that thinks answer as long as its owner says, where nobody has measured it", async () => {
    const server = await thinker({ ...THREE, max_output_tokens: 32_000 });
    expect((await shop.cli(["run", "--mode", "plan", "Τι κάνει;"])).exit).toBe(0);
    expect(sent(server)[0]?.max_tokens).toBe(32_000);
  });
});

describe("what a model takes", () => {
  const file = (dialect: string, given: unknown) =>
    JSON.stringify({
      default: null,
      providers: [
        {
          ...{ id: "p", dialect, base_url: "http://127.0.0.1:1/v1", secret: null },
          models: [{ id: "m", efforts: given }],
        },
      ],
    });

  it("is a list of known levels", () => {
    const of = (dialect: string, given: unknown) =>
      modelsIn(file(dialect, given)).providers[0]?.models[0]?.efforts;
    expect(of("openai", undefined)).toBeNull();
    expect(of("openai", ["none", "low"])).toEqual(["none", "low"]);
    expect(of("anthropic", ["low", "max"])).toEqual(["low", "max"]);
    for (const given of ["high", [], ["much"], ["low", "low"], [1]])
      expect(() => of("openai", given), JSON.stringify(given)).toThrow(/efforts/u);
    // No model of that form takes it as a level. Whoever does not want it to think leaves the member away.
    expect(() => of("anthropic", ["none"])).toThrow(/efforts/u);
  });

  it("is written by `models add`, which keeps what it is not told", async () => {
    await thinker();
    const set = () =>
      modelsIn(readFileSync(join(shop.at.home, "config", "models.json"), "utf8")).providers[0]
        ?.models[0];
    const add = (...words: string[]) => shop.cli(["models", "add", "far", "thinker", ...words]);
    expect((await add("--efforts", "low,high")).exit).toBe(0);
    expect(set()).toMatchObject({ efforts: ["low", "high"], context_window: 128_000 });
    expect((await add("--answer", "9000")).exit).toBe(0);
    expect(set()).toMatchObject({ efforts: ["low", "high"], max_output_tokens: 9_000 });
    const wrong = await add("--efforts", "low,much");
    expect(wrong.exit).toBe(2);
    expect(wrong.err).toContain("--efforts is a list of none, low, medium, high, xhigh, max");
    const claude = ["models", "add", "anthropic", "m", "--efforts"];
    const none = await shop.cli([...claude, "none,low"]);
    expect(none.exit).toBe(2);
    expect(none.err).toContain("--efforts is a list of low, medium, high, xhigh, max");
  });
});

describe("a model of which nobody has said how much it reads", () => {
  it("is told once in a conversation, with the way to say it", async () => {
    await thinker({ context_window: null });
    const way = "models add far thinker --window N";
    const first = await shop.cli(["run", "--mode", "plan", "Τι κάνει;"]);
    expect(first.err.replace(/\s+/gu, " ")).toContain(way);
    const next = await shop.cli(["run", "--continue", "Και τώρα;"]);
    expect(next.exit, next.err).toBe(0);
    expect(next.err).not.toContain("nobody has said how much");
  });
});

describe("/effort and /model in the interface", () => {
  const ended = (one: Opened, count: number) =>
    until(() => one.desk.task === null && one.of("receipt").length === count);

  it("say what a change costs before the next task, and the next task works with it", async () => {
    const server = await thinker(THREE);
    const one = new Opened(shop);
    open.push(one);
    await one.desk.open();
    await one.desk.submit("/effort");
    expect(one.lines.at(-1)).toContain("medium");
    await one.desk.submit("Τι κάνει το a.txt;");
    await ended(one, 1);
    await one.desk.submit("/effort high");
    expect(one.lines.at(-1)).toContain("high");
    // What the server has read already it reads again. This one is on this computer.
    expect(one.lines.at(-1)).toMatch(
      /This changes the effort\. Up to 5020 tokens are read again\. That costs time and no money\./u,
    );
    await one.desk.submit("Και τώρα;");
    await ended(one, 2);
    expect(efforts(server)).toEqual(["medium", "high"]);
    await one.desk.submit("/effort much");
    expect(one.lines.at(-1)).toContain("low, medium, high");
    expect(one.desk.choices.effort).toBe("high");
    await one.desk.submit("/effort auto");
    await one.desk.submit("Και τώρα;");
    await ended(one, 3);
    expect(efforts(server).at(-1)).toBe("medium");
  });

  it("begins a conversation with the effort that was chosen before, and costs nothing then", async () => {
    const server = await thinker(THREE);
    const one = new Opened(shop);
    open.push(one);
    await one.desk.open();
    await one.desk.submit("/effort low");
    expect(one.lines.at(-1)).toContain("with the effort low");
    // The server has read nothing yet, so there is nothing to say about reading.
    expect(one.lines.at(-1)).not.toMatch(/reads|read again/u);
    await one.desk.submit("Τι κάνει το a.txt;");
    await ended(one, 1);
    expect(efforts(server)).toEqual(["low"]);
  });

  it("a message that waited is done with the effort that is chosen when it begins", async () => {
    const touch = JSON.stringify({ command: "touch δ.txt" });
    const call = openaiSse([piece(0, "c1", "bash", touch)], "tool_calls", USE);
    const server = await thinker(THREE, [call, DONE]);
    const one = new Opened(shop);
    open.push(one);
    await one.desk.open();
    const task = one.desk.submit("Φτιάξε το δ.txt");
    await one.asks();
    await one.desk.queue("Και τώρα;");
    await one.desk.submit("/effort low");
    one.answers(true);
    await task;
    expect(one.of("receipt")).toHaveLength(2);
    // The task at work keeps what it began with.
    expect(efforts(server)).toEqual(["medium", "medium", "low"]);
  });

  it("another model costs the same reading, and is told only an effort that it takes", async () => {
    const calm = { id: "calm", context_window: 128_000, efforts: ["low"] };
    const server = await thinker(THREE, [DONE], [{ id: "plain", context_window: 128_000 }, calm]);
    const one = new Opened(shop);
    open.push(one);
    await one.desk.open();
    await one.desk.submit("/effort high");
    await one.desk.submit("Τι κάνει το a.txt;");
    await ended(one, 1);
    await one.desk.submit("/model far/calm");
    expect(one.lines.at(-1)).toContain(
      "It works with the effort low, because it does not take high",
    );
    await one.desk.submit("/model far/plain");
    expect(one.lines.at(-1)).toContain("nobody has said that it takes high");
    expect(one.lines.at(-1)).toMatch(/This changes the model\. Up to 5020 tokens are read again/u);
    await one.desk.submit("Και τώρα;");
    await ended(one, 2);
    expect(efforts(server)).toEqual(["high", undefined]);
  });

  it("tells that a model takes none, and how to say that it does", async () => {
    await thinker();
    const one = new Opened(shop);
    open.push(one);
    await one.desk.open();
    await one.desk.submit("/effort high");
    expect(one.lines.at(-1)).toContain("--efforts");
    expect(one.desk.choices.effort).toBeUndefined();
  });
});
