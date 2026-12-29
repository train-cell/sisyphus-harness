/**
 * Several keys of one provider in `config/models.json` (plan H8, D243), in real runs through the real kernel. The provider is played on this computer
 * and each key is made up.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { BRAND } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  closeRawServers,
  openaiSse,
  type RawAnswer,
  rawServer,
} from "../../runtime/test/support/raw-server.ts";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { modelsIn } from "../src/models/settings.ts";
import type { Said } from "./support/terminal.ts";
import { Workshop } from "./support/workshop.ts";

// Made up at run time, as a key looks like: nothing here may be a real one.
const keyOf = (name: string) => ["sk-", name, "9f2c".repeat(4), "77ab"].join("");
let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Ναι."))]);
  for (const name of ["work", "own"]) await shop.cli(["key", "set", name], { input: keyOf(name) });
});
afterEach(async () => {
  await closeReplays();
  await closeRawServers();
});
afterAll(() => shop.close());

const flat = (all: string): string => stripVTControlCharacters(all).replaceAll(/\s+/g, " ");
const seen = ({ out, err }: Said) => flat(`${err} ${out}`);
const refusal = (status: number, message: string, headers = {}): RawAnswer => ({
  status,
  headers: { "content-type": "application/json", ...headers },
  body: JSON.stringify({ error: { message } }),
});
const good: RawAnswer = { body: openaiSse([{ role: "assistant", content: "Έτοιμο." }], "stop") };
const file = () => join(shop.at.home, "config", "models.json");

/** A provider that answers each key in its own way, and an owner who has given it these members. */
async function keyed(members: object, answers: Readonly<Record<string, RawAnswer>>) {
  const server = await rawServer(({ headers }) => {
    const found = Object.keys(answers).find(
      (name) => headers.authorization === `Bearer ${keyOf(name)}`,
    );
    return (
      (found === undefined ? undefined : answers[found]) ?? refusal(500, "nobody knows this key")
    );
  });
  const model = { id: "big", context_window: 128_000, max_output_tokens: 4_096 };
  const provider = {
    id: "cloud",
    dialect: "openai",
    base_url: `${server.url}/v1`,
    models: [model],
  };
  const given = { ...provider, ...members };
  shop.models({ default: `${given.id}/big`, providers: [given] });
  // A run asks a server on this computer how much its model reads, without a key. Here only the questions to the model count.
  const isQuestion = ({ method, url }: { method: string; url: string }) =>
    method === "POST" && url.endsWith("/chat/completions");
  const nameOf = (headers: { authorization?: string | undefined }) =>
    ["work", "own"].find((name) => headers.authorization === `Bearer ${keyOf(name)}`);
  return () => server.seen.filter(isQuestion).map(({ headers }) => nameOf(headers));
}
const ask = (...more: string[]) => shop.cli(["run", "-m", "ask", "Τι κάνει;", ...more]);

describe("a provider with several keys", () => {
  it("goes on with the next key at a limit, tells it, and the record and the costs say it", async () => {
    const used = await keyed(
      { keys: ["work", "own"] },
      { work: refusal(429, "Too many requests.", { "retry-after": "7200" }), own: good },
    );
    const done = await ask();
    expect(done.exit, seen(done)).toBe(0);
    expect(used()).toEqual(["work", "own"]);
    expect(seen(done)).toContain('your key "work" is at a limit');
    expect(seen(done)).toMatch(/\d{4}-\d\d-\d\d \d\d:\d\d/);
    expect(seen(done)).toContain('"own" goes on');
    const run = await shop.cli(["costs", "--run", "last", "--json"]);
    expect((run.json() as { takeovers: unknown }).takeovers).toEqual([
      {
        ...{ run_id: expect.any(String), key: "own", instead_of: "work" },
        ...{ reason: "provider_rate_limit", until: expect.stringMatching(/^\d{4}-/) },
      },
    ]);
    expect(seen(await shop.cli(["costs", "--run", "last"]))).toContain(
      'The key "own" went on for "work"',
    );
    const month = await shop.cli(["costs", "--json"]);
    expect((month.json() as { keys: unknown }).keys).toEqual([
      { provider_id: "cloud", key: "own", requests: 1 },
      { provider_id: "cloud", key: "work", requests: 1 },
    ]);
    expect(seen(await shop.cli(["costs"]))).toContain(
      "Keys of cloud this month: own 1 request, work 1 request.",
    );
    const kept = [done.screen, run.out, month.out].join();
    expect([keyOf("work"), keyOf("own")].filter((key) => kept.includes(key))).toEqual([]);
  });

  it("tells nothing of the keys where a provider has one", async () => {
    await keyed({ id: "solo", secret: "work" }, { work: good });
    expect((await ask()).exit).toBe(0);
    const { keys } = (await shop.cli(["costs", "--json"])).json() as {
      keys: { provider_id: string }[];
    };
    expect(keys.map(({ provider_id }) => provider_id)).not.toContain("solo");
  });

  it("ends when the provider does not take a key, says which one, and tries no other", async () => {
    const used = await keyed(
      { keys: ["work", "own"] },
      { work: refusal(401, "Incorrect API key provided."), own: good },
    );
    const done = await ask();
    expect(done.exit).not.toBe(0);
    expect(used()).toEqual(["work"]);
    expect(seen(done)).toMatch(/\(HTTP 401\), with your key "work"/);
  });

  it("says before a run which key is not stored, also when it is not the first one", async () => {
    await keyed({ keys: ["work", "nobody"] }, { work: good });
    const done = await ask();
    expect(done.exit).toBe(0);
    expect(seen(done)).toContain(`cannot take over: ${BRAND.command} key set nobody`);
    const doctor = await shop.cli(["doctor"]);
    expect(seen(doctor)).toContain("nobody (for cloud)");
  });
});

describe("the list in the file", () => {
  const provider = {
    id: "cloud",
    dialect: "openai",
    base_url: "https://models.example/v1",
    models: [],
  };
  const read = (members: object) =>
    modelsIn(JSON.stringify({ providers: [{ ...provider, ...members }] })).providers[0];

  it("is one to eight names, each once, and never beside a single one", () => {
    expect(read({ keys: ["one", "two"] })).toMatchObject({ secret: "one", keys: ["one", "two"] });
    expect(read({ secret: "one" })).not.toHaveProperty("keys");
    const looksReal = ["abcd1234".repeat(3), "x"].join("");
    for (const [members, why] of [
      [{ keys: [] }, "one to eight"],
      [{ keys: Array.from({ length: 9 }, (_, at) => `key-${at}`) }, "one to eight"],
      [{ keys: ["one", "one"] }, "twice"],
      [{ keys: ["one"], secret: "one" }, "not both"],
      [{ keys: ["one", 5] }, "name of a"],
      [{ keys: ["one", looksReal] }, "never the key itself"],
      [{ keys: "one" }, "keys"],
    ] as const) {
      expect(() => read(members), JSON.stringify(members)).toThrow(why);
    }
  });

  it("stays as it is when the program writes the file, and no single key takes its place without a word", async () => {
    await keyed({ keys: ["work", "own"] }, {});
    const written = () => JSON.parse(readFileSync(file(), "utf8")).providers[0];
    const added = await shop.cli(["models", "add", "cloud", "small"]);
    expect(added.exit, seen(added)).toBe(0);
    expect(written()).toMatchObject({
      keys: ["work", "own"],
      models: [{ id: "big" }, { id: "small" }],
    });
    expect(written()).not.toHaveProperty("secret");
    const before = readFileSync(file(), "utf8");
    const other = await shop.cli(["models", "add", "cloud", "small", "--key", "tickets"]);
    expect([other.exit, seen(other).includes("several keys")]).toEqual([2, true]);
    expect(readFileSync(file(), "utf8")).toBe(before);
    writeFileSync(file(), before);
  });
});
