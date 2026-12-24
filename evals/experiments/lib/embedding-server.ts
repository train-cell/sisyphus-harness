/**
 * A played embedding model behind an address of this computer (plan §11.6 E4). A real one would have to be downloaded and started. Which
 * texts are alike was written down by hand in a file, as a share of a few subjects for each text, and how long an answer takes stands there too.
 */
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { invalid, members, objectIn, texts } from "./settings.ts";

export const FORMAT = "vectors/1";
export const MODEL = "played";

export interface Vectors {
  readonly answerMs: number;
  /** The first one whose words a text contains counts. */
  readonly rules: readonly { readonly contains: string; readonly vector: readonly number[] }[];
}

export interface EmbeddingServer {
  readonly url: string;
  /** Texts that were turned into vectors. */
  readonly embedded: number;
  /** Texts for which the file has nothing. */
  readonly unknown: readonly string[];
  close(): Promise<void>;
}

export function readVectors(path: string): Vectors {
  const { format, answer_ms, subjects, texts: rules } = objectIn(path);
  if (format !== FORMAT || typeof answer_ms !== "number" || !Array.isArray(rules))
    throw invalid(`the vectors are not ${FORMAT}`);
  const names = texts(subjects, "subjects");
  return {
    answerMs: answer_ms,
    rules: rules.map((value: unknown) => {
      const { contains, vector } = members(value, "a vector");
      const shares = members(vector, "a vector: vector");
      if (typeof contains !== "string" || Object.keys(shares).some((one) => !names.includes(one)))
        throw invalid("a vector has the words that it is for, and shares of known subjects");
      return { contains, vector: names.map((name) => Number(shares[name] ?? 0)) };
    }),
  };
}

export async function startEmbeddingServer({ answerMs, rules }: Vectors): Promise<EmbeddingServer> {
  let embedded = 0;
  const unknown: string[] = [];
  const vectorOf = (text: string): readonly number[] | null => {
    const found = rules.find(({ contains }) => text.includes(contains));
    if (found === undefined) unknown.push(text);
    return found?.vector ?? null;
  };
  const answer = async (request: IncomingMessage): Promise<[number, unknown]> => {
    if (request.method === "GET" && request.url === "/v1/models")
      return [200, { object: "list", data: [{ id: MODEL, object: "model" }] }];
    if (request.method !== "POST" || request.url !== "/v1/embeddings") return [404, {}];
    const pieces: Buffer[] = [];
    for await (const piece of request) pieces.push(piece as Buffer);
    const { input } = JSON.parse(Buffer.concat(pieces).toString("utf8")) as { input: string[] };
    const vectors = input.map(vectorOf);
    embedded += input.length;
    await sleep(answerMs);
    if (vectors.includes(null)) return [422, { error: { message: "no vector for this text" } }];
    const data = vectors.map((embedding, index) => ({ object: "embedding", index, embedding }));
    return [200, { object: "list", model: MODEL, data }];
  };
  const server = createServer((request, response) => {
    answer(request)
      .catch((error: unknown): [number, unknown] => [400, { error: { message: String(error) } }])
      .then(([status, body]) => {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify(body));
      });
  });
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", done);
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    unknown,
    get embedded() {
      return embedded;
    },
    close: () =>
      new Promise((done) => {
        server.close(() => done());
        server.closeAllConnections();
      }),
  };
}
