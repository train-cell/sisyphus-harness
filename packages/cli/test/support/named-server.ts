/** A model server with a name and a digest, as Ollama has them. Its answers come from a replay, and a test can put another model behind the name. */
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { ReplayServer } from "@harness/testkit";

export interface NamedServer {
  readonly url: string;
  digest: string;
  /** The computer that the words are handed on to. */
  remote: string | null;
  /** The window that a loaded model has. */
  window: number | null;
  /** The key without which nobody gets an answer. */
  key: string | null;
  /** Hears, before the answer, that somebody asks which model this is. */
  onNamed: () => void;
  /** It takes a question and says nothing. `gone` comes when the one who asked has left. */
  isSlow: boolean;
  readonly gone: Promise<void>;
  /** What each question brought along: its headers. */
  readonly asked: IncomingHttpHeaders[];
  close(): Promise<void>;
}

export async function nameServer(replay: ReplayServer, id: string): Promise<NamedServer> {
  const left = Promise.withResolvers<void>();
  const state: Omit<NamedServer, "url" | "close"> = {
    ...{ digest: "a".repeat(64), remote: null, window: null, key: null, isSlow: false },
    ...{ asked: [], gone: left.promise, onNamed: () => undefined },
  };
  const answers: Record<string, () => unknown> = {
    "/v1/models": () => ({ data: [{ id, object: "model", owned_by: "library" }] }),
    "/api/tags": () => {
      state.onNamed();
      const model = { name: id, model: id, digest: state.digest };
      const one = { ...model, details: { quantization_level: "Q4_K_M" } };
      return { models: [state.remote === null ? one : { ...one, remote_host: state.remote }] };
    },
    "/api/ps": () => ({
      models: state.window === null ? [] : [{ name: id, context_length: state.window }],
    }),
    "/api/show": () => ({ model_info: {} }),
  };
  const server: Server = createServer(async (request, response) => {
    const answer = answers[request.url ?? ""];
    let body = "";
    for await (const piece of request) body += String(piece);
    if (answer !== undefined) {
      response.end(JSON.stringify(answer()));
      return;
    }
    state.asked.push(request.headers);
    if (state.key !== null && request.headers.authorization !== `Bearer ${state.key}`) {
      response.writeHead(401, { "content-type": "application/json" });
      const got = request.headers.authorization ?? "nothing";
      response.end(JSON.stringify({ error: { message: `this key is wrong: ${got}` } }));
      return;
    }
    if (state.isSlow) {
      response.writeHead(200, { "content-type": "text/event-stream" }).flushHeaders();
      response.on("close", left.resolve);
      return;
    }
    const said = await fetch(`${replay.url}${request.url}`, { method: "POST", body });
    response.writeHead(said.status, { "content-type": said.headers.get("content-type") ?? "" });
    for await (const piece of said.body ?? []) response.write(piece);
    response.end();
  });
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", done);
  });
  return Object.assign(state, {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: async () => {
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    },
  });
}
