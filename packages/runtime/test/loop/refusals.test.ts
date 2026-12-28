/** An answer with a defect: nothing of it runs, the model hears why, and the run goes on (plan 7.1 step 3, H4). */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import {
  anthropicSse,
  closeRawServers,
  openaiSse,
  piece,
  rawServer,
} from "../support/raw-server.ts";
import {
  adapterFor,
  args,
  call,
  calls,
  closeReplays,
  DIALECTS,
  replay,
  says,
  text,
} from "../support/replay.ts";
import { closePlaces, closeTasks, lines, OLD_NOTE, payloads, run } from "../support/task.ts";

afterEach(async () => {
  await closeReplays();
  await closeRawServers();
});
afterEach(closePlaces);
afterAll(closeTasks);

const edit = (id: string, value: unknown) => [call(id, "write"), args(value)];
const use1 = { output_tokens: 1 };
const good = { ...OLD_NOTE, text: "νέο" };

describe.each(DIALECTS)("through %s", (dialect) => {
  it.each<[string, unknown[], string]>([
    ["ERR_JSON_DUPLICATE_KEY", edit("c2", '{"path":"note.md","text":"a","text":"β"}'), "tool_use"],
    ["ERR_JSON_NUMBER", edit("c2", '{"path":"note.md","text":NaN}'), "tool_use"],
    ["ERR_JSON_NUMBER", edit("c2", '{"path":"note.md","text":1e999}'), "tool_use"],
    ["ERR_JSON_SYNTAX", edit("c2", '{"path":"note.md","text":"a"'), "tool_use"],
    ["ERR_TOOL_ARGUMENTS", edit("c2", { path: "note.md" }), "tool_use"],
    ["ERR_TOOL_ARGUMENTS", edit("c2", { path: "note.md", text: 5 }), "tool_use"],
    ["ERR_TOOL_UNKNOWN", [call("c2", "διαγραφή"), args({})], "tool_use"],
    ["ERR_CALL_ID_DUPLICATE", edit("c1", good), "tool_use"],
    ["ERR_ANSWER_LENGTH", edit("c2", good), "length"],
  ])("%s: the good call beside it does not run either", async (code, faulty, finish) => {
    const { adapter, server } = await replay(dialect, [
      { chunks: [...edit("c1", good), ...faulty], finish },
      calls(...edit("c3", good)),
      says(text("Έτοιμο")),
    ]);
    const { receipt, events, effects, at } = await run(adapter);
    expect(receipt.terminal_state).toBe("succeeded");
    // Only the call of the second answer ran.
    expect(effects).toMatchObject([{ kind: "file_write", target: "note.md", state: "confirmed" }]);
    expect(at.text("note.md")).toBe("νέο");
    const results = payloads(events, "tool_result");
    expect(results.map((result) => result.ok)).toEqual([false, false, true]);
    expect(results.slice(0, 2).map((result) => result.code)).toContain(code);
    // The person does not read that the good call had the mistake of the other one.
    if (!["ERR_CALL_ID_DUPLICATE", "ERR_ANSWER_LENGTH"].includes(code))
      expect(results[0]?.code).toBe("ERR_ANSWER_REFUSED");
    expect(payloads(events, "tool_start")).toHaveLength(1);
    expect(payloads(events, "answer")[0]?.refused).toBe(code);
    const told = server.player.requests[1]?.request.messages.slice(-2) ?? [];
    expect(told).toHaveLength(2);
    for (const message of told) expect(message.text).toContain(code);
  });

  it("an answer that was cut without a call gets a message, and the run goes on", async () => {
    const { adapter, server } = await replay(dialect, [
      { chunks: [text("Μια μεγάλη απάντηση που δεν")], finish: "length" },
      says(text("Μικρή απάντηση")),
    ]);
    const { receipt, answer, events } = await run(adapter);
    expect(receipt.terminal_state).toBe("succeeded");
    expect(answer).toBe("Μικρή απάντηση");
    expect(server.player.requests[1]?.request.messages.at(-1)?.text).toContain("ERR_ANSWER_LENGTH");
    expect(payloads(events, "input").map((input) => input.role)).toEqual([
      "system",
      "user",
      "program",
    ]);
  });

  it("an empty answer is no answer", async () => {
    const { adapter } = await replay(dialect, [says(text(" \n")), says(text("Ναι"))]);
    const { answer, events } = await run(adapter);
    expect(answer).toBe("Ναι");
    expect(payloads(events, "answer")[0]?.refused).toBe("ERR_ANSWER_EMPTY");
  });

  it("an answer that was too large is not kept, and the model hears of it", async () => {
    const turns = [says(text("α".repeat(40_000))), says(text("Μικρή"))];
    const { adapter, server } = await replay(dialect, turns, { maxResponseBytes: 20_000 });
    const { answer, events } = await run(adapter);
    expect(answer).toBe("Μικρή");
    expect(payloads(events, "answer")[0]?.refused).toBe("ERR_ANSWER_TOO_LARGE");
    const second = JSON.stringify(server.player.requests[1]?.request.messages);
    expect(second).toContain("ERR_ANSWER_TOO_LARGE");
    expect(second).not.toContain("αααααααααα");
  });

  it("the same defect three times ends the run, and the second time asks for something else", async () => {
    const broken = calls(...edit("c1", '{"path":"note.md","path":"b"}'));
    const { adapter, server } = await replay(dialect, [broken, broken, broken, says(text("no"))]);
    const { receipt, effects } = await run(adapter);
    expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "repeated_failure" });
    expect(server.player.requests).toHaveLength(3);
    const last = (n: number) => server.player.requests[n]?.request.messages.at(-1)?.text;
    expect(last(1)).not.toContain("Do something different");
    expect(last(2)).toContain("Do something different");
    expect(effects).toEqual([]);
  });

  it("the same defect three times ends the run, also when there is no call that could say it", async () => {
    const cut = { chunks: [text("Μια μεγάλη")], finish: "length" };
    const { adapter, server } = await replay(dialect, [cut, cut, cut, says(text("no"))]);
    const { receipt } = await run(adapter);
    expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "repeated_failure" });
    expect(server.player.requests).toHaveLength(3);
    const last = (n: number) => server.player.requests[n]?.request.messages.at(-1)?.text;
    expect(last(1)).not.toContain("Do something different");
    expect(last(2)).toContain("Do something different");
  });

  it("a good answer in between starts both counts again", async () => {
    const cut = { chunks: [text("Μια μεγάλη")], finish: "length" };
    const good = (n: number) => calls(call(`r${n}`, "read"), args({ path: "note.md" }));
    const turns = [1, 2, 3, 4, 5].flatMap((n) => [cut, good(n)]);
    const { adapter } = await replay(dialect, [...turns, says(text("Ναι"))]);
    expect((await run(adapter)).answer).toBe("Ναι");
  });

  it("five answers in a row, each with another defect, end the run", async () => {
    const turns = [1, 2, 3, 4, 5, 6].map((n) => calls(call(`c${n}`, `missing_${n}`), args({})));
    const { adapter, server } = await replay(dialect, turns);
    const { receipt } = await run(adapter);
    expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "answers_refused" });
    expect(server.player.requests).toHaveLength(5);
  });
});

describe("what the vendor adapter would have repaired", () => {
  it.each([
    ["tool_calls", openaiSse([{ content: "Διορθώνω τώρα." }], "tool_calls"), "openai"],
    ["function_call", openaiSse([{ content: "Διορθώνω τώρα." }], "function_call"), "openai"],
    [
      "tool_use",
      anthropicSse([
        { type: "message_start", message: { id: "m", usage: { input_tokens: 1 } } } as never,
        {
          type: "content_block_start",
          index: 0,
          content_block: { type: "text", text: "" },
        } as never,
        {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "Διορθώνω τώρα." },
        } as never,
        { type: "content_block_stop", index: 0 } as never,
        {
          type: "message_delta",
          delta: { stop_reason: "tool_use" },
          usage: { output_tokens: 1 },
        } as never,
        { type: "message_stop" },
      ]),
      "anthropic",
    ],
  ] as const)(
    "an answer that ends with %s and has no call is not the end of the work",
    async (_finish, body, dialect) => {
      const server = await rawServer({ body });
      const { receipt, events } = await run(adapterFor(dialect, server.url));
      expect(payloads(events, "answer")[0]?.refused).toBe("ERR_CALL_CUT");
      expect(JSON.stringify(JSON.parse(server.seen[1]?.body ?? "{}").messages.at(-1))).toContain(
        "ERR_CALL_CUT",
      );
      expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "repeated_failure" });
    },
  );

  it("a letter that came in two halves is whole, and a half that stays alone breaks nothing", async () => {
    const [high, low] = ["\ud83d", "\ude00"];
    const words = [
      { content: `Γεια ${high}` },
      { content: `${low}!` },
      { content: ` τέλος ${high}` },
    ];
    const odd = [
      piece(0, `a${high}`, `write${high}`, `{"path":"${high}"}`),
      piece(1, "b", "write", `{"path":"note.md","text":"${high}`),
      piece(1, undefined, undefined, `${low}"}`),
    ];
    const server = await rawServer(
      { body: openaiSse([...words, ...odd], "tool_calls") },
      {
        body: openaiSse(
          [
            piece(0, "c", "write", `{"path":"σωστό.md","text":"${high}`),
            piece(0, undefined, undefined, `${low}"}`),
          ],
          "tool_calls",
        ),
      },
      { body: openaiSse(words, "stop") },
    );
    const { answer, receipt, events, at } = await run(adapterFor("openai", server.url));
    expect(receipt.terminal_state).toBe("succeeded");
    expect(answer).toBe("Γεια 😀! τέλος \ufffd");
    const frames = payloads(events, "token_delta").map((frame) => frame.text);
    expect(frames.join("")).toBe(`${answer}${answer}`);
    expect(frames.every((frame) => String(frame).isWellFormed())).toBe(true);
    expect(at.text("σωστό.md")).toBe("😀");
    expect(server.seen.every(({ body }) => !body.includes("\\ud83d"))).toBe(true);
  });

  it("Anthropic: a text block that begins with no text breaks nothing", async () => {
    const answer = (text: unknown) => ({
      body: anthropicSse([
        { type: "message_start", message: { id: "m", usage: { input_tokens: 1 } } } as never,
        { type: "content_block_start", index: 0, content_block: { type: "text", text } } as never,
        { type: "content_block_stop", index: 0 } as never,
        { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: use1 } as never,
        { type: "message_stop" },
      ]),
    });
    const server = await rawServer(answer({ a: 1 }), answer(5), answer("Έτοιμο"));
    const result = await run(adapterFor("anthropic", server.url));
    expect(result.answer).toBe("Έτοιμο");
    expect(payloads(result.events, "answer").map((event) => event.refused)).toEqual([
      "ERR_ANSWER_EMPTY",
      "ERR_ANSWER_EMPTY",
      undefined,
    ]);
  });

  it("Anthropic: a thought without words does not break the next request", async () => {
    const thought = anthropicSse([
      { type: "message_start", message: { id: "m", usage: { input_tokens: 1 } } } as never,
      { type: "content_block_start", index: 0, content_block: { type: "thinking" } } as never,
      { type: "content_block_stop", index: 0 } as never,
      { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: use1 } as never,
      { type: "message_stop" },
    ]);
    const server = await rawServer({ body: thought });
    const { receipt } = await run(adapterFor("anthropic", server.url));
    expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "repeated_failure" });
    expect(server.seen).toHaveLength(3);
  });

  it("OpenAI: arguments that came as an object are not lost", async () => {
    const whole = { path: "νέο.md", text: "από αντικείμενο" };
    const asObject = (index: number, name: string, value: unknown) => ({
      tool_calls: [{ index, id: `c${index}`, function: { name, arguments: value } }],
    });
    // The second call waits for the first one, so a first one that got lost would hold the run forever.
    const both = [asObject(0, "read", { path: "note.md" }), asObject(1, "write", whole)];
    const server = await rawServer(
      { body: openaiSse([asObject(0, "write", [whole])], "tool_calls") },
      { body: openaiSse(both, "tool_calls") },
      { body: openaiSse([{ content: "Εντάξει" }], "stop") },
    );
    const { events, at } = await run(adapterFor("openai", server.url));
    expect(payloads(events, "answer").map((answer) => answer.refused)).toEqual([
      "ERR_ARGUMENTS_NOT_OBJECT",
      undefined,
      undefined,
    ]);
    expect(at.text("νέο.md")).toBe("από αντικείμενο");
    expect(payloads(events, "tool_result").map((result) => result.ok)).toEqual([false, true, true]);
  });

  it("OpenAI: two calls at one position do not run as one", async () => {
    const mixed = openaiSse(
      [piece(0, "a", "write", '{"path":"note.md",'), piece(0, "b", "write", '"text":"x"}')],
      "tool_calls",
    );
    const server = await rawServer(
      { body: mixed },
      { body: openaiSse([{ content: "Εντάξει" }], "stop") },
    );
    const { receipt, events, effects } = await run(adapterFor("openai", server.url));
    expect(receipt.terminal_state).toBe("succeeded");
    expect(effects).toEqual([]);
    expect(payloads(events, "tool_result").map((result) => result.code)).toEqual([
      "ERR_CALL_MIXED",
    ]);
  });

  it("OpenAI: a call without an ID gets one before it is sent back", async () => {
    const body = openaiSse([piece(0, undefined, "write", JSON.stringify(good))], "tool_calls");
    const server = await rawServer({ body }, { body: openaiSse([{ content: "Εντάξει" }], "stop") });
    const { effects } = await run(adapterFor("openai", server.url));
    expect(effects).toEqual([]);
    const sent = JSON.parse(server.seen[1]?.body ?? "{}");
    expect(sent.messages.at(-1)).toMatchObject({ role: "tool", tool_call_id: "call_1_1" });
    expect(sent.messages.at(-1).content).toContain("ERR_CALL_ID_MISSING");
    expect(sent.messages.at(-2).tool_calls[0].id).toBe("call_1_1");
  });

  it("Anthropic: a call whose block never stopped does not run", async () => {
    const body = anthropicSse([
      { type: "message_start", message: { id: "m", usage: { input_tokens: 1 } } } as never,
      {
        type: "content_block_start",
        index: 0,
        content_block: { type: "tool_use", id: "a", name: "write", input: {} },
      } as never,
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "input_json_delta", partial_json: JSON.stringify(good) },
      } as never,
      {
        type: "message_delta",
        delta: { stop_reason: "tool_use" },
        usage: { output_tokens: 1 },
      } as never,
      { type: "message_stop" },
    ]);
    const server = await rawServer({ body });
    const { receipt, events, effects } = await run(adapterFor("anthropic", server.url), {
      contract: { caps: { max_turns: 1 } },
    });
    expect(effects).toEqual([]);
    expect(payloads(events, "tool_result").map((result) => result.code)).toEqual(["ERR_CALL_CUT"]);
    expect(receipt.terminal_state).toBe("budget_exhausted");
  });

  it("two calls with the same ID are sent back with two IDs, as every provider wants it", async () => {
    const twice = [piece(0, "a", "write", "{}"), piece(1, "a", "write", "{}")];
    const server = await rawServer(
      { body: openaiSse(twice, "tool_calls") },
      { body: openaiSse([{ content: "Εντάξει" }], "stop") },
    );
    const { events } = await run(adapterFor("openai", server.url));
    const sent = JSON.parse(server.seen[1]?.body ?? "{}");
    const answers = sent.messages.filter((message: { role: string }) => message.role === "tool");
    expect(answers.map((message: { tool_call_id: string }) => message.tool_call_id)).toEqual([
      "a",
      "a_2",
    ]);
    expect(lines(events).at(-1)).toBe("done succeeded");
  });
});
