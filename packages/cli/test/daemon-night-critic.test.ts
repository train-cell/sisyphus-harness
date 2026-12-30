/**
 * The critic that a night asks (plan §10.3, §10.5): the command that the lasting program gives to the engine has to be one that the command line
 * takes, for each amount of the owner, and the engine has to hear how many dollars one question to it may cost. Real kernel, real command line.
 * stands in: the server of the models, which is outside of us. It says who it is, as Ollama does, and it is asked for no answer here.
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { handsOf } from "../src/daemon/night-hands.ts";
import { nightLines } from "../src/daemon/night-lines.ts";
import { readNight } from "../src/daemon/night-record.ts";
import { PROGRAM } from "../src/daemon/spawn.ts";
import { Workshop } from "./support/workshop.ts";

const ROOT = resolve(import.meta.dirname, "../../..");
const DIGEST = "b".repeat(64);
const PRICE = { input_per_mtok: 3, cached_input_per_mtok: 0.3, output_per_mtok: 15 };
const NO_PRICE = { input_per_mtok: 0, cached_input_per_mtok: 0, output_per_mtok: 0 };

let shop: Workshop;
let server: Server;
let answers: number;
/** Where the server hands its work on to, as Ollama says it, and where it sends whoever asks for an answer. */
let remote: string | null;
let elsewhere: string | null;
/** With what it answers whoever asks for an answer, when it is broken. */
let refuses: number | null;

beforeAll(async () => {
  const details = { quantization_level: "Q4_K_M" };
  const one = { name: "judge", model: "judge", digest: DIGEST, details };
  // A second one beside it, which always works here.
  const near = { ...one, name: "near", model: "near" };
  const known: Readonly<Record<string, unknown>> = {
    "/v1/models": { data: ["judge", "near"].map((id) => ({ id, object: "model" })) },
    "/api/tags": { models: [one, near] },
    "/api/show": { model_info: {} },
  };
  server = createServer((request, response) => {
    request.resume();
    if (request.url === "/v1/chat/completions") {
      answers += 1;
      if (refuses !== null) {
        response.writeHead(refuses, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: "out of memory" } }));
        return;
      }
      if (elsewhere !== null) {
        response.writeHead(307, { location: `${elsewhere}/v1/chat/completions` });
        response.end();
        return;
      }
    }
    if (request.url === "/api/tags" && remote !== null) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({ models: [{ ...one, remote_model: "judge", remote_host: remote }, near] }),
      );
      return;
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(known[request.url ?? ""] ?? {}));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
});
beforeEach(async () => {
  answers = 0;
  remote = null;
  elsewhere = null;
  refuses = null;
  shop = await Workshop.open();
  measured("judge");
});
afterEach(() => shop.close());

const measured = (model: string) =>
  execFileSync(
    join(ROOT, ".venv/bin/python"),
    [
      ...["-m", "tests.harness_evolve.night.home", shop.at.home],
      ...["measured", "here", model, DIGEST, "Q4_K_M"],
    ],
    { cwd: join(ROOT, "python"), stdio: ["ignore", "ignore", "inherit"] },
  );
const address = () => `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
const withPrice = (price: object | null) => {
  const known = price === null ? {} : { price: { ...price, as_of: "2026-12-01" } };
  const model = { id: "judge", context_window: 128_000, ...known };
  const provider = { id: "here", dialect: "openai", base_url: address(), models: [model] };
  shop.models({ default: "here/judge", providers: [provider] });
};
const allows = async (dollars: string) => {
  const said = await shop.cli(["flags", "set", "trust.night_dollars", dollars]);
  expect(said.exit, said.err).toBe(0);
};
const criticNow = async () => {
  const { hands, without } = await handsOf({
    ...{ appHome: shop.at.home, system: shop.at.system },
    signal: new AbortController().signal,
  });
  expect(without).toEqual([]);
  return hands[0]?.critic ?? expect.unreachable("there is a critic");
};
/** The words of the command as the engine starts it. Nobody knows this change, so the kernel is the first who says no. */
const asks = async (command: readonly string[]) => {
  expect(command[1]).toBe(PROGRAM);
  return shop.cli([...command.slice(2), "cand-unknown", "plan-unknown"]);
};

it("a server that answers and does not have the model is no server that has to be started", async () => {
  withPrice(null);
  const file = JSON.parse(readFileSync(join(shop.at.home, "config/models.json"), "utf8"));
  file.default = null;
  file.providers[0].models = [{ id: "gone", context_window: 128_000 }];
  shop.models(file);
  const { without } = await handsOf({
    ...{ appHome: shop.at.home, system: shop.at.system },
    signal: new AbortController().signal,
  });
  expect(without).toEqual([{ code: "not_there", model: "here/gone" }]);
});

it("a step is shown with what its critic can have cost, and one that failed with its own words", () => {
  const step = { about: "cand-1", artifact_id: "context.x", began_utc: "", seconds: 60 };
  const record = {
    ...{ format: "night/1", night: "2026-12-27", began_utc: "", ended_utc: "", code: "undecided" },
    said: { en: "One change was tried.", el: "Δοκιμάστηκε μία αλλαγή." },
    steps: [
      { ...step, what: "prove", result: "defer", cost_usd: 2.5, critic_most_usd: 0.3 },
      { ...step, what: "prove", result: "failed", why: "ERR_CASE", cost_usd: 0 },
    ],
  };
  mkdirSync(join(shop.at.home, "evals/nights"), { recursive: true });
  writeFileSync(join(shop.at.home, "evals/nights/2026-12-27.json"), JSON.stringify(record));
  const seen = readNight(shop.at.home, "2026-12-27") ?? expect.unreachable("it reads");
  const [, paid, failed] = nightLines(seen, "en");
  expect(paid).toContain("$2.80");
  expect(failed).toContain("proof (context.x): cannot go on, ERR_CASE");
  expect(nightLines(seen, "el")[2]).toContain("δεν μπορεί να συνεχίσει, ERR_CASE");
});

describe("the critic of a night", () => {
  // 5 % of 3 dollars are 0.15000000000000002 for this kind of number, and 5 % of 0.45 have five digits.
  it.each([
    ["20", 1],
    ["3", 0.15],
    ["7", 0.35],
    ["0.45", 0.0225],
    ["0.333", 0.0166],
  ])(
    "that costs money is asked within its part of %s dollars, and the engine hears it",
    async (dollars, most) => {
      withPrice(PRICE);
      await allows(dollars);
      const { command, most_usd } = await criticNow();
      const said = await asks(command);
      expect(said.screen).toContain("ERR_NOT_FOUND");
      expect(most_usd).toBe(most);
      expect(answers).toBe(0);
    },
  );

  it.each([
    ["without a price", null],
    ["with a price of zero", NO_PRICE],
  ])("on this computer %s needs no yes", async (_, price) => {
    withPrice(price);
    const { command, most_usd } = await criticNow();
    const said = await asks(command);
    expect(said.screen).toContain("ERR_NOT_FOUND");
    expect(most_usd).toBeNull();
    expect(answers).toBe(0);
  });

  it("has the other measured models behind it, each with the place where it works", async () => {
    measured("near");
    const models = [
      { id: "judge", context_window: 128_000, price: { ...PRICE, as_of: "2026-12-01" } },
      { id: "near", context_window: 128_000 },
    ];
    const provider = { id: "here", dialect: "openai", base_url: address(), models };
    shop.models({ default: "here/judge", providers: [provider] });
    remote = "https://far.invalid";
    await allows("20");
    const { hands } = await handsOf({
      ...{ appHome: shop.at.home, system: shop.at.system },
      signal: new AbortController().signal,
    });
    const judged = hands.map(({ model, critic, judges }) => [
      model,
      ...[critic, ...judges].map((one) => [one.model, one.is_here, one.most_usd]),
    ]);
    const [far, near] = [
      ["here/judge", false, 1],
      ["here/near", true, null],
    ];
    // Another one comes before the model that has done the work itself.
    expect(judged).toEqual([
      ["here/judge", near, far],
      ["here/near", far, near],
    ]);
    expect(answers).toBe(0);
  });
});

describe("a model that is not where it was", () => {
  const hands = () =>
    handsOf({
      ...{ appHome: shop.at.home, system: shop.at.system },
      signal: new AbortController().signal,
    });
  /** One attempt, as the Arena starts it: an empty home and a folder with one version of a part, which says nothing here. */
  const attempt = async (command: readonly string[]) => {
    const folder = mkdtempSync(join(tmpdir(), "nm-"));
    const [home, work, part] = ["run/attempt/app_home", "run/attempt/work", "part"].map((one) => {
      mkdirSync(join(folder, one), { recursive: true, mode: 0o700 });
      return join(folder, one);
    }) as [string, string, string];
    try {
      const [program = "", ...words] = command.map((word) => word.replace("{part}", part));
      const child = spawn(program, words, {
        cwd: work,
        env: { PATH: "/usr/bin:/bin", HOME: folder, TMPDIR: tmpdir(), APP_HOME: home },
      });
      let [out, err] = ["", ""];
      child.stdout.on("data", (piece) => {
        out += piece;
      });
      child.stderr.on("data", (piece) => {
        err += piece;
      });
      child.stdin.end("Τι κάνει το έργο;");
      const exit = await new Promise<number | null>((done) => child.once("close", done));
      return { exit, out, err };
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  };

  it("and is handed on to another computer is asked by nobody: not by the night, not by an attempt, not as the critic", async () => {
    withPrice(null);
    const before = (await hands()).hands[0] ?? expect.unreachable("it is here");
    expect(before.arm).toMatchObject({ local: true });

    // The look was at the beginning of the night, and hours later the same name stands for a model somewhere else.
    remote = "https://far.invalid";
    const done = await attempt(before.arm.command as string[]);
    expect(done.exit, done.out).not.toBe(0);
    expect(done.err).toContain("does not work on this computer");
    const asked = await asks(before.critic.command);
    expect(asked.screen).toContain("Say yes to it with --yes");
    expect(await hands()).toEqual({
      hands: [],
      without: [{ code: "not_local", model: "here/judge" }],
    });
    expect(answers).toBe(0);
  });

  // By this number the night knows that it was the server and not the part (`NO_ANSWER` in `python/harness_evolve/night/night.py`).
  it.each([500, 404])(
    "and answers only with the error %d ends the arm with 6 and without an answer",
    async (code) => {
      withPrice(null);
      const before = (await hands()).hands[0] ?? expect.unreachable("it is here");
      refuses = code;
      const done = await attempt(before.arm.command as string[]);
      expect(answers).toBeGreaterThan(0);
      expect([done.exit, done.out], done.err).toEqual([6, ""]);
    },
    180_000,
  );

  it("and sends its guests on to another address is followed by nobody", async () => {
    withPrice(null);
    const before = (await hands()).hands[0] ?? expect.unreachable("it is here");
    let there = 0;
    const other = createServer((request, response) => {
      there += 1;
      request.resume();
      response.end("{}");
    });
    await new Promise<void>((done) => other.listen(0, "127.0.0.1", done));
    try {
      elsewhere = `http://127.0.0.1:${(other.address() as AddressInfo).port}`;
      const done = await attempt(before.arm.command as string[]);
      expect(done.exit, done.out).not.toBe(0);
      expect(answers).toBeGreaterThan(0);
      expect(there).toBe(0);
    } finally {
      other.closeAllConnections();
      other.close();
    }
  });
});
