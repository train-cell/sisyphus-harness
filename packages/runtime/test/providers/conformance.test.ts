/** The kit that says whether a server speaks the form (plan H8, §16.4), against each kind of server that the plan names and against broken ones. */
import { afterEach, describe, expect, it } from "vitest";
import {
  anthropicCompatible,
  openAiCompatible,
  openAiResponses,
} from "../../src/providers/adapter.ts";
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
    // Whoever is dead refuses nothing, so nothing is seen of the wrong name.
    [
      "it is dead after a stop",
      { afterStop: "dead" },
      [
        ["stop", "fault"],
        ["stranger", "note"],
      ],
    ],
  ];
  it.each(rows)("is found: %s", async (_title, faults, expected) => {
    const found = await findings(adapterTo(ollama, await played(ollama, faults)));
    expect(bad(found)).toEqual(expected);
  });

  it("is asked nothing more when it does not have the model, or gives no whole answer", async () => {
    const without = await played(ollama, { list: "without the model" });
    expect(bad(await findings(adapterTo(ollama, without)))).toEqual([["list", "fault"]]);
    // One question, because a list can have another name for the same model.
    expect(without.bodies).toHaveLength(1);
    const endless = await played(ollama, { end: "never" });
    expect(bad(await findings(adapterTo(ollama, endless)))).toEqual([["pieces", "fault"]]);
    expect(endless.bodies).toHaveLength(1);
  });

  it("is believed about how much this model reads, and not about another one or a size that cannot be", async () => {
    const windowIn = async (faults: Faults) => {
      const found = await findings(adapterTo(ollama, await played(ollama, faults)));
      return found.find(({ check }) => check === "list")?.contextWindow;
    };
    expect(await windowIn({ window: 8192, windowOfOther: 262_144 })).toBe(8192);
    expect(await windowIn({ windowOfOther: 262_144 })).toBeUndefined();
    expect(await windowIn({ window: 100_000_000 })).toBe(100_000_000);
    for (const window of [100_000_001, 0, -1, 1.5])
      expect([window, await windowIn({ window })]).toEqual([window, undefined]);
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

/** The outcome of one check, with its words. */
async function foundAt(
  check: ConformanceFinding["check"],
  faults: Faults,
  patience?: Parameters<typeof conformanceOf>[3],
): Promise<string> {
  const adapter = adapterTo(ollama as Kind, await played(ollama as Kind, faults));
  for await (const one of conformanceOf(adapter, model, new AbortController().signal, patience))
    if (one.check === check) return `${one.outcome}: ${one.detail}`;
  return "not asked";
}
type Instead = NonNullable<Faults["instead"]>;
const isLong = (question: string) => question.includes("from 1 to 300");
const isCall = (_question: string, { tools }: { readonly tools?: readonly unknown[] }) =>
  tools !== undefined;

describe("a server that works", () => {
  it("is not blamed for a list that has another name for the model", async () => {
    const llama = KINDS.find(({ name }) => name === "llama.cpp") as Kind;
    const found = await findings(
      adapterTo(llama, await played(llama, { list: "without the model" })),
    );
    expect(bad(found)).toEqual([
      ["list", "note"],
      ["stranger", "note"],
    ]);
  });

  it("is not blamed when its model ends a long answer by itself and it counts nothing", async () => {
    const instead: Instead = (question) =>
      isLong(question) ? { text: ["Συγγνώμη, ", "όχι."], finish: "stop", output: 5 } : null;
    expect(await foundAt("limit", { usage: "none", instead })).toMatch(/^note: .*neither/);
    expect(await foundAt("limit", { instead })).toMatch(/^note: the model ended by itself/);
  });

  it.each([
    ["in words", "I would save it with save_note, with the text γάλα."],
    ["while it thinks", '<think>{"name":"save_note","arguments":{"text":"x"}}</think>Έτοιμο.'],
  ])("is not blamed for a model that only speaks of the tool %s", async (_title, words) => {
    const instead: Instead = (question, sent) =>
      isCall(question, sent) ? { text: [words], call: null, finish: "stop" } : null;
    expect(await foundAt("call", { instead })).toMatch(/^note: the model called no tool/);
  });

  it("may be slow, as long as something comes", async () => {
    const patience = { firstEventMs: 3_000, betweenEventsMs: 500 };
    // An answer of 30 pieces takes far longer than the server may be silent.
    expect(await foundAt("pieces", { silentMs: 12 }, patience)).toMatch(/^good/);
    const silent = await foundAt("pieces", { silentMs: 900 }, patience);
    expect(silent).toMatch(/^fault: .*said nothing for 1 seconds/);
  });
});

describe("a server that does not work", () => {
  it.each([
    ["<tool_call>", '<tool_call>{"name":"save_note","arguments":{"text":"γάλα"}}</tool_call>'],
    ["a tag for each argument", "<function=save_note><parameter=text>γάλα</parameter></function>"],
    ["a line of Python", '[save_note(text="γάλα και ψωμί")]'],
    ["pairs of tags", "<tool_call>save_note<arg_key>text</arg_key><arg_value>γάλα</arg_value>"],
  ])("is found when it lets a call through as text: %s", async (_title, words) => {
    const instead: Instead = (question, sent) =>
      isCall(question, sent) ? { text: [words], call: null, finish: "stop" } : null;
    expect(await foundAt("call", { instead })).toMatch(/^fault: a call comes as text/);
  });

  it("is found when it says that a call comes, and none does", async () => {
    const instead: Instead = (question, sent) =>
      isCall(question, sent) ? { text: ["Αμέσως."], call: null, finish: "tool_calls" } : null;
    expect(await foundAt("call", { instead })).toMatch(/^fault: ERR_CALL_CUT/);
  });

  it.each(["\ufffd\ufffd\ufffd", "???? ??? ????"])(
    "is found when Greek letters come as %s",
    async (text) => {
      const call = { id: "c1", name: "save_note", args: JSON.stringify({ text }) };
      const inCall: Instead = (question, sent) =>
        isCall(question, sent) && sent.messages.length < 4 ? { call, finish: "tool_calls" } : null;
      expect(await foundAt("call", { instead: inCall })).toMatch(/^fault: Greek/);
      const inWords: Instead = (question) =>
        question.startsWith("Repeat") ? { text: [text] } : null;
      expect(await foundAt("letters", { instead: inWords })).toMatch(/^fault: Greek/);
    },
  );

  it("is found when it counts one token for a whole answer", async () => {
    expect(await foundAt("counts", { instead: () => ({ output: 1 }) })).toMatch(
      /^fault: it counts \d+ tokens read and 1 written/,
    );
  });

  it("is found when it breaks at a long answer, which is no stop", async () => {
    const instead: Instead = (question, { max_tokens }) =>
      isLong(question) && Number(max_tokens) > 100
        ? { status: 500, body: { error: { message: "out of memory" } } }
        : null;
    expect(await foundAt("stop", { instead })).toMatch(/^fault: a long answer breaks off: .*500/);
  });

  it("is not praised for refusing a wrong name when it has only broken there", async () => {
    const at =
      (answer: "hangs up" | number): Instead =>
      (_question, sent) =>
        sent.model === MODEL_ID
          ? null
          : answer === "hangs up"
            ? answer
            : { status: answer, body: { error: { message: "busy" } } };
    expect(await foundAt("stranger", { instead: at("hangs up") })).toMatch(/^note: it breaks/);
    expect(await foundAt("stranger", { instead: at(503) })).toMatch(/^note: it breaks/);
    expect(await foundAt("stranger", { instead: at(400) })).toMatch(/^good/);
  });
});

it("asks a slow computer for no more than it needs", async () => {
  const server = await played(ollama);
  await findings(adapterTo(ollama, server));
  const most = server.bodies.map(({ max_tokens }) => Number(max_tokens));
  expect(most).toHaveLength(8);
  // The long one is stopped after its second piece. The limit, the question after the stop and the wrong name need a few words.
  expect(most.filter((limit) => limit > 16)).toHaveLength(5);
});

it("asks a model that takes levels with the least of them, as a run asks", async () => {
  const server = await played(ollama);
  const leveled = { ...model, efforts: ["low", "high", "max"] as const };
  const found: string[] = [];
  const signal = new AbortController().signal;
  for await (const one of conformanceOf(adapterTo(ollama, server), leveled, signal))
    found.push(one.check);
  expect(found.length).toBeGreaterThan(0);
  const sent = server.bodies.map(({ reasoning_effort }) => reasoning_effort);
  expect(sent.length).toBeGreaterThan(0);
  expect(new Set(sent)).toEqual(new Set(["low"]));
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

// A server that knows only the chat form does not know `/responses` either, and answers it with one of these. The check says the way out:
// the form of chat completions, which the person sets up with a flag of the command line.
it.each([404, 405, 501])(
  "says the way out when the address of the second form answers %s",
  async (status) => {
    const refusal = { error: { message: "no such route" } };
    const headers = { "content-type": "application/json" };
    const server = await rawServer({ status, headers, body: JSON.stringify(refusal) });
    const found = await findings(
      openAiResponses({ id: "near", baseUrl: `${server.url}/v1`, models }),
    );
    const pieces = found.find(({ check }) => check === "pieces");
    expect(pieces?.outcome).toBe("fault");
    expect(pieces?.detail).toContain("--form openai");
    expect(server.seen.map(({ url }) => url)).toContain("/v1/responses");
  },
);

it("does not say the way out to a server of the chat form, which has no /responses to refuse", async () => {
  const headers = { "content-type": "application/json" };
  const server = await rawServer({ status: 404, headers, body: "{}" });
  const found = await findings(
    openAiCompatible({ id: "near", baseUrl: `${server.url}/v1`, models }),
  );
  expect(JSON.stringify(found)).not.toContain("--form openai");
});
