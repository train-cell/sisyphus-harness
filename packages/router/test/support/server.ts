/** A model server on the loopback address that tells what the test gives it, in the words of the real ones. */
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export type Answers = Readonly<Record<string, unknown>>;

const open = new Set<Server>();

export interface FakeServer {
  readonly baseUrl: string;
  readonly asked: string[];
  answers: Answers;
}

export async function serve(answers: Answers): Promise<FakeServer> {
  const fake = { baseUrl: "", asked: [] as string[], answers };
  const server = createServer(async (request, response) => {
    const path = request.url ?? "";
    fake.asked.push(`${request.method} ${path} ${await bodyOf(request)}`.trimEnd());
    const answer = fake.answers[path];
    response.statusCode = answer === undefined ? 404 : 200;
    response.setHeader("content-type", "application/json");
    response.end(typeof answer === "string" ? answer : JSON.stringify(answer ?? { error: "no" }));
  });
  open.add(server);
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", done);
  });
  fake.baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  return fake;
}

async function bodyOf(request: IncomingMessage): Promise<string> {
  let text = "";
  for await (const piece of request) text += String(piece);
  return text;
}

export async function closeServers(): Promise<void> {
  for (const server of open) {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
  open.clear();
}

const listed = (id: string, owned_by: string, more: object = {}) => ({
  object: "list",
  data: [{ id, object: "model", created: 1_735_142_223, owned_by, ...more }],
});

/** The answers of each server as its documentation shows them. */
export const OLLAMA = (id: string, digest: string, more: object = {}): Answers => ({
  "/v1/models": listed(id, "library"),
  "/api/tags": {
    models: [
      {
        name: id,
        model: id,
        digest,
        details: { family: "qwen3", quantization_level: "Q4_K_M" },
        ...more,
      },
    ],
  },
  "/api/ps": { models: [] },
  "/api/show": {
    model_info: { "general.architecture": "qwen3", "qwen3.context_length": 262_144 },
  },
});

export const LM_STUDIO = (id: string, more: object = {}): Answers => ({
  "/v1/models": listed(id, "organization_owner"),
  "/api/v0/models": {
    data: [
      {
        ...{ id, object: "model", type: "llm", publisher: "lmstudio-community", arch: "qwen3" },
        ...{ compatibility_type: "mlx", quantization: "4bit", state: "not-loaded" },
        ...{ max_context_length: 131_072, ...more },
      },
    ],
  },
});

export const LLAMA_CPP = (id: string, bytes: number): Answers => ({
  "/v1/models": listed(id, "llamacpp", {
    meta: {
      vocab_type: 2,
      n_vocab: 128_256,
      n_ctx_train: 131_072,
      n_params: 8_030_261_312,
      size: bytes,
    },
  }),
  "/props": {
    default_generation_settings: { id: 0, n_ctx: 16_384 },
    total_slots: 1,
    model_path: "/somewhere/of/a/person/Κάποιο-Q4_K_M.gguf",
  },
});

export const VLLM = (id: string): Answers => ({
  "/v1/models": listed(id, "vllm", { root: "/data/models/qwen3-32b", max_model_len: 40_960 }),
});
