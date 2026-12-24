/** Who a model is, as its server tells it. What nobody says is unknown, and another content is another model (plan §8.1, J2). */
import { afterEach, describe, expect, it } from "vitest";
import { readFacts } from "../../src/profiles/facts.ts";
import {
  type Answers,
  closeServers,
  LLAMA_CPP,
  LM_STUDIO,
  OLLAMA,
  serve,
  VLLM,
} from "../support/server.ts";

afterEach(closeServers);
const never = new AbortController().signal;
const [ONE, TWO] = ["a", "b"].map((letter) => letter.repeat(64)) as [string, string];

async function facts(answers: Answers, modelId: string) {
  const server = await serve(answers);
  const read = () => readFacts({ provider: "local", baseUrl: server.baseUrl, modelId }, never);
  return { server, read, first: await read() };
}

describe("the facts of a model", () => {
  it("come from Ollama: the digest, and only the window that a loaded model really has", async () => {
    const { server, read, first } = await facts(OLLAMA("qwen3:8b", ONE), "qwen3:8b");
    expect(first).toMatchObject({
      family: "ollama",
      revision: ONE,
      version: ONE,
      quantization: "Q4_K_M",
      context_window: null,
      trained_window: 262_144,
      sent_to: null,
    });
    expect(first.unknown).toEqual([
      { what: "context_window", why: expect.stringContaining("cuts a longer request") },
    ]);
    expect(server.asked.filter((line) => line.startsWith("POST"))).toEqual([
      'POST /api/show {"model":"qwen3:8b"}',
    ]);
    const loaded = { "/api/ps": { models: [{ name: "qwen3:8b", context_length: 32_768 }] } };
    server.answers = { ...server.answers, ...loaded };
    expect(await read()).toMatchObject({ context_window: 32_768, unknown: [], version: ONE });
  });

  it("say when a server on this computer hands the words on to another one", async () => {
    const more = { remote_model: "big", remote_host: "https://models.example:443" };
    const { first } = await facts(OLLAMA("big:cloud", ONE, more), "big:cloud");
    expect(first.sent_to).toBe("https://models.example:443");
  });

  it("do not call a model local when its server does not say where it works", async () => {
    const { "/api/tags": _none, ...silent } = OLLAMA("big:cloud", ONE);
    const { server, read, first } = await facts(silent, "big:cloud");
    expect(first).toMatchObject({ family: "ollama", revision: null });
    expect(first.sent_to).toContain("has not said");
    // It is asked again, because a server that has much to do is silent for a moment.
    expect(server.asked.filter((line) => line === "GET /api/tags").length).toBeGreaterThan(1);
    server.answers = OLLAMA("big:cloud", ONE);
    expect(await read()).toMatchObject({ revision: ONE, sent_to: null });
  });

  it("come from LM Studio, llama.cpp and vLLM in their own words, without a path of the person", async () => {
    const studio = await facts(
      LM_STUDIO("qwen3-8b", { state: "loaded", loaded_context_length: 4_096 }),
      "qwen3-8b",
    );
    expect(studio.first).toMatchObject({
      ...{ family: "lm-studio", revision: null, quantization: "4bit" },
      ...{ context_window: 4_096, trained_window: 131_072 },
    });
    const llama = await facts(LLAMA_CPP("Κάποιο", 4_912_898_304), "Κάποιο");
    expect(llama.first).toMatchObject({
      ...{ family: "llama-cpp", quantization: null },
      ...{ context_window: 16_384, trained_window: 131_072 },
    });
    expect(JSON.stringify(llama.first)).not.toContain("person");
    const vllm = await facts(VLLM("qwen3-32b"), "qwen3-32b");
    expect(vllm.first).toMatchObject({ family: "vllm", context_window: 40_960 });
    for (const { first } of [studio, llama, vllm]) {
      expect(first.version).toMatch(/^unreported-[0-9a-f]{16}$/);
      expect(first.unknown.map(({ what }) => what)).toContain("revision");
    }
  });

  it("have another version when the content behind the same name is another one", async () => {
    const ollama = await facts(OLLAMA("qwen3:8b", ONE), "qwen3:8b");
    ollama.server.answers = OLLAMA("qwen3:8b", TWO);
    expect((await ollama.read()).version).toBe(TWO);
    const llama = await facts(LLAMA_CPP("m", 100), "m");
    expect((await llama.read()).version).toBe(llama.first.version);
    llama.server.answers = LLAMA_CPP("m", 101);
    expect((await llama.read()).version).not.toBe(llama.first.version);
    const studio = await facts(LM_STUDIO("m"), "m");
    // Loading a model is no change of it.
    studio.server.answers = LM_STUDIO("m", { state: "loaded", loaded_context_length: 8_192 });
    expect((await studio.read()).version).toBe(studio.first.version);
    studio.server.answers = LM_STUDIO("m", { quantization: "6bit" });
    expect((await studio.read()).version).not.toBe(studio.first.version);
  });

  it("are not taken from a model with almost the same name", async () => {
    const { first } = await facts(OLLAMA("qwen3:8b-instruct", ONE), "qwen3:8b");
    expect(first).toMatchObject({ family: "ollama", revision: null, quantization: null });
  });

  it("are known without a list too, by the question that only this server answers", async () => {
    const { "/v1/models": _none, ...ollama } = OLLAMA("μοντέλο", ONE);
    expect((await facts(ollama, "μοντέλο")).first).toMatchObject({
      ...{ family: "ollama", revision: ONE },
    });
  });

  it.each([
    ["nothing", {}],
    ["no JSON", { "/v1/models": "<html>" }],
    ["a name twice", { "/v1/models": '{"data":[],"data":[]}' }],
    ["other types", { "/v1/models": { data: [null, 5, { id: "m", max_model_len: "many" }] } }],
    ["a window of nothing", { "/v1/models": { data: [{ id: "m", max_model_len: 0 }] } }],
  ])("are all unknown when the server says %s", async (_what, answers) => {
    const { first } = await facts(answers as Answers, "m");
    expect(first).toMatchObject({
      ...{ family: "local", revision: null, quantization: null, context_window: null },
    });
    expect(first.unknown).toHaveLength(3);
  });

  it("are not asked outside this computer", async () => {
    const place = { provider: "cloud", baseUrl: "https://models.example/v1", modelId: "big" };
    const first = await readFacts(place, never);
    expect(first).toMatchObject({ family: "remote", revision: null, context_window: null });
    expect(first.unknown[0]?.why).toContain("a request to the outside");
    const other = await readFacts({ ...place, provider: "other" }, never);
    expect(other.version).not.toBe(first.version);
  });

  it("have another version when the same name leads to another address", async () => {
    const place = { provider: "cloud", baseUrl: "https://models.example/v1", modelId: "big" };
    const { version } = await readFacts(place, never);
    for (const baseUrl of ["https://other.example/v1", "https://models.example/other/v1"])
      expect((await readFacts({ ...place, baseUrl }, never)).version).not.toBe(version);
    for (const baseUrl of ["https://models.example/v1/", "https://MODELS.example:443/v1"])
      expect((await readFacts({ ...place, baseUrl }, never)).version).toBe(version);
    // A server that names the content of the model has said more than an address can.
    const [one, two] = [await serve(OLLAMA("m", ONE)), await serve(OLLAMA("m", ONE))];
    const read = ({ baseUrl }: typeof one) =>
      readFacts({ provider: "local", baseUrl, modelId: "m" }, never);
    expect((await read(one)).version).toBe((await read(two)).version);
  });

  it("stop when the person stops", async () => {
    const server = await serve({});
    const stopped = AbortSignal.abort(new Error("stop"));
    const place = { provider: "local", baseUrl: server.baseUrl, modelId: "m" };
    await expect(readFacts(place, stopped)).rejects.toThrow("stop");
  });
});
