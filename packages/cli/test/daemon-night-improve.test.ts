/**
 * The last step of a night (plan §10.1): the harness tries a change of itself without a hand of a person. The lasting program, its kernel, the
 * engine, the Arena and the arm are the real ones, with the open suites of this checkout: the arm is this program itself, with a home and a
 * kernel for each attempt. A whole proof takes hours, so it is stopped here as a person stops it. `python/tests/harness_evolve/night` has the
 * end of one.
 * stands in: the model, which is outside of us. It answers everything with the same words, so it has forgotten what was agreed.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import type { SiteDaemon, SiteNight } from "@harness/bff";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { submit } from "../../runtime/test/support/kernel-run.ts";
import { morningAfter } from "../src/daemon/improve.ts";
import { type Hands, handsOf } from "../src/daemon/night-hands.ts";
import {
  type DaemonProcess,
  endWithChannels,
  programsOf,
  startDaemon,
} from "./support/daemon-process.ts";
import { Workshop } from "./support/workshop.ts";

const ROOT = resolve(import.meta.dirname, "../../..");
const DIGEST = "a".repeat(64);
/** Only a net: each attempt starts a program and a kernel, and other checks can make this computer many times slower. */
const LONG = 900_000;

interface Played {
  readonly url: string;
  /** Every request, also one that only asks who is there. */
  readonly requests: string[];
  /** Those that a model has to answer. */
  answers(): number;
  close(): Promise<void>;
}

/** A server as Ollama is one, with these models. `key` is the one without which its OpenAI part answers nobody. */
async function play(models: readonly string[], key: string | null = null): Promise<Played> {
  const requests: string[] = [];
  const details = { quantization_level: "Q4_K_M" };
  const known: Readonly<Record<string, unknown>> = {
    "/v1/models": { data: models.map((id) => ({ id, object: "model" })) },
    "/api/tags": { models: models.map((name) => ({ name, model: name, digest: DIGEST, details })) },
    "/api/show": { model_info: {} },
  };
  const server: Server = createServer(async (request, response) => {
    requests.push(request.url ?? "");
    const pieces: Buffer[] = [];
    for await (const piece of request) pieces.push(piece as Buffer);
    const isPart = request.url?.startsWith("/v1/") === true;
    if (key !== null && isPart && request.headers.authorization !== `Bearer ${key}`) {
      response.writeHead(401, { "content-type": "application/json" });
      response.end('{"error":{"message":"no key"}}');
      return;
    }
    if (request.url !== "/v1/chat/completions") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(known[request.url ?? ""] ?? { models: [] }));
      return;
    }
    const head = { id: "a", object: "chat.completion.chunk", created: 1, model: models[0] };
    const delta = { role: "assistant", content: "Δεν θυμάμαι τι είχαμε πει." };
    const usage = {
      ...{ prompt_tokens: 400, completion_tokens: 40, total_tokens: 440 },
      prompt_tokens_details: { cached_tokens: 0 },
    };
    const lines = [
      { ...head, choices: [{ index: 0, delta, finish_reason: null }] },
      { ...head, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
      { ...head, choices: [], usage },
    ];
    response.writeHead(200, { "content-type": "text/event-stream" });
    for (const line of lines) response.write(`data: ${JSON.stringify(line)}\n\n`);
    response.end("data: [DONE]\n\n");
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    answers: () => requests.filter((url) => url === "/v1/chat/completions").length,
    close: () =>
      new Promise((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}

let shop: Workshop;
let served: Played[];
const closing: (() => Promise<void>)[] = [];

beforeEach(async () => {
  shop = await Workshop.open();
  shop.sensors("idle");
  served = [];
});

afterEach(async () => {
  for (const close of closing.splice(0)) await close();
  for (const one of served) await one.close();
  await shop.close();
});

const serving = async (models: readonly string[], key?: string): Promise<Played> => {
  const made = await play(models, key);
  served.push(made);
  return made;
};
const provider = (id: string, { url }: Played, ...models: object[]) => ({
  ...{ id, dialect: "openai", base_url: `${url}/v1` },
  models,
});
const local = (id: string) => ({ id, context_window: 128_000 });
/** What the kernel has to know before a night, made by the supports of the engine. */
const inHome = (...words: string[]) =>
  execFileSync(
    join(ROOT, ".venv/bin/python"),
    ["-m", "tests.harness_evolve.night.home", shop.at.home, ...words],
    { cwd: join(ROOT, "python"), stdio: ["ignore", "ignore", "inherit"] },
  );
const measured = (provider: string, model: string) =>
  inHome("measured", provider, model, DIGEST, "Q4_K_M");
const set = async (flag: string, value: string) => {
  const said = await shop.cli(["flags", "set", flag, value]);
  expect(said.exit, said.err).toBe(0);
};
const hands = (): Promise<Hands> =>
  handsOf({
    ...{ appHome: shop.at.home, system: shop.at.system },
    signal: new AbortController().signal,
  });
const status = async (): Promise<SiteDaemon> =>
  (await shop.cli(["daemon", "status", "--json"])).json() as SiteDaemon;

describe("with what a night works", () => {
  it("takes the model of the person as the arm, and another measured one as the critic", async () => {
    const here = await serving(["small", "able"]);
    const models = [local("small"), local("able")];
    shop.models({ default: "here/small", providers: [provider("here", here, ...models)] });
    // Nobody has measured any of them, so nobody may judge a change.
    expect(await hands()).toEqual({
      hands: [],
      without: [{ code: "no_critic", model: "here/small" }],
    });

    measured("here", "able");
    await set("context.compaction", "on");
    await set("voice.speak", "on");
    const found = await hands();
    expect(found.without).toEqual([]);
    expect(found.hands.map(({ model, critic }) => [model, critic.model])).toEqual([
      ["here/small", "here/able"],
      // Nobody else is measured, so it judges its own work, and the record of the night says so.
      ["here/able", "here/able"],
    ]);
    const [first] = found.hands;
    expect(first?.arm).toMatchObject({ adapter: "generic", local: true, model_id: "here/small" });
    expect(first?.server).toEqual({ host: "127.0.0.1", port: Number(new URL(here.url).port) });
    const command = first?.arm.command as string[];
    expect(command).toContain("{part}");
    const folder = command[command.indexOf("--settings") + 1] ?? "";
    const read = (name: string) => JSON.parse(readFileSync(join(folder, name), "utf8"));
    expect(read("models.json").providers[0].models.map(({ id }: { id: string }) => id)).toEqual([
      "small",
    ]);
    // The switches that count in a run, and none of the engine, of a channel or of the owner.
    expect(read("flags.json")).toEqual({ "context.compaction": true });
    // Nobody was asked for an answer for all this.
    expect(here.answers()).toBe(0);

    // The same settings are the same arm, and a proof goes on only with the same one.
    expect((await hands()).hands[0]?.arm).toEqual(first?.arm);
    await set("context.compaction", "off");
    expect((await hands()).hands[0]?.arm).not.toEqual(first?.arm);
  });

  it("asks no model that costs money or is somewhere else, until the owner names an amount", async () => {
    const price = {
      ...{ input_per_mtok: 3, cached_input_per_mtok: 0.3, output_per_mtok: 15 },
      as_of: "2026-12-01",
    };
    const here = await serving(["dear"]);
    const dear = provider("here", here, { ...local("dear"), price });
    // Nobody has this name (RFC 2606), so nothing can get there by mistake either.
    const far = {
      ...{ id: "far", dialect: "openai", base_url: "https://far.invalid/v1" },
      models: [{ ...local("far"), price }],
    };
    shop.models({ default: "here/dear", providers: [dear, far] });
    measured("here", "dear");
    const asked = vi.spyOn(globalThis, "fetch");
    try {
      expect(await hands()).toEqual({
        hands: [],
        without: ["here/dear", "far/far"].map((model) => ({ code: "not_local", model })),
      });
      // The other computer has not even heard a question who is there.
      const places = asked.mock.calls.map(([to]) => new URL(String(to)).hostname);
      expect(new Set(places)).toEqual(new Set(["127.0.0.1"]));
    } finally {
      asked.mockRestore();
    }
    expect(here.answers()).toBe(0);

    // The switch for trials with a real model is another yes. This one has an amount, and only the owner sets it.
    shop.models({ default: "here/dear", providers: [dear] });
    await set("trust.night_dollars", "20");
    const [paid] = (await hands()).hands;
    expect(paid).toMatchObject({ model: "here/dear", arm: { local: false } });
    // It costs money, and it works on this computer all the same: the arm refuses to begin when the two are mixed up.
    expect(paid?.arm.command).toContain("--local");
    expect(JSON.parse(readFileSync(paid?.prices ?? "", "utf8")).prices).toHaveProperty([
      "here/dear",
    ]);
    expect(paid?.critic.command).toContain("--max-cost");
  });

  it("says that the server does not answer, or that there is no model at all", async () => {
    shop.models({ providers: [] });
    expect((await hands()).without).toEqual([{ code: "no_model", model: "" }]);
    const gone = await serving(["small"]);
    shop.models({ providers: [provider("here", gone, local("small"))] });
    await gone.close();
    expect((await hands()).without).toEqual([{ code: "no_answer", model: "here/small" }]);
  });
});

describe("what an attempt needs and does not have by itself", () => {
  it("a server that wants a key is left out with a reason before any attempt, when the attempt cannot have the key", async () => {
    const key = "a-word-of-a-test";
    const strict = await serving(["small"], key);
    // The settings name no key for it, so every attempt would hear 401.
    shop.models({ providers: [provider("here", strict, local("small"))] });
    expect((await hands()).without).toEqual([{ code: "wants_key", model: "here/small" }]);

    // They name one, and nobody has stored it.
    const keyed = { ...provider("here", strict, local("small")), secret: "of.the.server" };
    shop.models({ providers: [keyed] });
    expect((await hands()).without).toEqual([{ code: "no_key", model: "here/small" }]);

    // The kernel of the person has it, and a debug build gives it to no other kernel. The one of an attempt is another one.
    await shop.at.owner.call("trust.secret_set", { name: "of.the.server", value: key });
    measured("here", "small");
    const { hands: made, without } = await hands();
    expect(made).toEqual([]);
    expect(without).toEqual([
      {
        code: "no_key_there",
        model: "here/small",
        why: expect.stringContaining("the key of here/small"),
      },
    ]);
    expect(JSON.stringify(without)).not.toContain(key);
    // The same with several keys: the settings of the attempt are a file that can be read, and what is missing there is the key.
    const { secret, ...open } = keyed;
    shop.models({ providers: [{ ...open, keys: [secret, "another"] }] });
    const why = expect.stringContaining("none of the 2 keys of here/small is stored");
    expect((await hands()).without).toEqual([{ ...without[0], why }]);
    expect(strict.answers()).toBe(0);
  });

  it("works with the Node of this program, also when the PATH is short or has another one first", async () => {
    const here = await serving(["small"]);
    shop.models({ providers: [provider("here", here, local("small"))] });
    measured("here", "small");
    // stands in: an old Node that a login shell or launchd finds first.
    const old = join(shop.at.home, "old");
    mkdirSync(old);
    writeFileSync(join(old, "node"), "#!/bin/sh\necho 'an old one' >&2; exit 9\n", { mode: 0o755 });
    const before = process.env.PATH;
    try {
      for (const path of ["/usr/bin:/bin", `${old}:/usr/bin:/bin`]) {
        process.env.PATH = path;
        const { hands: made, without } = await hands();
        expect(without).toEqual([]);
        expect((made[0]?.arm.command as string[] | undefined)?.[0]).toBe(process.execPath);
      }
    } finally {
      process.env.PATH = before;
    }
  });
});

describe("a night of the lasting program", () => {
  const started = async (): Promise<DaemonProcess> => {
    const daemon = await startDaemon(shop.env as Record<string, string>);
    closing.push(() => endWithChannels(daemon));
    return daemon;
  };
  /** The engine and everything below it: the arena, the arm and its kernel. The engine takes its arguments out of the list of programs. */
  const atWork = (daemon: DaemonProcess): number[] => {
    const list = execFileSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" });
    const rows = list.split("\n").map((line) => line.trim().split(/\s+/).map(Number));
    const found = programsOf(daemon, "harness_evolve");
    for (const above of found)
      found.push(...rows.filter(([, ppid]) => ppid === above).map(([pid = 0]) => pid));
    return found;
  };
  const lastNight = async (): Promise<SiteNight | undefined> => (await status()).nightly.nights[0];
  /** A night that ended early has nothing to wait for, and its sentence says why. */
  const proofBegins = async (): Promise<number> => {
    const night = await lastNight();
    if (night?.ended_utc != null)
      throw new Error(`the night has ended: ${JSON.stringify(night)}\n${complaints()}`);
    return ends();
  };
  /** Why attempts have failed, for the message of a test that fails. */
  const complaints = (): string => {
    const evals = join(shop.at.home, "evals");
    const files = readdirSync(evals, { recursive: true, encoding: "utf8" });
    const said = files
      .filter((name) => name.endsWith("/stderr"))
      .map((name) => readFileSync(join(evals, name), "utf8").trim());
    const incidents = files
      .filter((name) => name.endsWith("attempts.jsonl"))
      .flatMap((name) => readFileSync(join(evals, name), "utf8").split("\n"))
      .flatMap((line) => /"incidents":\[[^\]]+\]/.exec(line) ?? []);
    return [...new Set([...said, ...incidents])].slice(0, 4).join("\n");
  };
  const ends = (): number => {
    const trials = join(shop.at.home, "evals", "trials");
    if (!existsSync(trials)) return 0;
    const journals = readdirSync(trials, { recursive: true, encoding: "utf8" });
    return journals
      .filter((name) => name.endsWith("attempts.jsonl"))
      .flatMap((name) => readFileSync(join(trials, name), "utf8").split("\n"))
      .filter((line) => /"event": ?"end"/.test(line)).length;
  };
  const proposing = async (): Promise<void> => {
    await set("evolve.observe", "on");
    await set("evolve.propose", "on");
    await shop.at.owner.call("guards.set_killswitch", {
      evolution_enabled: true,
      growth_enabled: true,
    });
    await set("daemon.night_hour", String(new Date().getHours()));
  };

  it(
    "without a weakness asks no model, and says so once",
    async () => {
      const here = await serving(["small"]);
      shop.models({ default: "here/small", providers: [provider("here", here, local("small"))] });
      await proposing();
      await started();
      await expect.poll(async () => (await lastNight())?.code, { timeout: LONG }).toBeTruthy();
      expect(await lastNight()).toMatchObject({ code: "no_case", steps: [] });
      // Not even who is there: nothing had to be tried.
      expect(here.requests).toEqual([]);
      const said = await shop.cli(["history", "--nights"]);
      expect(said.out).toContain("Nothing was tried");
    },
    LONG,
  );

  it(
    "tries a change by itself, stops for a person within seconds, and goes on after them",
    async () => {
      const here = await serving(["small", "able"]);
      const models = [local("small"), local("able")];
      // The weakness was seen in a model of this provider (`evolve_support.py`).
      shop.models({ default: "local/small", providers: [provider("local", here, ...models)] });
      measured("local", "able");
      inHome("weakness");
      await proposing();
      const daemon = await started();

      while ((await proofBegins()) < 1) await new Promise((done) => setTimeout(done, 500));
      const { changes } = (await shop.cli(["history", "--changes", "--json"])).json() as {
        changes: unknown[];
      };
      expect(changes, "one change was proposed").toHaveLength(1);

      await submit(shop.at.system, "run-of-a-person");
      const since = performance.now();
      expect(atWork(daemon)).not.toEqual([]);
      await expect.poll(() => atWork(daemon), { timeout: LONG, interval: 200 }).toEqual([]);
      // The look for a person comes every 2 seconds, and the engine has 8 to end what it started.
      expect(performance.now() - since).toBeLessThan(15_000);
      const night = await lastNight();
      expect(night).toMatchObject({ code: "goes_on" });
      expect(night?.steps.map(({ what, result }) => [what, result])).toEqual([
        ["reproduce", "shown"],
        ["propose", "proposed"],
        ["prove", "stopped"],
      ]);
      const [shown, , proof] = night?.steps ?? [];
      // Our own program was the arm, and its counts came through.
      expect(shown?.tokens).toBeGreaterThanOrEqual(440 * 6);
      expect(proof).toMatchObject({ model: "local/small", critic: "local/able", cost_usd: 0 });
      // It is told in both languages, without a word of the conversation.
      const greek = await shop.cli(["daemon", "status"], {
        env: { ...shop.env, LANG: "el_GR.UTF-8" },
      });
      expect(greek.out).toContain("τι δοκίμασε το harness");
      expect(greek.out).toContain("ξαναέδειξε την αδυναμία");
      expect(greek.out).not.toContain("δουλειά 0");

      const [asked, made] = [here.answers(), ends()];
      await shop.at.system.call("run.cancel", { run_id: "run-of-a-person", reason: "the test" });
      await expect.poll(ends, { timeout: LONG, interval: 500 }).toBeGreaterThan(made);
      expect(here.answers()).toBeGreaterThan(asked);
      // As a power cut: whoever worked for it ends by itself, and the record stays readable.
      const working = atWork(daemon);
      expect(working).not.toEqual([]);
      await daemon.kill();
      const isThere = (pid: number) => {
        try {
          return process.kill(pid, 0);
        } catch {
          // intentionally ignored: that there is no such program is the answer.
          return false;
        }
      };
      const left = () => working.filter(isThere);
      await expect.poll(left, { timeout: 60_000, interval: 200 }).toEqual([]);
      expect((await lastNight())?.steps.at(-1)?.result).toBe("stopped");
      // Nothing of it is in use.
      const { items } = await shop.at.system.call("store.list_artifacts", { limit: 100 });
      expect(items.map(({ current_sha256 }) => current_sha256)).toEqual([null]);
    },
    LONG,
  );
});

it("a message about the night goes out in the morning and wakes nobody up", () => {
  const eight = new Date(2026, 11, 28, 8);
  expect(morningAfter(new Date(2026, 11, 28, 3, 40))).toEqual(eight);
  // The person has set the hour to 23, and there was little to do.
  expect(morningAfter(new Date(2026, 11, 27, 23, 10))).toEqual(eight);
  const byDay = new Date(2026, 11, 28, 9, 5);
  expect(morningAfter(byDay)).toEqual(byDay);
});
