/** The file of the models, and the question to a model server on this computer (plan 5.4, 7.7, H12). */
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { askPort, askPorts } from "../src/models/ask-port.ts";
import { findModel, modelsIn, NO_MODELS } from "../src/models/settings.ts";

const servers: Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
});

async function serve(listener: RequestListener): Promise<number> {
  const server = createServer(listener);
  servers.push(server);
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", done);
  });
  return (server.address() as AddressInfo).port;
}

const never = new AbortController().signal;
const provider = (more: object = {}) => ({
  id: "home",
  dialect: "openai",
  base_url: "http://127.0.0.1:11434/v1",
  models: [{ id: "org/μοντέλο" }],
  ...more,
});
const file = (more: object = {}, rest: object = {}) =>
  JSON.stringify({ default: "home/org/μοντέλο", providers: [provider(more)], ...rest });

describe("config/models.json", () => {
  it("names providers and models, and says null for what nobody knows", () => {
    const { default: chosen, providers } = modelsIn(file());
    expect(chosen).toBe("home/org/μοντέλο");
    expect(findModel(providers, "home/org/μοντέλο")?.model).toEqual({
      id: "org/μοντέλο",
      context_window: null,
      max_output_tokens: null,
      price: null,
    });
    expect(modelsIn("{}")).toEqual(NO_MODELS);
  });

  it.each([
    ["no JSON", "{", "no JSON"],
    ["a name twice", '{"providers":[],"providers":[]}', "no JSON"],
    ["a list", "[]", "no object"],
    ["an unknown name", file({}, { modles: [] }), "modles"],
    ["a default that is not there", file({}, { default: "home/other" }), "home/other"],
    ["a key in place of its name", file({ secret: "Not A Name!" }), "name of a secret"],
    ["a key that could be a name", file({ secret: "3f7a90b1c2".repeat(3) }), "name of a secret"],
    [
      "a key in the address",
      file({ base_url: `https://${["user", "word"].join(":")}@models.example/v1` }),
      "A key",
    ],
    ["a plain address outside", file({ base_url: "http://models.example/v1" }), "https"],
    ["a name that only looks local", file({ base_url: "http://127.0.0.1.example/v1" }), "https"],
    [
      "a price without its day",
      file({
        models: [
          {
            id: "org/μοντέλο",
            price: { input_per_mtok: 1, cached_input_per_mtok: 1, output_per_mtok: 1 },
          },
        ],
      }),
      "as_of",
    ],
    [
      "a window that is no number",
      file({ models: [{ id: "org/μοντέλο", context_window: "128k" }] }),
      "context_window",
    ],
    // The kernel takes neither of them, so the run would work, cost money, and have no end.
    ["a model that is called like all of them", file({ models: [{ id: "*" }] }), "every model"],
    ["a model with two lines in its name", file({ models: [{ id: "a\nb" }] }), "letters"],
    ["a wrong port", file({}, { ask_ports: [70_000] }), "no port"],
  ])("is refused as a whole with %s", (_name, text, why) => {
    expect(() => modelsIn(text)).toThrow(why);
  });
});

describe("the question to a port", () => {
  it("finds the models, sends no key, and asks only for the list", async () => {
    const seen: string[] = [];
    const port = await serve((request, response) => {
      seen.push(`${request.method} ${request.url} ${request.headers.authorization ?? "no key"}`);
      response.end(
        JSON.stringify({ data: [{ id: "a", max_model_len: 32_768 }, { id: "β" }, { id: 7 }] }),
      );
    });
    expect(await askPorts([port, port], never)).toEqual([
      {
        port,
        base_url: `http://127.0.0.1:${port}/v1`,
        dialect: "openai",
        needsKey: false,
        models: [
          { id: "a", context_window: 32_768 },
          { id: "β", context_window: null },
        ],
      },
    ]);
    expect(seen).toEqual(["GET /v1/models no key"]);
  });

  it("says when the server wants a key", async () => {
    const port = await serve((_request, response) => response.writeHead(401).end());
    expect(await askPort(port, never)).toMatchObject({ needsKey: true, models: [] });
  });

  it.each<[string, RequestListener]>([
    ["a web page", (_q, response) => response.end("<html>")],
    ["another JSON", (_q, response) => response.end('{"ok":true}')],
    ["null", (_q, response) => response.end("null")],
    ["an error", (_q, response) => response.writeHead(500).end()],
    [
      "another address",
      (_q, response) => response.writeHead(302, { location: "http://127.0.0.1:9/" }).end(),
    ],
    [
      "an endless answer",
      (_q, response) => {
        const more = () => {
          while (response.write("x".repeat(65_536)));
          response.once("drain", more);
        };
        more();
      },
    ],
    ["silence", () => undefined],
  ])("takes %s for no model server", async (_name, listener) => {
    expect(await askPort(await serve(listener), never)).toBeNull();
  });

  it("finds nobody at a closed port, and stops when the person stops", async () => {
    const port = await serve(() => undefined);
    const stop = new AbortController();
    const asked = askPort(port, stop.signal);
    stop.abort(new Error("stopped"));
    await expect(asked).rejects.toThrow("stopped");
    await new Promise((done) => servers.splice(0)[0]?.close(done));
    expect(await askPort(port, never)).toBeNull();
  });
});
