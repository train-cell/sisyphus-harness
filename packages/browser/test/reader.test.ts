/**
 * One page without a browser (`src/reader.ts`): real sockets, a real door and real TLS on 127.0.0.1. The names are those of
 * `support/world.ts` (stands in: the internet, which a test may not reach).
 */
import { createServer as createSecure } from "node:https";
import type { AddressInfo } from "node:net";
import { brotliCompressSync, deflateSync, gzipSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { testCertificate } from "../../bff/test/support/home.ts";
import { NOT_ALLOWED } from "../src/door.ts";
import { type Fetched, PageReader, ReaderError, type ReaderOptions } from "../src/reader.ts";
import { wordsOf } from "../src/words.ts";
import { html, type Page, type World, worldWith } from "./support/world.ts";

const LOOPBACK = { loopback: true, privateNetworks: false };
const never = new AbortController().signal;
let world: World;
/** What came with the last request. */
let heard: { headers: NodeJS.Dict<string | string[]>; body: string };
const readers: PageReader[] = [];

const packed =
  (how: string, body: Buffer): Page =>
  (_request, response) => {
    response.writeHead(200, { "content-type": "text/html", "content-encoding": how });
    response.end(body);
  };
const to =
  (place: () => string, status = 302): Page =>
  (_request, response) =>
    void response.writeHead(status, { location: place() }).end();
const PAGE = "<title>Οδηγός</title><p>Η τιμή είναι 42.";
const pages: Record<string, Page> = {
  "/": (request, response) => {
    heard = { headers: request.headers, body: "" };
    response.setHeader("set-cookie", "a=1");
    html(response, PAGE);
  },
  "/form": (request, response) => {
    let body = "";
    request.on("data", (piece) => {
      body += piece;
    });
    request.on("end", () => {
      heard = { headers: request.headers, body };
      response.writeHead(200, { "content-type": "application/json" }).end("{}");
    });
  },
  "/gzip": packed("gzip", gzipSync(PAGE)),
  "/br": packed("br", brotliCompressSync(PAGE)),
  "/deflate": packed("deflate", deflateSync(PAGE)),
  "/zstd": packed("zstd", Buffer.from("x")),
  "/broken": packed("gzip", Buffer.from("this is no gzip")),
  "/bomb": packed("gzip", gzipSync(Buffer.alloc(200 << 20))),
  "/moved": to(() => "/?again"),
  "/away": to(() => world.at("other", "/")),
  "/inside": to(() => "http://169.254.169.254/latest/meta-data/"),
  "/file": to(() => "file:///etc/passwd"),
  "/bad": to(() => "http://["),
  "/round": to(() => "/round"),
  "/gone": (_request, response) => void response.writeHead(404).end("<p>nothing here"),
  "/endless": (_request, response) => {
    response.writeHead(200, { "content-type": "text/plain" });
    const timer = setInterval(() => response.write("x".repeat(1 << 16)), 1);
    response.once("close", () => clearInterval(timer));
  },
  "/silent": () => undefined,
  "/half": (_request, response) => {
    response.writeHead(200, { "content-type": "text/plain", "content-length": 100 });
    response.write("half");
    setTimeout(() => response.destroy(), 20);
  },
};

beforeAll(async () => {
  world = await worldWith(pages);
});
afterAll(() => world.close());
beforeEach(() => {
  world.seen.length = 0;
});
afterEach(async () => {
  for (const reader of readers.splice(0)) await reader.close();
});

const readerWith = (more: Partial<ReaderOptions> = {}): PageReader => {
  const reader = new PageReader({
    ...{ allowed: LOOPBACK, mayReach: () => true, resolve: world.resolve, name: "harness" },
    ...more,
  });
  readers.push(reader);
  return reader;
};
const fetched = async (path: string, more: Partial<ReaderOptions> = {}): Promise<Fetched> => {
  const found = await readerWith(more).fetch(world.at("site", path), never);
  if ("movedTo" in found) throw new Error(`it moved to ${found.movedTo}`);
  return found;
};
const fails = async (path: string, more: Partial<ReaderOptions> = {}): Promise<ReaderError> => {
  const error = await fetched(path, more).then(
    () => null,
    (one: unknown) => one,
  );
  if (!(error instanceof ReaderError)) throw new Error("it did not fail as it should");
  return error;
};

describe("a page", () => {
  it("comes through the door, and nothing about the person goes along", async () => {
    const reader = readerWith();
    for (const _time of [1, 2]) {
      const page = await reader.fetch(world.at("site", "/"), never);
      expect(wordsOf(page as Fetched)).toMatchObject({ title: "Οδηγός", text: "Η τιμή είναι 42." });
      expect(Object.keys(heard.headers).sort()).toEqual(
        ["accept", "accept-encoding", "connection", "host", "user-agent"].sort(),
      );
      expect(heard.headers["user-agent"]).toBe("harness");
      expect(heard.headers.host).toBe(`site.example:${world.port}`);
    }
  });

  it.each(["gzip", "br", "deflate"])("is unpacked: %s", async (how) => {
    expect(wordsOf(await fetched(`/${how}`)).text).toBe("Η τιμή είναι 42.");
  });

  it("goes no further than its limit, also when it is small on its way", async () => {
    const bomb = await fetched("/bomb", { mostBytes: 1_000_000 });
    expect([bomb.body.length, bomb.isCut]).toEqual([1_000_000, true]);
    const endless = await fetched("/endless", { mostBytes: 1_000_000 });
    expect([endless.body.length, endless.isCut]).toEqual([1_000_000, true]);
  });
});

describe("a page that has moved", () => {
  it("is followed on the same host", async () => {
    expect((await fetched("/moved")).url).toBe(world.at("site", "/?again"));
  });

  it("is not followed to a host that nobody has allowed: the person is asked about that one", async () => {
    const site = `site.example:${world.port}`;
    const reader = readerWith({ mayReach: (target) => target === site });
    const found = await reader.fetch(world.at("site", "/away"), never);
    expect(found).toEqual({ movedTo: world.at("other", "/") });
    expect(world.seen.map(({ host }) => host)).toEqual([site]);
  });

  it.each([
    ["/inside", "refused", /link-local address 169[.]254[.]169[.]254 is refused, always/],
    ["/file", "refused", /scheme file: is refused/],
    ["/bad", "status", /sends on to another place/],
    ["/round", "status", /moved more than 5 times/],
  ])("does not get everywhere: %s", async (path, problem, why) => {
    const error = await fails(path);
    expect([error.problem, error.message]).toEqual([problem, expect.stringMatching(why)]);
  });
});

describe("a form", () => {
  it("stands in no address, and is never sent on", async () => {
    const reader = readerWith();
    const form = { q: "τιμή & <b>", format: "json" };
    await reader.fetch(world.at("site", "/form"), never, { form });
    expect(new URLSearchParams(heard.body).get("q")).toBe("τιμή & <b>");
    expect(world.seen.at(-1)).toMatchObject({ path: "/form", method: "POST" });
    await expect(reader.fetch(world.at("site", "/moved"), never, { form })).rejects.toThrow(
      /sends on to another place [(]302[)]/,
    );
  });
});

describe("no page", () => {
  it.each([
    ["/gone", "status", /answers with 404/],
    ["/broken", "gone", /the connection ended/],
    ["/half", "gone", /the connection ended/],
    ["/zstd", "kind", /packed as zstd/],
  ])("comes from %s, and the reason is said", async (path, problem, why) => {
    const error = await fails(path);
    expect([error.problem, error.message]).toEqual([problem, expect.stringMatching(why)]);
  });

  it("comes from a host that nobody has allowed, or that stands for an address inside", async () => {
    expect((await fails("/", { mayReach: () => false })).message).toBe(NOT_ALLOWED);
    world.stands("site.example", ["10.0.0.7"]);
    expect((await fails("/")).message).toMatch(/private address 10[.]0[.]0[.]7 is refused/);
    world.stands("site.example", []);
    expect((await fails("/")).message).toMatch(/does not resolve/);
    world.stands("site.example", ["127.0.0.1"]);
    expect(world.seen).toEqual([]);
  });

  it("comes when nobody listens there", async () => {
    const nobody = readerWith().fetch("http://site.example:9/", never);
    await expect(nobody).rejects.toThrow(/nobody answers at site[.]example:9/);
  });

  it("is waited for no longer than the limit, and no longer than the person wants", async () => {
    expect((await fails("/silent", { longestMs: 200 })).problem).toBe("late");
    expect((await fails("/endless", { longestMs: 200, mostBytes: 1 << 30 })).problem).toBe("late");
    const stop = new AbortController();
    const going = readerWith().fetch(world.at("site", "/silent"), stop.signal);
    setTimeout(() => stop.abort(), 100);
    await expect(going).rejects.toMatchObject({ problem: "cancelled" });
  });
});

describe("a page of https", () => {
  const certificate = testCertificate();
  const server = createSecure({ cert: certificate.cert, key: certificate.key }, (_, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(PAGE);
  });
  let address = "";
  beforeAll(async () => {
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    address = `https://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  });
  afterAll(() => new Promise((done) => server.close(done)));

  it("comes when its certificate is good, and only then", async () => {
    const good = await readerWith({ ca: certificate.cert }).fetch(address, never);
    expect(wordsOf(good as Fetched).text).toBe("Η τιμή είναι 42.");
    await expect(readerWith().fetch(address, never)).rejects.toMatchObject({
      ...{ problem: "gone", message: expect.stringMatching(/SELF_SIGNED|UNABLE_TO/) },
    });
    // The certificate is for this address and for no other name of the same server.
    const other = readerWith({ ca: certificate.cert }).fetch(
      address.replace("127.0.0.1", "site.example"),
      never,
    );
    await expect(other).rejects.toMatchObject({ message: expect.stringMatching(/ALTNAME/) });
  });

  it("goes through the door too: only the door knows this name and this address", async () => {
    const asked: string[] = [];
    const named = testCertificate("127.0.0.1");
    const reader = readerWith({
      ca: named.cert,
      resolve: async (host) => {
        asked.push(host);
        return ["127.0.0.1"];
      },
    });
    const { port } = new URL(address);
    await expect(reader.fetch(`https://only-here.example:${port}/`, never)).rejects.toThrow();
    expect(asked).toEqual(["only-here.example"]);
  });

  it("is refused before a word is sent, with the reason of the door", async () => {
    const reader = readerWith({ ca: certificate.cert, mayReach: () => false });
    await expect(reader.fetch(address, never)).rejects.toMatchObject({
      ...{ problem: "refused", message: NOT_ALLOWED },
    });
  });
});
