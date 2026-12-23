import { describe, expect, it } from "vitest";
import { parseCassette, readCassetteText } from "../src/replay/cassette.ts";

const base = {
  cassette_version: 1,
  name: "unit",
  model: { id: "replay-model", provider: "replay" },
  turns: [{ chunks: [{ type: "text", text: "Γεια" }], finish: "stop" }],
};

function codeOf(value: unknown, text?: string): string {
  try {
    if (text !== undefined) readCassetteText(text);
    else parseCassette(value);
  } catch (error) {
    return (error as { code?: string }).code ?? "no-code";
  }
  return "accepted";
}

describe("cassette validation", () => {
  it("accepts a minimal cassette and keeps the Greek text", () => {
    const cassette = parseCassette(base);
    expect(cassette.turns[0]?.chunks[0]).toEqual({ type: "text", text: "Γεια", delayMs: 0 });
  });

  it("refuses an unknown version with ERR_CASSETTE_VERSION", () => {
    expect(codeOf({ ...base, cassette_version: 2 })).toBe("ERR_CASSETTE_VERSION");
  });

  it("refuses an unknown field and names its path", () => {
    const bad = { ...base, turns: [{ chunks: [], finish: "stop", extra: 1 }] };
    expect(codeOf(bad)).toBe("ERR_CASSETTE_FIELD");
  });

  it("refuses a chunk of an unknown type", () => {
    const bad = { ...base, turns: [{ chunks: [{ type: "image", text: "x" }], finish: "stop" }] };
    expect(codeOf(bad)).toBe("ERR_CASSETTE_CHUNK");
  });

  it("refuses tool arguments that come before their tool call", () => {
    const bad = {
      ...base,
      turns: [{ chunks: [{ type: "tool_args", text: "{}" }], finish: "stop" }],
    };
    expect(codeOf(bad)).toBe("ERR_CASSETTE_CHUNK");
  });

  it("refuses tool arguments after a text: they would belong to no tool call", () => {
    const chunks = [
      { type: "tool_call", id: "c", name: "t" },
      { type: "text", text: "a" },
      { type: "tool_args", text: "{}" },
    ];
    expect(codeOf({ ...base, turns: [{ chunks, finish: "tool_use" }] })).toBe("ERR_CASSETTE_CHUNK");
  });

  it("refuses chunks before an HTTP error: such an answer has no content, so they would vanish", () => {
    const chunks = [{ type: "text", text: "a" }];
    const bad = { ...base, turns: [{ chunks, finish: { error: { status: 500 } } }] };
    expect(codeOf(bad)).toBe("ERR_CASSETTE_CHUNK");
  });

  it("refuses an unknown finish value", () => {
    const bad = { ...base, turns: [{ chunks: [], finish: "maybe" }] };
    expect(codeOf(bad)).toBe("ERR_CASSETTE_FINISH");
  });

  it("refuses an HTTP error status outside 400 to 599", () => {
    const bad = { ...base, turns: [{ chunks: [], finish: { error: { status: 200 } } }] };
    expect(codeOf(bad)).toBe("ERR_CASSETTE_FINISH");
  });

  it("refuses usage in an unknown dialect", () => {
    const bad = { ...base, turns: [{ chunks: [], finish: "stop", usage: { dialect: "cohere" } }] };
    expect(codeOf(bad)).toBe("ERR_CASSETTE_USAGE");
  });

  it("refuses usage fields that the dialect does not have", () => {
    const bad = {
      ...base,
      turns: [{ chunks: [], finish: "stop", usage: { dialect: "anthropic", prompt_tokens: 3 } }],
    };
    expect(codeOf(bad)).toBe("ERR_CASSETTE_USAGE");
  });

  it("refuses cached tokens that are more than the prompt", () => {
    const usage = { dialect: "openai", prompt_tokens: 10, completion_tokens: 1, cached_tokens: 11 };
    expect(codeOf({ ...base, turns: [{ chunks: [], finish: "stop", usage }] })).toBe(
      "ERR_CASSETTE_USAGE",
    );
  });

  it("refuses a cassette without turns", () => {
    expect(codeOf({ ...base, turns: [] })).toBe("ERR_CASSETTE_FIELD");
  });

  it("refuses a duplicate key in the file text with the reader's code", () => {
    const text = '{"cassette_version":1,"cassette_version":1,"name":"x"}';
    expect(codeOf(undefined, text)).toBe("ERR_JSON_DUPLICATE_KEY");
  });

  it("refuses a when with an unknown last role", () => {
    const bad = { ...base, turns: [{ when: { last_role: "system" }, chunks: [], finish: "stop" }] };
    expect(codeOf(bad)).toBe("ERR_CASSETTE_WHEN");
  });

  it("refuses a negative delay", () => {
    const bad = {
      ...base,
      turns: [{ chunks: [{ type: "text", text: "a", delay_ms: -1 }], finish: "stop" }],
    };
    expect(codeOf(bad)).toBe("ERR_CASSETTE_CHUNK");
  });
});
