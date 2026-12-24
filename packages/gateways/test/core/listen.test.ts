/** The door on this computer: two addresses and one port, a time for each request, and no request that ends the program (plan H9, C). */
import { createServer, type Server } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  type Door,
  type ListenOptions,
  openDoor,
  portsFor,
  sendJson,
  type Trouble,
} from "../../src/core/listen.ts";
import { raw, requestBytes } from "../support/raw.ts";

const ends: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const end of ends.splice(0).reverse()) await end();
});

const open = async (over: Partial<ListenOptions> = {}): Promise<Door & { said: Trouble[] }> => {
  const said: Trouble[] = [];
  const door = await openDoor({
    ports: portsFor(undefined),
    timeLimitMs: 400,
    serve: async (_request, response, port) => sendJson(response, 200, { port }),
    fail: (response) => sendJson(response, 500, { error: "ours" }),
    note: (trouble) => said.push(trouble),
    ...over,
  });
  ends.push(() => door.close());
  return { ...door, said };
};

/** Another program that has a port on one address. */
const occupy = async (host: string, port = 0): Promise<number> => {
  const other: Server = createServer();
  await new Promise<void>((done, fail) => {
    other.once("error", fail);
    other.listen({ host, port, exclusive: true }, done);
  });
  ends.push(() => new Promise((done) => other.close(done)));
  const address = other.address();
  if (address === null || typeof address === "string") throw new Error("no port was given");
  return address.port;
};
const get = requestBytes("GET /", [
  ["host", "x"],
  ["connection", "close"],
]);

describe("the door", () => {
  it("answers on 127.0.0.1 and on ::1 with one port", async () => {
    const door = await open();
    expect(door.urls).toEqual([`http://127.0.0.1:${door.port}`, `http://[::1]:${door.port}`]);
    for (const host of ["127.0.0.1", "::1"])
      expect(await raw(door.port, get, host)).toMatchObject({
        status: 200,
        body: JSON.stringify({ port: door.port }),
      });
  });

  it("takes the next port when another program has the first one on ::1 or on 127.0.0.1, and leaves nothing open behind it", async () => {
    for (const host of ["::1", "127.0.0.1"]) {
      const busy = await occupy(host);
      const door = await open({ ports: [busy, 0] });
      expect(door.port).not.toBe(busy);
      expect((await raw(door.port, get, "::1")).status).toBe(200);
      // The half that was free is free again.
      await occupy(host === "::1" ? "127.0.0.1" : "::1", busy);
    }
  });

  it("a port that the owner named is not changed for another one: it says that the port is taken", async () => {
    const busy = await occupy("::1");
    await expect(open({ ports: portsFor(busy) })).rejects.toThrow(
      `ERR_PORT: another program uses port ${busy} on this computer`,
    );
  });

  it("an error of ours is answered with 500 and told, and the next request is served", async () => {
    let count = 0;
    const door = await open({
      serve: async (_request, response) => {
        count += 1;
        if (count === 1) throw new TypeError("a bug, ένα λάθος");
        if (count === 2) {
          response.writeHead(200, { "content-type": "text/plain" });
          response.write("half");
          throw new TypeError("later");
        }
        sendJson(response, 200, { count });
      },
    });
    expect(await raw(door.port, get)).toMatchObject({ status: 500, body: '{"error":"ours"}' });
    // The answer had begun, so it ends without its last chunk: nobody can take the half for the whole.
    const half = await raw(door.port, get);
    expect([half.status, half.body.endsWith("0\r\n\r\n")]).toEqual([200, false]);
    expect(await raw(door.port, get)).toMatchObject({ status: 200, body: '{"count":3}' });
    expect(door.said).toEqual([
      { what: "request_failed", code: "ERR_INTERNAL", detail: "a bug, ένα λάθος" },
      { what: "request_failed", code: "ERR_INTERNAL", detail: "later" },
    ]);
  });

  it("a request whose head or body does not come is ended with 408 in its time, and its handler never hangs", async () => {
    const ended: string[] = [];
    const door = await open({
      serve: async (request, response) => {
        for await (const _ of request.on("error", (error) => ended.push(error.message)));
        sendJson(response, 200, {});
      },
    });
    const begun = performance.now();
    const slow = [
      Buffer.from("POST / HTTP/1.1\r\nhost: x\r\n"),
      requestBytes(
        "POST /",
        [
          ["host", "x"],
          ["content-length", "100"],
        ],
        Buffer.from('{"slow":'),
      ),
    ];
    for (const bytes of slow) expect((await raw(door.port, bytes)).status).toBe(408);
    expect(performance.now() - begun).toBeLessThan(5_000);
    await expect.poll(() => ended).toEqual(["aborted"]);
  });
});
