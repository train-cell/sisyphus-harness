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

/**
 * A provider that answers each key in its own way, one answer after the other and the last one again, and an owner who has given it these members.
 * `beside`: other providers of the owner. `each`: what happens while it answers.
 */
async function keyed(
  members: object,
  answers: Readonly<Record<string, RawAnswer | readonly RawAnswer[]>>,
  { beside = [], each }: { beside?: readonly object[]; each?: () => unknown } = {},
) {
  const given: string[] = [];
  const server = await rawServer(async ({ headers }) => {
    const found = Object.keys(answers).find(
      (name) => headers.authorization === `Bearer ${keyOf(name)}`,
    );
    if (found === undefined) return refusal(500, "nobody knows this key");
    const mine = [answers[found] ?? []].flat();
    const nth = given.filter((name) => name === found).length;
    given.push(found);
    await each?.();
    return mine[Math.min(nth, mine.length - 1)] ?? good;
  });
  const model = { id: "big", context_window: 128_000, max_output_tokens: 4_096 };
  const provider = {
    id: "cloud",
    dialect: "openai",
    base_url: `${server.url}/v1`,
    models: [model],
  };
  const cloud = { ...provider, ...members };
  shop.models({ default: `${cloud.id}/big`, providers: [cloud, ...beside] });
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
});

/** Another provider of the owner. Nothing that a run of the first one says may name its key. */
const other = {
  ...{ id: "elsewhere", dialect: "openai", base_url: "https://models.example/v1" },
  ...{ secret: "tickets.of.elsewhere", models: [{ id: "far", context_window: 128_000 }] },
};
const toldNothing = (...all: string[]) => {
  const kept = all.join();
  expect([keyOf("work"), keyOf("own")].filter((key) => kept.includes(key))).toEqual([]);
  expect(kept).not.toContain(other.secret);
};
const eventsOf = async () => {
  const { runs } = await shop.at.system.call("run.list", { limit: 1 });
  const run_id = runs[0]?.run_id ?? expect.unreachable("there is a run");
  const { events } = await shop.at.system.call("run.events", { run_id, after_seq: 0 });
  return JSON.stringify(events);
};
const drop = (name: string) => shop.at.owner.call("trust.secret_delete", { name });
const store = (name: string) =>
  shop.at.owner.call("trust.secret_set", { name, value: keyOf(name) });

describe("a key of the list that is not there", () => {
  it("is passed over when it is the first one, and that is said before the run, in it and in its costs", async () => {
    const used = await keyed({ keys: ["nobody", "work"] }, { work: good }, { beside: [other] });
    const done = await ask();
    expect(done.exit, seen(done)).toBe(0);
    expect(used()).toEqual(["work"]);
    expect(seen(done)).toContain(
      `1 key of cloud is not stored yet and is passed over: ${BRAND.command} key set nobody`,
    );
    expect(seen(done)).not.toContain("nobody will answer");
    expect(seen(done)).toContain(
      `your key "nobody" is not there (${BRAND.command} key status nobody). "work" goes on`,
    );
    const costs = await shop.cli(["costs", "--run", "last"]);
    expect(seen(costs)).toContain('The key "work" went on for "nobody", which was not there.');
    const doctor = await shop.cli(["doctor"]);
    expect(seen(doctor)).toContain("nobody (for cloud)");
    toldNothing(done.screen, costs.screen, await eventsOf());
  });

  it("takes nothing over: the run waits for the limit of the first one, as with one key", async () => {
    const short = refusal(429, "Too many requests.", { "retry-after": "1" });
    const used = await keyed({ keys: ["work", "nobody"] }, { work: [short, good] });
    const done = await ask();
    expect(done.exit, seen(done)).toBe(0);
    expect(used()).toEqual(["work", "work"]);
    expect(seen(done)).toContain('your key "nobody" is not there');
    // Two requests went to the provider, and the one that was not sent is none of them.
    const costs = await shop.cli(["costs", "--run", "last", "--json"]);
    const { shares } = costs.json() as { shares: Record<string, { requests: number }> };
    expect([shares.work?.requests, shares.retries?.requests]).toEqual([1, 1]);
  });

  it("ends the run when none is there: nothing is sent, and each is named with the way out", async () => {
    const used = await keyed({ keys: ["nobody", "no.one"] }, {}, { beside: [other] });
    const done = await ask("--json");
    expect(done.exit).toBe(4);
    expect(done.json()).toMatchObject({ state_reason: "provider_not_allowed" });
    const [one, two] = ["nobody", "no.one"].map((name) => `${BRAND.command} key set ${name}`);
    expect(seen(done)).toContain(
      `none of the 2 keys of cloud/big is stored yet, so nobody will answer: ${one}, ${two}`,
    );
    expect(used()).toEqual([]);
    toldNothing(done.screen, await eventsOf());
  });

  it("goes on when it is stored while the run works, before the run has needed it", async () => {
    await drop("own");
    let isStored = false;
    const used = await keyed(
      { keys: ["work", "own"] },
      { work: refusal(429, "Too many requests.", { "retry-after": "7200" }), own: good },
      {
        each: async () => {
          if (!isStored) await store("own");
          isStored = true;
        },
      },
    );
    const done = await ask();
    await store("own");
    expect(done.exit, seen(done)).toBe(0);
    expect(used()).toEqual(["work", "own"]);
    expect(seen(done)).toContain("passed over");
  });

  it("is passed over from the next request on when the person takes it back while a run works", async () => {
    let isGone = false;
    const busy = refusal(503, "Overloaded.", { "retry-after": "1" });
    const used = await keyed(
      { keys: ["own", "work"] },
      { own: [busy, good], work: good },
      {
        each: () => {
          if (!isGone) void drop("own");
          isGone = true;
        },
      },
    );
    const done = await ask();
    await store("own");
    expect(done.exit, seen(done)).toBe(0);
    expect(used()).toEqual(["own", "work"]);
    expect(seen(done)).toContain('your key "own" is not there');
  });
});

describe("the file of the person changes while a run works", () => {
  const busy = refusal(503, "Overloaded.", { "retry-after": "1" });
  /** The first request is answered with "later", and by then the file has these members. */
  const changed = async (members: object) => {
    let isDone = false;
    return keyed(
      { keys: ["work", "own"] },
      { work: [busy, good], own: good },
      {
        beside: [other],
        each: () => {
          if (isDone) return;
          isDone = true;
          const now = JSON.parse(readFileSync(file(), "utf8"));
          const { keys: _, ...cloud } = now.providers[0];
          writeFileSync(
            file(),
            JSON.stringify({ ...now, providers: [{ ...cloud, ...members }, other] }),
          );
        },
      },
    );
  };

  it("a key that is no more in the list is not sent: the run ends, and says which one", async () => {
    const used = await changed({ keys: ["own"] });
    const done = await ask();
    expect(done.exit, seen(done)).toBe(4);
    expect(used()).toEqual(["work"]);
    expect(seen(done)).toContain(
      'the request was not sent, with your key "work": your settings give this provider no key of this name',
    );
    toldNothing(done.screen, await eventsOf());
    // The next run has the new list.
    expect((await ask()).exit).toBe(0);
    expect(used()).toEqual(["work", "own"]);
  });

  it("another order changes nothing for this run", async () => {
    const used = await changed({ keys: ["own", "work"] });
    expect((await ask()).exit).toBe(0);
    expect(used()).toEqual(["work", "work"]);
  });

  it("a file that cannot be read in one way sends nothing more", async () => {
    const used = await changed({ keys: ["work"], secret: "own" });
    const done = await ask();
    expect(done.exit).toBe(4);
    expect(used()).toEqual(["work"]);
    expect(seen(done)).toContain("a provider has secret or keys, and not both");
    toldNothing(done.screen, await eventsOf());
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
    expect(seen(added)).not.toContain("not stored");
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

  it("says after models add which of the keys are missing, and one that is there is enough", async () => {
    const set = (name: string) => `${BRAND.command} key set ${name}`;
    await keyed({ keys: ["nobody", "work", "no.one"] }, {});
    const some = await shop.cli(["models", "add", "cloud", "small"]);
    const each = `${set("nobody")}, ${set("no.one")}`;
    expect(seen(some)).toContain(`Of its 3 keys 2 are not stored yet: ${each}`);
    const told = await shop.cli(["models", "add", "cloud", "small", "--json"]);
    expect(told.json()).toMatchObject({ has_key: true });
    await keyed({ keys: ["nobody", "no.one"] }, {});
    const none = await shop.cli(["models", "add", "cloud", "small", "--json"]);
    expect(none.json()).toMatchObject({ has_key: false });
  });
});

describe("models check", () => {
  /** Calls the tool, and takes its result: this is what the check wants to see. */
  const calls: RawAnswer = {
    body: openaiSse(
      [
        {
          tool_calls: [
            {
              ...{ index: 0, id: "c1", type: "function" },
              function: { name: "save_note", arguments: '{"text":"γάλα"}' },
            },
          ],
        },
      ],
      "tool_calls",
    ),
  };
  const list: RawAnswer = { body: JSON.stringify({ data: [{ id: "big" }] }) };
  const able = [list, good, good, good, calls, good];
  const wrong = refusal(401, "Incorrect API key provided.");
  const check = (...more: string[]) => shop.cli(["models", "check", ...more]);

  it("asks with each stored key, names each as the list does, and looks once at what the server can do", async () => {
    const used = await keyed({ keys: ["work", "own"] }, { work: able, own: [list, good] });
    const said = await check();
    expect(said.exit, seen(said)).toBe(0);
    expect(used().filter((name) => name === "own")).toEqual(["own"]);
    expect(used().filter((name) => name === "work").length).toBeGreaterThan(4);
    expect(seen(said)).toMatch(/With your key "work": .* With your key "own": [^✗]*$/);
    expect(seen(said)).toContain('cloud/big can work here with each of these keys: "work", "own"');
    toldNothing(said.screen, await eventsOf());
  });

  it("ends with 1 when the provider does not take one of them, and says which one and which one works", async () => {
    for (const [keys, answers] of [
      [["own", "work"], { own: wrong, work: able }],
      [["work", "own"], { work: able, own: wrong }],
    ] as const) {
      const used = await keyed({ keys }, answers);
      const said = await check();
      expect(said.exit, seen(said)).toBe(1);
      expect(used().filter((name) => name === "own")).toEqual(["own"]);
      expect(seen(said)).toMatch(/With your key "own": [^✓]*401/);
      expect(seen(said)).toContain(
        'cloud/big does not work here with your key "own", and it does with "work"',
      );
      toldNothing(said.screen, await eventsOf());
    }
  });

  it("says in its JSON with which key each thing was seen", async () => {
    await keyed({ keys: ["own", "work"] }, { own: wrong, work: able });
    const said = await check("--json");
    const { works, findings } = said.json() as {
      works: boolean;
      findings: { check: string; outcome: string; key: string }[];
    };
    expect(works).toBe(false);
    expect(findings.filter(({ outcome }) => outcome === "fault")).toMatchObject([
      { check: "pieces", key: "own" },
    ]);
    expect(findings).toContainEqual(
      expect.objectContaining({ check: "result", outcome: "good", key: "work" }),
    );
    toldNothing(said.screen);
  });

  it("passes over a key that is not stored, as a run does, and says how it is stored", async () => {
    const used = await keyed({ keys: ["nobody", "work"] }, { work: able }, { beside: [other] });
    const said = await check();
    expect(said.exit, seen(said)).toBe(0);
    expect(new Set(used())).toEqual(new Set(["work"]));
    expect(seen(said)).toContain(
      `1 key of cloud is not stored yet and is passed over: ${BRAND.command} key set nobody`,
    );
    toldNothing(said.screen, await eventsOf());
  });

  it("asks nobody when none of them is stored, and names each with the way to store it", async () => {
    const used = await keyed({ keys: ["nobody", "no.one"] }, {}, { beside: [other] });
    const said = await check();
    expect(said.exit).toBe(2);
    for (const name of ["nobody", "no.one"])
      expect(seen(said)).toContain(`${BRAND.command} key set ${name}`);
    expect(used()).toEqual([]);
    toldNothing(said.screen);
  });
});
