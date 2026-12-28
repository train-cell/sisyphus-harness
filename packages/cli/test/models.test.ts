/** The file of the models, and the question to a model server on this computer (plan 5.4, 7.7, H12). */
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { askPort, askPorts } from "../src/models/ask-port.ts";
import { findModel, isLoopback, modelsIn, NO_MODELS } from "../src/models/settings.ts";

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
      most_tokens_per_picture: null,
      efforts: null,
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
    // This program would ask the right server. The kernel reads the letters, and calls each of them an address of somebody else.
    ...["127.1", "127.0.0.01", "127.0.0.1.", "0x7f.0.0.1", "2130706433"].map((host) => [
      `this computer written as ${host}`,
      file({ base_url: `http://${host}:9/v1` }),
      "write 127.0.0.1",
    ]),
    [
      "this computer written as a long number",
      file({ base_url: "http://[0:0:0:0:0:0:0:1]:9/v1" }),
      "write [::1]",
    ],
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
    [
      "a picture that costs nothing",
      file({ models: [{ id: "org/μοντέλο", most_tokens_per_picture: 0 }] }),
      "most_tokens_per_picture",
    ],
    // The kernel takes neither of them, so the run would work, cost money, and have no end.
    ["a model that is called like all of them", file({ models: [{ id: "*" }] }), "every model"],
    ["a model with two lines in its name", file({ models: [{ id: "a\nb" }] }), "letters"],
    ["a wrong port", file({}, { ask_ports: [70_000] }), "no port"],
  ])("is refused as a whole with %s", (_name, text, why) => {
    expect(() => modelsIn(text)).toThrow(why);
  });

  /** No key of anybody: twice the same letters and digits, some of them large as in the keys of many providers. */
  const KEY = `sk-live-${"a1B2c3D4e5".repeat(3)}`;
  it.each([
    ["the file", file({}, { [KEY]: true })],
    ["a provider", file({ [KEY]: true })],
    ["the id of a provider", file({ id: KEY.toLowerCase() }, { default: null })],
    ["a model", file({ models: [{ id: "org/μοντέλο", [KEY]: 1 }] })],
    ["the default model", file({}, { default: KEY })],
    ["the models of the routing", file({}, { routing: { models: [KEY] } })],
    ["the planner", file({}, { routing: { models: ["home/org/μοντέλο"], planner: KEY } })],
  ])("does not repeat a key that stands as a name in %s", (_name, text) => {
    const said = (() => {
      try {
        return `taken: ${JSON.stringify(modelsIn(text))}`;
      } catch (error) {
        return (error as Error).message;
      }
    })();
    expect(said).toContain("looks like a key");
    expect(said.toLowerCase()).not.toContain(KEY.toLowerCase());
  });

  it.each(["http://LOCALHOST:9/v1", "http://127.0.0.2:9/v1", "http://[::1]/v1/"])(
    "takes %s, as the kernel does",
    (base_url) => {
      expect(modelsIn(file({ base_url })).providers).toHaveLength(1);
    },
  );

  it.each([
    ["http://127.0.0.1:9/v1", true],
    ["http://127.1:9/v1", true],
    ["http://127.8.9.1/v1", true],
    ["http://[::1]:9/v1", true],
    ["http://LOCALHOST:9/v1", true],
    ["https://localhost/v1", true],
    ["https://localhost.example.com/v1", false],
    ["https://127.0.0.1.example.com/v1", false],
    ["https://127.0.0.1@example.com/v1", false],
    ["https://models.example/127.0.0.1", false],
    // It reaches this computer on some systems, and every one of its networks listens there.
    ["https://0.0.0.0:9/v1", false],
    ["https://10.0.0.1/v1", false],
    // Whoever keeps the names of a network says where a name leads.
    ["https://my-computer.local/v1", false],
  ])("%s counts as this computer: %s", (address, isHere) => {
    expect(isLoopback(new URL(address))).toBe(isHere);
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
