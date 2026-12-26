/** The kit that says whether a server speaks the form (plan H8, §16.4), against each kind of server that the plan names and against broken ones. */
import { afterEach, describe, expect, it } from "vitest";
import { anthropicCompatible, openAiCompatible } from "../../src/providers/adapter.ts";
import {
  CONFORMANCE_CHECKS,
  type ConformanceFinding,
  conformanceOf,
} from "../../src/providers/conformance.ts";
import type { Carried } from "../../src/providers/transport.ts";
import type { ProviderAdapter } from "../../src/providers/types.ts";
import {
  closePlayed,
  type Faults,
  KINDS,
  type Kind,
  MODEL_ID,
  type PlayedServer,
  played,
} from "../support/played-servers.ts";
import { anthropicSse, closeRawServers, rawServer } from "../support/raw-server.ts";
import { testModel } from "../support/replay.ts";

afterEach(async () => {
  await closePlayed();
  await closeRawServers();
});

const model = { ...testModel, id: MODEL_ID };
const models = [model];

function adapterTo(kind: Kind, { url }: PlayedServer): ProviderAdapter {
  if (kind.address === null) return openAiCompatible({ id: "near", baseUrl: url, models });
  // stands in: the kernel, which has the key and asks the real address. This one asks the played server.
  const carrier = ({ path, body }: Carried) =>
    fetch(`${url}/${path}`, body === null ? {} : { method: "POST", body });
  return openAiCompatible({ id: "far", baseUrl: kind.address, models, carrier });
}

async function findings(adapter: ProviderAdapter): Promise<ConformanceFinding[]> {
  const found: ConformanceFinding[] = [];
  for await (const one of conformanceOf(adapter, model, new AbortController().signal))
    found.push(one);
  return found;
}

const bad = (found: readonly ConformanceFinding[]) =>
  found.filter(({ outcome }) => outcome !== "good").map(({ check, outcome }) => [check, outcome]);

describe.each(KINDS.map((kind) => [kind.name, kind] as const))("%s", (name, kind) => {
  it("speaks the form as this program needs it", async () => {
    const server = await played(kind);
    const found = await findings(adapterTo(kind, server));
    expect(found.map(({ check }) => check)).toEqual([...CONFORMANCE_CHECKS]);
    // The server of llama.cpp has one model and answers under every name.
    expect(bad(found)).toEqual(name === "llama.cpp" ? [["stranger", "note"]] : []);
  });
});

const [ollama] = KINDS;
if (ollama === undefined) throw new Error("no kind of server is there");

describe("a server that does it wrong", () => {
  const rows: readonly (readonly [string, Faults, (readonly [string, string])[]])[] = [
    ["it has no list", { list: "none" }, [["list", "note"]]],
    ["it writes more than it may", { limit: "not read" }, [["limit", "fault"]]],
    ["it cuts and says stop", { end: "says stop when it cuts" }, [["limit", "fault"]]],
    ["it counts nothing", { usage: "none" }, [["counts", "note"]]],
    ["it counts zero", { usage: "zero" }, [["counts", "fault"]]],
    ["it breaks letters", { letters: "broken" }, [["letters", "fault"]]],
    ["it takes no tools", { calls: "refused" }, [["call", "fault"]]],
    ["it gives a call as text", { calls: "as text" }, [["call", "fault"]]],
    ["it gives half of a call", { calls: "half" }, [["call", "fault"]]],
    ["it gives a call without an ID", { calls: "without an ID" }, [["call", "fault"]]],
    ["its model calls nothing", { calls: "never" }, [["call", "note"]]],
    ["it takes no results", { results: "refused" }, [["result", "fault"]]],
    ["it is dead after a stop", { afterStop: "dead" }, [["stop", "fault"]]],
  ];
  it.each(rows)("is found: %s", async (_title, faults, expected) => {
    const found = await findings(adapterTo(ollama, await played(ollama, faults)));
    expect(bad(found)).toEqual(expected);
  });

  it("is asked nothing more when it does not have the model, or gives no whole answer", async () => {
    const without = await played(ollama, { list: "without the model" });
    expect(bad(await findings(adapterTo(ollama, without)))).toEqual([["list", "fault"]]);
    expect(without.bodies).toEqual([]);
    const endless = await played(ollama, { end: "never" });
    expect(bad(await findings(adapterTo(ollama, endless)))).toEqual([["pieces", "fault"]]);
    expect(endless.bodies).toHaveLength(1);
  });

  it("shows nothing while it writes when an answer comes at once", async () => {
    const found = await findings(
      adapterTo(ollama, await played(ollama, { pieces: "all at once" })),
    );
    // Nobody can stop such an answer in the middle either.
    expect(bad(found)).toEqual([
      ["pieces", "note"],
      ["stop", "note"],
    ]);
  });

  it("tells a limit that is not kept from an answer that is cut without a word", async () => {
    const limitOf = async (faults: Faults) => {
      const found = await findings(adapterTo(ollama, await played(ollama, faults)));
      return found.find(({ check }) => check === "limit")?.detail;
    };
    expect(await limitOf({ limit: "not read" })).toContain("the limit is not kept");
    // The counts of such a server say nothing, so its letters are counted.
    expect(await limitOf({ limit: "not read", usage: "none" })).toContain("far more");
    expect(await limitOf({ end: "says stop when it cuts" })).toContain("does not say so");
  });

  it("says what the server has said, so that a person can do something about it", async () => {
    const found = await findings(adapterTo(ollama, await played(ollama, { calls: "refused" })));
    const [call] = found.filter(({ check }) => check === "call");
    expect(call?.detail).toContain("does not support tools");
  });
});

it("asks a server with the form of Anthropic the same", async () => {
  const cache = { cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  const usage = { input_tokens: 9, output_tokens: 1, ...cache };
  const body = anthropicSse([
    { type: "message_start", message: { usage } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Καλημέρα" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "!" } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 3 } },
    { type: "message_stop" },
  ] as { type: string }[]);
  const list = JSON.stringify({ data: [{ id: MODEL_ID }] });
  const headers = { "content-type": "application/json" };
  const server = await rawServer({ body: list, headers }, { body });
  const found = await findings(anthropicCompatible({ id: "near", baseUrl: server.url, models }));
  const by = Object.fromEntries(found.map(({ check, outcome }) => [check, outcome]));
  expect(by).toMatchObject({ list: "good", pieces: "good", counts: "good", letters: "good" });
});

it("ends when the person stops it", async () => {
  const stop = new AbortController();
  const server = await played(ollama);
  const asking = conformanceOf(adapterTo(ollama, server), model, stop.signal);
  await asking.next();
  stop.abort(new Error("enough"));
  await expect(asking.next()).rejects.toThrow("enough");
});
