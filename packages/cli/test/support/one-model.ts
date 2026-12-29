/** A model server of this computer that says what it has in memory, in the words of a real one. */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { type Answers, OLLAMA } from "../../../router/test/support/server.ts";

/** The answers of a server that has these models in memory. It knows `night:4b`. */
export const running = (...names: string[]): Answers => ({
  ...OLLAMA("night:4b", "sha256:aa"),
  "/api/ps": { models: names.map((name) => ({ name, size: 5e9 })) },
});

/** stands in: a server that keeps one model in memory, as Ollama does when there is room for one: a request for another one puts it out. */
export class OneModel {
  readonly #server: Server;
  /** Each address that was asked, in this order. */
  readonly asked: string[] = [];
  loaded: string[];

  constructor(...loaded: string[]) {
    this.loaded = loaded;
    this.#server = createServer(async (request, response) => {
      request.resume();
      const path = request.url ?? "";
      this.asked.push(path);
      if (path === "/v1/chat/completions") {
        this.loaded = ["night:4b"];
        const chunk = (more: object) =>
          `data: ${JSON.stringify({ id: "a", object: "chat.completion.chunk", model: "night:4b", ...more })}\n\n`;
        response.writeHead(200, { "content-type": "text/event-stream" });
        const choice = { index: 0, delta: { role: "assistant", content: "Ναι." } };
        response.write(chunk({ choices: [choice] }));
        response.write(chunk({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }));
        const usage = { prompt_tokens: 9, completion_tokens: 2, total_tokens: 11 };
        response.end(`${chunk({ choices: [], usage })}data: [DONE]\n\n`);
        return;
      }
      const answer = running(...this.loaded)[path];
      response.writeHead(answer === undefined ? 404 : 200, { "content-type": "application/json" });
      response.end(JSON.stringify(answer ?? {}));
    });
  }

  /** It begins, and this is the file of the models of a home that works with it. */
  async settings(): Promise<object> {
    await new Promise<void>((done) => this.#server.listen(0, "127.0.0.1", done));
    const base_url = `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}/v1`;
    const models = [{ id: "night:4b", context_window: 64_000, max_output_tokens: 1_024 }];
    const providers = [{ id: "here", dialect: "openai", base_url, models }];
    return { default: "here/night:4b", providers };
  }

  times(path: string): number {
    return this.asked.filter((one) => one === path).length;
  }

  close(): Promise<void> {
    this.#server.closeAllConnections();
    return new Promise((done) => this.#server.close(() => done()));
  }
}
