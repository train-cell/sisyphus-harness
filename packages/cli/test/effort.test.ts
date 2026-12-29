/** `--effort`, `/effort` and the effort of the profile: what really goes to the model (plan §8.1, H8). Real program, kernel and runs. */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ModelFacts } from "@harness/router";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { carefulProfile } from "../../router/src/profiles/careful.ts";
import { claudeAnswers, type Step, thinkingIn } from "../../runtime/test/support/claude-server.ts";
import {
  closeRawServers,
  openaiSse,
  piece,
  type RawServer,
  rawServer,
} from "../../runtime/test/support/raw-server.ts";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { modelsIn } from "../src/models/settings.ts";
import { aboutAnswer } from "../src/work/reply.ts";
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

type Body = {
  readonly model: string;
  readonly reasoning_effort?: string;
  readonly max_tokens?: number;
};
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
      // The words of the model in the mark of a message say nothing about its kind.
      await shop.cli(["run", "--mode", "ask", aboutAnswer("Και το a.txt;", "Fixed the bug.", 1)]);
      expect(efforts(server).slice(1)).toEqual(["low", "high", "low"]);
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
    // The record says the level that was taken, and not the one that was asked for.
    const [{ run_id } = { run_id: "" }] = (await shop.at.system.call("run.list", { limit: 1 }))
      .runs;
    const { out } = await shop.cli(["inspect", run_id]);
    expect(out).toMatch(/model far\/thinker · effort high/u);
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

  it("goes to each agent of a team", async () => {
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

  it("becomes for whoever plans and looks at the change a level that their own model takes", async () => {
    await shop.cli(["flags", "set", "orchestration.planned", "on"]);
    const calm = { id: "calm", context_window: 128_000, efforts: ["low"] };
    const write = JSON.stringify({ path: "δ.txt", text: "σωστό\n" });
    const good = 'Το διάβασα.\n{"verdict": "good", "findings": []}';
    const server = await thinker(
      THREE,
      [
        openaiSse([{ content: "Γράψε στο δ.txt τη λέξη." }], "stop", USE),
        openaiSse([piece(0, "c1", "write", write)], "tool_calls", USE),
        DONE,
        openaiSse([{ content: good }], "stop", USE),
      ],
      [calm],
    );
    const words = ["-m", "accept-edits", "--effort", "high", "--check", "true"];
    const ran = await shop.cli([
      ...["run", "Γράψε σωστό στο δ.txt", ...words],
      ...["--plan-first", "--planner", "far/calm"],
    ]);
    await shop.cli(["flags", "set", "orchestration.planned", "off"]);
    expect(ran.exit, ran.err).toBe(0);
    expect(sent(server).map(({ model, reasoning_effort }) => [model, reasoning_effort])).toEqual([
      ["calm", "low"],
      ["thinker", "high"],
      ["thinker", "high"],
      ["calm", "low"],
    ]);
  });

  it("is one that the new model takes when another one goes on, and the record of that run says which", async () => {
    const calm = { id: "calm", context_window: 128_000, efforts: ["low"] };
    const plain = { id: "plain", context_window: 128_000 };
    const touch = JSON.stringify({ command: "touch ε.txt" });
    const call = openaiSse([piece(0, "c1", "bash", touch)], "tool_calls", USE);
    for (const [name, level] of [
      ["calm", "low"],
      ["plain", undefined],
    ] as const) {
      const server = await thinker(THREE, [call, DONE], [calm, plain]);
      const run_id = await cutOff(shop, "Φτιάξε το ε.txt", undefined, ["--effort", "high"]);
      const done = await shop.cli(["resume", run_id, "--model", `far/${name}`]);
      expect(done.exit, done.err).toBe(0);
      const all = sent(server).map((body) => [body.model, body.reasoning_effort]);
      expect(all).toEqual([
        ["thinker", "high"],
        [name, level],
      ]);
      const { out } = await shop.cli(["inspect", run_id]);
      expect(out).toContain(
        `model far/${name}${level === undefined ? "\n" : ` · effort ${level}`}`,
      );
    }
  }, 60_000);

  it("stays the one of a team when its program was killed and another one goes on", async () => {
    await shop.cli(["flags", "set", "orchestration.parallel", "on"]);
    const touch = JSON.stringify({ command: "touch γ.txt" });
    const call = openaiSse([piece(0, "c1", "bash", touch)], "tool_calls", USE);
    const server = await thinker(THREE, [call, call, DONE]);
    const parts = ["--part", "one: write one/x.txt", "--part", "two: write two/x.txt"];
    const words = ["--mode", "accept-edits", "--effort", "max", ...parts];
    const run_id = await cutOff(shop, "Γράψε δύο", undefined, words);
    const before = efforts(server).length;
    await shop.cli(["resume", run_id]);
    await shop.cli(["flags", "set", "orchestration.parallel", "off"]);
    expect(efforts(server).length).toBeGreaterThan(before);
    expect(new Set(efforts(server))).toEqual(new Set(["high"]));
  }, 60_000);

  it("is the least one for the review that answers a question about a command, and never a silent none", async () => {
    await shop.cli(["flags", "set", "trust.auto_review", "on"]);
    const command = JSON.stringify({ command: "sh φτιάξε.sh" });
    const yes = JSON.stringify({ decision: "allow", reason: "Συνηθισμένο βήμα" });
    const server = await thinker({ efforts: ["none", "low", "medium", "high"] }, [
      openaiSse([piece(0, "c1", "bash", command)], "tool_calls", USE),
      openaiSse([{ content: yes }], "stop", USE),
      DONE,
    ]);
    writeFileSync(shop.inProject("φτιάξε.sh"), "true\n");
    const words = ["Φτιάξε το", "-m", "accept-edits", "--no-check", "--effort", "high"];
    const ran = await shop.cli(["run", ...words]);
    await shop.cli(["flags", "set", "trust.auto_review", "off"]);
    expect(ran.exit, ran.err).toBe(0);
    expect(efforts(server)).toEqual(["high", "low", "high"]);
  });

  it("lets a model that thinks answer as long as its owner says, where nobody has measured it", async () => {
    const server = await thinker({ ...THREE, max_output_tokens: 32_000 });
    expect((await shop.cli(["run", "--mode", "plan", "Τι κάνει;"])).exit).toBe(0);
    expect(sent(server)[0]?.max_tokens).toBe(32_000);
  });

  it("is told before the run with what so long an answer can cost", async () => {
    const price = { input_per_mtok: 1, cached_input_per_mtok: 1, output_per_mtok: 20 };
    const long = { max_output_tokens: 32_000, price: { ...price, as_of: "2026-12-28" } };
    const said = async (more: object) => {
      await thinker({ ...long, ...more });
      const { err } = await shop.cli(["run", "--mode", "plan", "Τι κάνει;"]);
      return Number(/The first request can cost \$([\d.]+)\./u.exec(err)?.[1]);
    };
    shop.limits({ day: { max_cost_usd: 1_000 } });
    const [thinks, plain] = [await said(THREE), await said({})];
    expect(thinks - plain).toBeCloseTo(((32_000 - 8_192) * 20) / 1_000_000, 3);
    // It never costs more than the run may.
    expect(await said({ ...THREE, max_output_tokens: 60_000 })).toBe(1);
    shop.limits({});
  });

  // Its requests are what they were before anybody spoke of an effort, and so is the money that is kept for each of them.
  it("asks a model of which nobody has said that it takes one for no longer answer than before", async () => {
    const server = await thinker({ max_output_tokens: 32_000 });
    expect((await shop.cli(["run", "--mode", "plan", "Τι κάνει;"])).exit).toBe(0);
    expect(sent(server)[0]?.max_tokens).toBe(8_192);
  });

  it("goes to a model in the form of Anthropic through the kernel, and its signed thinking comes back to it", async () => {
    const readA = (id: string): Step => ({ call: id, name: "read", input: { path: "a.txt" } });
    await shop.scene([says(text("—"))]);
    const steps = [readA("c1"), readA("c2"), { say: "έτοιμο" }];
    const answers = claudeAnswers(steps, { changedOnTheWay: true });
    const server = await rawServer((asked) =>
      asked.url.startsWith("/v1/messages")
        ? answers(asked)
        : { headers: { "content-type": "application/json" }, body: '{"data":[{"id":"claude"}]}' },
    );
    const model = { id: "claude", context_window: 128_000, efforts: ["low", "high"] };
    const provider = { id: "near", dialect: "anthropic", base_url: server.url, models: [model] };
    shop.models({ default: "near/claude", providers: [provider] });
    expect((await shop.cli(["run", "--effort", "max", "Διάβασε το a.txt"])).exit).toBe(0);
    const asked = server.seen.filter(({ url }) => url.startsWith("/v1/messages"));
    // The second one was refused, because somebody on the way had changed it, and went out once more without the thinking.
    expect(asked.map((one) => thinkingIn(one).length)).toEqual([0, 1, 0, 1]);
    for (const { body } of asked)
      expect(JSON.parse(body)).toMatchObject({ output_config: { effort: "high" } });
    expect((await shop.cli(["inspect", "last"])).out).toContain("asked again: thinking not taken");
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

  it("is written by models add, which keeps what it is not told", async () => {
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
    // The same level said again changes nothing, so it says no cost either.
    await one.desk.submit("/effort high");
    expect(one.lines.at(-1)).toContain("Nothing changes");
    expect(one.lines.at(-1)).not.toContain("read again");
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

  it("say in one language what they do, also when the model takes only a lower level", async () => {
    const calm = { id: "calm", context_window: 128_000, efforts: ["low"] };
    await thinker(THREE, [DONE], [calm]);
    const said = async (language: string) => {
      const env = { ...shop.env, LANG: language };
      const one = new Opened({ env, root: shop.root } as unknown as Workshop);
      open.push(one);
      await one.desk.open();
      await one.desk.submit("Τι κάνει το a.txt;");
      await ended(one, 1);
      const lines: string[] = [];
      for (const words of [
        "/effort max",
        "/effort",
        "/effort auto",
        "/effort high",
        "/model far/calm",
      ]) {
        await one.desk.submit(words);
        lines.push(one.lines.at(-1) ?? "");
      }
      return lines;
    };
    const english = await said("en_US.UTF-8");
    expect(english[0]).toContain(
      "the next tasks here are done with the effort high, because far/thinker does not take max. This",
    );
    expect(english[1]).toContain("far/thinker takes low, medium, high: now max");
    for (const line of english) expect(line).not.toMatch(/\p{Script=Greek}/u);
    for (const line of await said("el_GR.UTF-8")) {
      expect(line).toMatch(/\p{Script=Greek}/u);
      // Names, levels and commands stay as they are typed.
      const rest = line.replace(/^note: |far\/\w+|\/models use|low|medium|high|max|tokens/gu, "");
      expect(rest).not.toMatch(/[a-z]{3}/u);
    }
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
