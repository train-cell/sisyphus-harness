/**
 * The door of the browser (`src/door.ts`) by itself: real sockets on 127.0.0.1, and no browser. A site of the test has a name that only the
 * resolver of the test knows (stands in: the name server of the world, which a test may not ask). So a page that is reached under that name
 * proves that the door went to the address that it has judged, and asked nobody else.
 */
import { request as ask, createServer, type Server } from "node:http";
import { type AddressInfo, connect, createServer as createTcp, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { Door, type DoorOptions, type Refusal } from "../src/door.ts";

const LOOPBACK = { loopback: true, privateNetworks: false };
const closers: (() => unknown)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

interface Site {
  readonly port: number;
  readonly seen: string[];
}

async function site(answer?: Parameters<typeof createServer>[1]): Promise<Site> {
  const seen: string[] = [];
  const server: Server = createServer((request, response) => {
    seen.push(`${request.method} ${request.headers.host} ${request.url}`);
    if (answer !== undefined) return answer(request, response);
    response.setHeader("set-cookie", ["a=1", "b=2"]);
    response.end("καλημέρα");
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  closers.push(() => {
    server.closeAllConnections();
    return new Promise((done) => server.close(done));
  });
  return { port: (server.address() as AddressInfo).port, seen };
}

interface Opened {
  readonly door: Door;
  readonly refused: Refusal[];
  readonly asked: string[];
}

/** `names`: what the resolver says, one answer after the other. The last one stays. */
async function doorWith(
  names: Readonly<Record<string, readonly (readonly string[])[]>> = {},
  more: Partial<DoorOptions> = {},
): Promise<Opened> {
  const refused: Refusal[] = [];
  const asked: string[] = [];
  const door = await Door.open({
    allowed: LOOPBACK,
    mayReach: () => true,
    refused: (one) => refused.push(one),
    resolve: async (host) => {
      const answers = names[host] ?? [];
      const found =
        answers[Math.min(asked.filter((one) => one === host).length, answers.length - 1)];
      asked.push(host);
      return found ?? [];
    },
    ...more,
  });
  closers.push(() => door.close());
  return { door, refused, asked };
}

const wordOf = ({ username, password }: Pick<Door, "username" | "password">): string =>
  `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;

interface Got {
  readonly status: number;
  readonly text: string;
  readonly cookies: readonly string[];
}

function get(door: Door, url: string, headers: object = {}, word = wordOf(door)): Promise<Got> {
  return new Promise((done, fail) => {
    const asking = ask({
      ...{ host: "127.0.0.1", port: door.port, path: url, agent: false },
      headers: { host: new URL(url).host, "proxy-authorization": word, ...headers },
    });
    asking.on("error", fail).on("response", (response) => {
      const pieces: Buffer[] = [];
      response.on("data", (piece: Buffer) => pieces.push(piece)).on("error", fail);
      response.on("end", () =>
        done({
          status: response.statusCode ?? 0,
          text: Buffer.concat(pieces).toString("utf8"),
          cookies: response.headers["set-cookie"] ?? [],
        }),
      );
    });
    asking.end();
  });
}

/** Asks for a tunnel. The socket is null when the door does not open one. */
function tunnel(
  door: Door,
  authority: string,
  word: string | null = wordOf(door),
): Promise<{ readonly status: number; readonly socket: Socket | null }> {
  return new Promise((done, fail) => {
    const headers = word === null ? {} : { "proxy-authorization": word };
    const asking = ask({
      ...{ host: "127.0.0.1", port: door.port, method: "CONNECT", path: authority, agent: false },
      headers,
    });
    asking.on("error", fail).on("connect", (response, socket) => {
      closers.push(() => socket.destroy());
      const status = response.statusCode ?? 0;
      done({ status, socket: status === 200 ? socket : null });
    });
    asking.on("response", (response) => {
      response.resume();
      done({ status: response.statusCode ?? 0, socket: null });
    });
    asking.end();
  });
}

describe("a request through the door", () => {
  it("reaches a site under a name that only the resolver of the door knows, with every header of its answer", async () => {
    const here = await site();
    const { door, asked, refused } = await doorWith({ "site.example": [["127.0.0.1"]] });
    const got = await get(door, `http://site.example:${here.port}/a?b=γ`.replace("γ", "%CE%B3"));
    expect(got).toEqual({ status: 200, text: "καλημέρα", cookies: ["a=1", "b=2"] });
    expect(here.seen).toEqual([`GET site.example:${here.port} /a?b=%CE%B3`]);
    expect([asked, refused]).toEqual([["site.example"], []]);
  });

  it("does not show the site the secret of the door, nor a host that the address does not have", async () => {
    const heard: object[] = [];
    const here = await site((request, response) => {
      heard.push(request.headers);
      response.end();
    });
    const { door } = await doorWith({ "site.example": [["127.0.0.1"]] });
    await get(door, `http://site.example:${here.port}/`, { host: "127.0.0.1:631" });
    expect(heard).toHaveLength(1);
    expect(heard[0]).toMatchObject({ host: `site.example:${here.port}` });
    expect(JSON.stringify(heard)).not.toContain(door.password);
    expect(Object.keys(heard[0] ?? {})).not.toContain("proxy-authorization");
  });

  it("what a header names as being for the door alone goes on in neither direction (RFC 9110, 7.6.1)", async () => {
    const heard: object[] = [];
    const here = await site((request, response) => {
      heard.push(request.headers);
      response.writeHead(200, { connection: "X-Near", "x-near": "1", "x-far": "2" }).end();
    });
    const { door } = await doorWith({ "site.example": [["127.0.0.1"]] });
    const url = `http://site.example:${here.port}/`;
    const own = { connection: "close, X-Near", "x-near": "1", "x-far": "2" };
    const back = await new Promise<object>((done, fail) => {
      const asking = ask({
        ...{ host: "127.0.0.1", port: door.port, path: url, agent: false },
        headers: { host: new URL(url).host, "proxy-authorization": wordOf(door), ...own },
      });
      asking.on("error", fail).on("response", (response) => {
        response.resume();
        done(response.headers);
      });
      asking.end();
    });
    for (const headers of [heard[0], back]) {
      expect(headers).toMatchObject({ "x-far": "2" });
      expect(headers).not.toHaveProperty("x-near");
    }
  });

  it("a tunnel carries every byte in both directions, and ends when one side does", async () => {
    const echo = createTcp((socket) => {
      socket.on("error", () => undefined); // intentionally ignored: the other side of the test is gone
      socket.pipe(socket);
    });
    await new Promise<void>((done) => echo.listen(0, "127.0.0.1", done));
    closers.push(() => new Promise((done) => echo.close(done)));
    const { port } = echo.address() as AddressInfo;
    const { door } = await doorWith({ "site.example": [["127.0.0.1"]] });
    const { socket } = await tunnel(door, `site.example:${port}`);
    const back = new Promise<string>((done) =>
      socket?.once("data", (piece: Buffer) => done(piece.toString("utf8"))),
    );
    socket?.write("γεια");
    expect(await back).toBe("γεια");
    const over = new Promise((done) => socket?.once("close", done));
    socket?.end();
    await over;
  });
});

describe("the name is resolved once, and the connection goes to the address that was judged", () => {
  it("a name that is another address the second time does not get there", async () => {
    const here = await site();
    const { door, asked, refused } = await doorWith({
      "turns.example": [["127.0.0.1"], ["10.0.0.1"], ["169.254.169.254"]],
    });
    const url = `http://turns.example:${here.port}/`;
    expect((await get(door, url)).status).toBe(200);
    // One question for one connection: nobody has asked again between the look and the connection.
    expect(asked).toEqual(["turns.example"]);
    expect((await get(door, url)).status).toBe(403);
    expect((await get(door, url)).status).toBe(403);
    expect(refused.map(({ reason }) => reason)).toEqual([
      expect.stringContaining("private address 10.0.0.1"),
      expect.stringContaining("link-local address 169.254.169.254"),
    ]);
    expect(here.seen).toHaveLength(1);
  });

  it("one refused address among several refuses the name", async () => {
    const here = await site();
    const { door, refused } = await doorWith({ "both.example": [["127.0.0.1", "10.0.0.1"]] });
    expect((await get(door, `http://both.example:${here.port}/`)).status).toBe(403);
    expect((await tunnel(door, `both.example:${here.port}`)).status).toBe(403);
    expect(refused).toHaveLength(2);
    expect(here.seen).toEqual([]);
  });

  it("a public name that stands for this computer is refused when the project has not opened it", async () => {
    const here = await site();
    const allowed = { loopback: false, privateNetworks: false };
    const names = { "outside.example": [["127.0.0.1"]], "six.example": [["::ffff:127.0.0.1"]] };
    const { door } = await doorWith(names, { allowed });
    for (const name of Object.keys(names)) {
      expect((await get(door, `http://${name}:${here.port}/`)).status).toBe(403);
      expect((await tunnel(door, `${name}:${here.port}`)).status).toBe(403);
    }
    expect(here.seen).toEqual([]);
  });

  it("a name that nobody knows, and one whose answer never comes, are refused", async () => {
    const { door, refused } = await doorWith({}, { limits: { resolveMs: 50 } });
    expect((await get(door, "http://nobody.example/")).status).toBe(403);
    expect(refused.at(-1)?.reason).toContain("nobody.example does not resolve");
    const never = await doorWith(
      {},
      {
        resolve: () => new Promise(() => undefined),
        limits: { resolveMs: 50 },
      },
    );
    expect((await get(never.door, "http://slow.example/")).status).toBe(403);
    expect(never.refused).toHaveLength(1);
  });
});

describe("what the door refuses before it asks for any name", () => {
  const allowed = { loopback: false, privateNetworks: false };
  it.each([
    ["127.0.0.1:80", "loopback"],
    ["2130706433:80", "loopback"],
    ["0x7f000001:80", "loopback"],
    ["017700000001:80", "loopback"],
    ["127.1:443", "loopback"],
    ["localhost:80", "loopback"],
    ["localhost.:80", "loopback"],
    ["app.localhost:80", "loopback"],
    ["0.0.0.0:80", "unspecified"],
    ["0:80", "unspecified"],
    ["10.0.0.1:443", "private"],
    ["169.254.169.254:80", "link-local"],
    ["[::1]:443", "loopback"],
    ["[::]:80", "unspecified"],
    ["[::ffff:7f00:1]:80", "loopback"],
    ["[64:ff9b::a00:1]:80", "private"],
    ["[fe80::1]:80", "link-local"],
    ["printer.local:631", "private"],
  ])("%s (%s)", async (authority, why) => {
    const { door, refused, asked } = await doorWith({}, { allowed });
    expect((await tunnel(door, authority)).status).toBe(403);
    expect(refused).toEqual([
      expect.objectContaining({ where: "network", reason: expect.stringContaining(why) }),
    ]);
    expect(asked).toEqual([]);
  });

  it.each([
    "site.example",
    "site.example:0",
    "site.example:99999",
    "a@example.com:80",
    "a b:80",
    ":80",
  ])("a target that is none: %s", async (authority) => {
    const { door, asked } = await doorWith({ "site.example": [["127.0.0.1"]] });
    const socket = connect(door.port, "127.0.0.1");
    closers.push(() => socket.destroy());
    const answer = new Promise<string>((done) => {
      let text = "";
      socket.on("data", (piece: Buffer) => {
        text += piece.toString("latin1");
      });
      socket.on("close", () => done(text));
    });
    socket.end(`CONNECT ${authority} HTTP/1.1\r\nProxy-Authorization: ${wordOf(door)}\r\n\r\n`);
    expect((await answer).slice(0, 12)).toMatch(/^HTTP\/1\.1 40[03]$/);
    expect(asked).toEqual([]);
  });

  it("an address of another kind than http in a plain request", async () => {
    const { door, asked } = await doorWith();
    for (const url of ["https://site.example/", "file:///etc/hosts", "ftp://site.example/"])
      expect((await get(door, url)).status).toBe(403);
    expect(asked).toEqual([]);
  });

  it("the door itself, also in a project that has opened this computer", async () => {
    const { door, refused } = await doorWith({ "me.example": [["127.0.0.1"]] });
    expect((await tunnel(door, `127.0.0.1:${door.port}`)).status).toBe(403);
    expect((await tunnel(door, `me.example:${door.port}`)).status).toBe(403);
    expect(refused).toHaveLength(2);
  });
});

describe("who may go where", () => {
  it("only a host and port that somebody has allowed, as they are written in one form", async () => {
    const here = await site();
    const heard: string[] = [];
    const names = {
      "site.example": [["127.0.0.1"]],
      "xn--hxajbheg2az3al.example": [["127.0.0.1"]],
    };
    const { door, refused, asked } = await doorWith(names, {
      mayReach: (target) => {
        heard.push(target);
        return target === `site.example:${here.port}`;
      },
    });
    expect((await get(door, `http://SITE.example.:${here.port}/`)).status).toBe(200);
    // A browser writes a Greek name like this, and nobody can put another one in its place that looks the same.
    const greek = new URL(`http://παράδειγμα.example:${here.port}/`).href;
    expect((await get(door, greek)).status).toBe(403);
    expect((await tunnel(door, "site.example:443")).status).toBe(403);
    expect((await tunnel(door, "[2606:4700::1111]:443")).status).toBe(403);
    expect(heard).toEqual([
      `site.example:${here.port}`,
      `xn--hxajbheg2az3al.example:${here.port}`,
      "site.example:443",
      "[2606:4700::1111]:443",
    ]);
    expect(refused.map(({ target }) => target)).toEqual(heard.slice(1));
    // Not even the name server hears of a host that nobody has allowed.
    expect(asked).toEqual(["site.example"]);
  });

  it("nobody without the secret of the run, whatever they ask for", async () => {
    const here = await site();
    const { door, asked } = await doorWith({ "site.example": [["127.0.0.1"]] });
    const url = `http://site.example:${here.port}/`;
    for (const word of ["", "Basic cnVuOg==", wordOf({ username: "run", password: "wrong" })])
      expect((await get(door, url, {}, word)).status).toBe(407);
    expect((await tunnel(door, `site.example:${here.port}`, null)).status).toBe(407);
    expect([here.seen, asked]).toEqual([[], []]);
    expect(door.password.length).toBeGreaterThanOrEqual(32);
    expect((await doorWith()).door.password).not.toBe(door.password);
  });
});

/** A site that writes exactly these bytes for an answer, and then closes. */
async function siteThatWrites(answer: string | Buffer): Promise<number> {
  const server = createTcp((socket) => {
    socket.on("error", () => undefined); // intentionally ignored: the other side of the test is gone
    socket.once("data", () => socket.end(answer));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  closers.push(() => new Promise((done) => server.close(done)));
  return (server.address() as AddressInfo).port;
}

describe("a site that does not keep to the rules", () => {
  // Nobody waits for the answer of a site but an event. What is thrown there ends the whole program.
  it.each([
    ["a sign in the words of its answer that no answer may have", "200 a\u0001b", 200, "hi"],
    ["a number that no answer has", "000 none", 502, ""],
    ["a number below all others", "099 low", 502, ""],
    ["a change to another protocol that nobody asked for", "101 Switching", 502, ""],
    ["such a change that says to which one", "101 S\r\nConnection: upgrade\r\nUpgrade: x", 502, ""],
    ["a promise of more headers after the end", "200 OK\r\nTrailer: x", 200, "hi"],
  ] as const)("%s", async (_what, first, status, body) => {
    const port = await siteThatWrites(`HTTP/1.1 ${first}\r\nContent-Length: 2\r\n\r\nhi`);
    const { door, refused } = await doorWith({ "site.example": [["127.0.0.1"]] });
    const got = await get(door, `http://site.example:${port}/`);
    expect([got.status, got.text]).toEqual([status, body]);
    expect(refused).toEqual([]);
    // And the door is still there for the next one.
    const here = await site();
    expect((await get(door, `http://site.example:${here.port}/`)).status).toBe(200);
  });

  it("an answer that is none, and one that stops in the middle", async () => {
    const { door } = await doorWith({ "site.example": [["127.0.0.1"]] });
    const none = await siteThatWrites("\u0000\u0001 no http at all\r\n\r\n");
    expect((await get(door, `http://site.example:${none}/`)).status).toBe(502);
    const half = await siteThatWrites("HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\nhalf");
    await expect(get(door, `http://site.example:${half}/`)).rejects.toThrow();
  });
});

describe("what passes has an end", () => {
  it("the last bytes of a site come also to somebody who reads them only when it is gone", async () => {
    const server = createTcp((socket) => {
      socket.on("error", () => undefined); // intentionally ignored: the other side of the test is gone
      socket.once("data", (size) => socket.end(Buffer.alloc(Number(size))));
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    closers.push(() => new Promise((done) => server.close(done)));
    const { port } = server.address() as AddressInfo;
    const { door } = await doorWith({ "site.example": [["127.0.0.1"]] });
    const missing = async (size: number): Promise<number> => {
      const { socket } = await tunnel(door, `site.example:${port}`);
      if (socket === null) return size;
      let got = 0;
      const over = new Promise((done) => socket.once("close", done));
      socket.write(`${size}`);
      await new Promise((done) => setTimeout(done, 700));
      socket.on("data", (piece: Buffer) => {
        got += piece.length;
      });
      await over;
      return size - got;
    };
    // The end waits in the door only when the system takes everything before it and not all of it. How much that is differs from one computer
    // to the next, so the sizes go through all of them.
    for (const rest of [60, 28]) {
      const sizes = Array.from({ length: 48 }, (_, times) => (64 * times + rest) << 10);
      expect(await Promise.all(sizes.map(missing))).toEqual(sizes.map(() => 0));
    }
  }, 60_000);

  it("a connection that was on its way when the door closed is never made", async () => {
    let came = 0;
    const server = createTcp((socket) => {
      came += 1;
      socket.destroy();
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    closers.push(() => new Promise((done) => server.close(done)));
    const answer = Promise.withResolvers<readonly string[]>();
    const asked = Promise.withResolvers<void>();
    const { door } = await doorWith(
      {},
      {
        resolve: () => {
          asked.resolve();
          return answer.promise;
        },
      },
    );
    const { port } = server.address() as AddressInfo;
    const waits = tunnel(door, `late.example:${port}`).catch(() => null); // intentionally ignored: the door closes before it answers
    await asked.promise;
    await door.close();
    answer.resolve(["127.0.0.1"]);
    await waits;
    await new Promise((done) => setTimeout(done, 200));
    expect(came).toBe(0);
  });

  it("a run gets so many bytes from outside and no more", async () => {
    const here = await site((_request, response) => {
      const piece = Buffer.alloc(64 << 10, "a");
      const more = () => {
        while (response.write(piece));
        response.once("drain", more);
      };
      more();
    });
    const { door, refused } = await doorWith(
      { "site.example": [["127.0.0.1"]] },
      { limits: { bytes: 1 << 20 } },
    );
    await expect(get(door, `http://site.example:${here.port}/`)).rejects.toThrow();
    expect(refused.at(-1)?.reason).toContain("more than");
    expect((await get(door, `http://site.example:${here.port}/`)).status).toBe(403);
  });

  it("so many connections at once and no more", async () => {
    const quiet = createTcp((socket) => socket.on("error", () => undefined)); // intentionally ignored: the test ends it
    await new Promise<void>((done) => quiet.listen(0, "127.0.0.1", done));
    closers.push(() => new Promise((done) => quiet.close(done)));
    const { port } = quiet.address() as AddressInfo;
    const { door } = await doorWith(
      { "site.example": [["127.0.0.1"]] },
      { limits: { connections: 2 } },
    );
    const all = [1, 2, 3].map(() => tunnel(door, `site.example:${port}`));
    const status = (await Promise.all(all)).map((one) => one.status);
    expect(status.toSorted()).toEqual([200, 200, 403]);
  });

  it("a name that was refused takes no place among them", async () => {
    const here = await site();
    const { door } = await doorWith(
      { "site.example": [["127.0.0.1"]], "inside.example": [["10.0.0.1"]] },
      { limits: { connections: 2 } },
    );
    for (let times = 0; times < 3; times += 1)
      expect((await get(door, "http://inside.example/")).status).toBe(403);
    expect((await get(door, `http://site.example:${here.port}/`)).status).toBe(200);
  });

  it("a site may think longer than a connection may take, and one that never answers is left", async () => {
    const here = await site((request, response) => {
      if (request.url === "/late") setTimeout(() => response.end("late"), 1_500);
    });
    const { door } = await doorWith(
      { "site.example": [["127.0.0.1"]] },
      { limits: { connectMs: 500, idleMs: 4_000 } },
    );
    const url = `http://site.example:${here.port}`;
    expect(await get(door, `${url}/late`)).toMatchObject({ status: 200, text: "late" });
    expect((await get(door, `${url}/never`)).status).toBe(502);
  }, 60_000);

  it("a browser that goes in the middle of an answer takes the request with it", async () => {
    let isOver = false;
    const here = await site((_request, response) => {
      response.once("close", () => {
        isOver = true;
      });
      response.write("the beginning");
    });
    const { door } = await doorWith({ "site.example": [["127.0.0.1"]] });
    const url = `http://site.example:${here.port}/`;
    await new Promise<void>((done) => {
      const asking = ask({
        ...{ host: "127.0.0.1", port: door.port, path: url, agent: false },
        headers: { host: new URL(url).host, "proxy-authorization": wordOf(door) },
      });
      asking.on("error", () => undefined); // intentionally ignored: the test ends it
      asking.on("response", () => done(void asking.destroy()));
      asking.end();
    });
    await expect.poll(() => isOver, { timeout: 5_000 }).toBe(true);
  });

  it("when it closes, every connection through it ends and nobody gets in", async () => {
    const quiet = createTcp((socket) => socket.on("error", () => undefined)); // intentionally ignored: the test ends it
    await new Promise<void>((done) => quiet.listen(0, "127.0.0.1", done));
    closers.push(() => new Promise((done) => quiet.close(done)));
    const { port } = quiet.address() as AddressInfo;
    const { door } = await doorWith({ "site.example": [["127.0.0.1"]] });
    const { socket } = await tunnel(door, `site.example:${port}`);
    const over = new Promise((done) => socket?.once("close", done));
    await door.close();
    await over;
    await expect(get(door, `http://site.example:${port}/`)).rejects.toThrow();
  });

  it("a site that is not there is an error of the site, and no refusal", async () => {
    const gone = createTcp();
    await new Promise<void>((done) => gone.listen(0, "127.0.0.1", done));
    const { port } = gone.address() as AddressInfo;
    await new Promise((done) => gone.close(done));
    const { door, refused } = await doorWith({ "site.example": [["127.0.0.1"]] });
    expect((await get(door, `http://site.example:${port}/`)).status).toBe(502);
    expect((await tunnel(door, `site.example:${port}`)).status).toBe(502);
    expect(refused).toEqual([]);
  });
});
