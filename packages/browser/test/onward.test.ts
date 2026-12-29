/**
 * The door behind the proxy of a company (`config/network.json`). The proxy is a real one of the test on this computer; it leads every way to
 * the one site of the test. The names and their addresses are only known to the resolver of the test, so nothing outside is asked.
 */
import { request as ask, createServer, type IncomingMessage } from "node:http";
import { createServer as createTcp, type Socket } from "node:net";
import { afterEach, expect, it } from "vitest";
import { Door, type DoorOptions, type Refusal } from "../src/door.ts";
import { closeProxies, closing, listening, proxyTo } from "./support/proxy.ts";

const PUBLIC = [93, 184, 215, 14].join(".");
const PUBLIC_6 = "2606:2800:21f:cb07:6820:80da:af6b:8b2c";
const PRIVATE = [192, 168, 1, 20].join(".");

afterEach(closeProxies);

const site = (): Promise<number> =>
  listening(
    createServer((request, response) => response.end(`${request.headers.host} says hello`)),
  );

async function doorWith(names: Readonly<Record<string, string>>, more: Partial<DoorOptions>) {
  const refused: Refusal[] = [];
  const door = await Door.open({
    allowed: { loopback: true, privateNetworks: false },
    mayReach: () => true,
    refused: (one) => refused.push(one),
    resolve: async (host) => (names[host] === undefined ? [] : [names[host]]),
    ...more,
  });
  closing(() => door.close());
  return { door, refused };
}

const wordOf = ({ username, password }: Door): string =>
  `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;

async function get(door: Door, url: string): Promise<{ status: number; text: string }> {
  const asking = ask({
    ...{ host: "127.0.0.1", port: door.port, path: url, agent: false },
    headers: { host: new URL(url).host, "proxy-authorization": wordOf(door) },
  });
  const response = await new Promise<IncomingMessage>((done, fail) => {
    asking.once("error", fail).once("response", done).end();
  });
  const pieces: Buffer[] = [];
  for await (const piece of response) pieces.push(piece as Buffer);
  return { status: response.statusCode ?? 0, text: Buffer.concat(pieces).toString("utf8") };
}

/** What the other end of a tunnel says first, by itself. */
async function firstWords(door: Door, authority: string): Promise<string> {
  const asking = ask({
    ...{ host: "127.0.0.1", port: door.port, method: "CONNECT", path: authority, agent: false },
    headers: { "proxy-authorization": wordOf(door) },
  });
  const [status, socket] = await new Promise<[number, Socket]>((done, fail) => {
    asking.once("error", fail);
    asking.once("connect", (response, taken: Socket, already: Buffer) => {
      // The first words can come in the same piece as the answer of the door.
      if (already.length > 0) taken.unshift(already);
      done([response.statusCode ?? 0, taken]);
    });
    asking.end();
  });
  if (status !== 200) return String(status);
  closing(() => socket.destroy());
  return new Promise((done) => socket.once("data", (piece: Buffer) => done(piece.toString())));
}

it("asks the proxy for exactly the address that it has judged, and not for a name", async () => {
  const { heard, proxy } = await proxyTo(await site());
  const names = { "shop.example": PUBLIC, "six.example": PUBLIC_6 };
  const { door, refused } = await doorWith(names, { proxy });
  await expect(get(door, "http://shop.example/a")).resolves.toEqual({
    status: 200,
    text: "shop.example says hello",
  });
  await expect(get(door, "http://six.example:8080/")).resolves.toMatchObject({ status: 200 });
  expect(heard.map((head) => head.split("\r\n")[0])).toEqual([
    `CONNECT ${PUBLIC}:80 HTTP/1.1`,
    `CONNECT [${PUBLIC_6}]:8080 HTTP/1.1`,
  ]);
  // Nothing about the site, the page or the person: the proxy hears of an address and a port.
  expect(heard.join()).not.toMatch(/shop|six|\/a|authorization|user-agent/i);
  expect(refused).toEqual([]);
});

it("refuses the same addresses as without a proxy, before the proxy hears of them", async () => {
  const { heard, proxy } = await proxyTo(await site());
  const { door, refused } = await doorWith({ "inside.example": PRIVATE }, { proxy });
  await expect(get(door, "http://inside.example/")).resolves.toMatchObject({ status: 403 });
  await expect(get(door, `http://${PRIVATE}/`)).resolves.toMatchObject({ status: 403 });
  // The proxy would know the name. Nobody here can say where it leads, so it is not asked.
  await expect(get(door, "http://unknown.example/")).resolves.toMatchObject({ status: 403 });
  expect(heard).toEqual([]);
  expect(refused).toHaveLength(3);
});

it("goes to this computer without the proxy", async () => {
  const port = await site();
  const { heard, proxy } = await proxyTo(port, "HTTP/1.1 403 Forbidden\r\n\r\n");
  const { door } = await doorWith({ "mine.example": "127.0.0.1" }, { proxy });
  for (const host of ["127.0.0.1", "mine.example"])
    await expect(get(door, `http://${host}:${port}/`)).resolves.toMatchObject({ status: 200 });
  expect(heard).toEqual([]);
});

it("does not go around a proxy that says no, that is not there or that says nothing", async () => {
  const port = await site();
  const gone = createTcp();
  const nobody = await listening(gone);
  await new Promise((done) => gone.close(done));
  for (const [proxy, why] of [
    [
      (await proxyTo(port, "HTTP/1.1 407 Say who you are\r\n\r\n")).proxy,
      /opens no way there.*407/,
    ],
    [(await proxyTo(port, "what?\r\n\r\n")).proxy, /opens no way there/],
    [(await proxyTo(port, "HTTP/1.1 200")).proxy, /opens no way there/],
    [{ host: "127.0.0.1", port: nobody }, /does not answer/],
  ] as const) {
    const { door, refused } = await doorWith(
      { "shop.example": PUBLIC },
      { proxy, limits: { connectMs: 300 } },
    );
    await expect(get(door, "http://shop.example/")).resolves.toMatchObject({ status: 403 });
    expect(refused).toEqual([
      { where: "network", target: "shop.example:80", reason: expect.stringMatching(why) },
    ]);
  }
});

it("gives a name that nobody here knows to a proxy that looks names up, for an https page and when the person has said so", async () => {
  const { heard, proxy } = await proxyTo(await site(), "HTTP/1.1 200 OK\r\n\r\n", "220 ready");
  const names = { "inside.example": PRIVATE, "shop.example": PUBLIC };
  const { door, refused } = await doorWith(names, {
    proxy: { ...proxy, takesNames: true },
    mayReach: (target) => target !== "other.example:443",
  });
  await expect(firstWords(door, "unknown.example:443")).resolves.toBe("220 ready");
  await expect(firstWords(door, "shop.example:443")).resolves.toBe("220 ready");
  // What is known here is judged as always, nobody asks for a host without a yes, and a name of some inside goes nowhere.
  for (const host of [
    ...["inside.example", "other.example", "wiki", "wiki.corp", "db.internal", "nas.home.arpa"],
    PRIVATE,
  ])
    await expect(firstWords(door, `${host}:443`), host).resolves.toBe("403");
  // Without a certificate for the name, whatever stands behind it could answer: also a server inside.
  await expect(get(door, "http://unknown.example/")).resolves.toMatchObject({ status: 403 });
  expect(heard.map((head) => head.split("\r\n")[0])).toEqual([
    "CONNECT unknown.example:443 HTTP/1.1",
    `CONNECT ${PUBLIC}:443 HTTP/1.1`,
  ]);
  expect(refused).toHaveLength(8);
  expect(refused.at(-1)?.reason).toMatch(/only an https page/);
});

it("says to whom it helps that the proxy could look a name up", async () => {
  const { proxy } = await proxyTo(await site());
  const behind = await doorWith({}, { proxy });
  await get(behind.door, "http://unknown.example/");
  expect(behind.refused).toMatchObject([{ reason: expect.stringMatching(/"names": "proxy"/) }]);
  const free = await doorWith({}, {});
  await get(free.door, "http://unknown.example/");
  expect(free.refused).toMatchObject([{ reason: expect.not.stringMatching(/proxy/) }]);
});

it("asks nothing of a proxy that wants a password, and goes to this computer all the same", async () => {
  const port = await site();
  const { heard, proxy } = await proxyTo(port);
  const { door, refused } = await doorWith(
    { "shop.example": PUBLIC },
    { proxy: { ...proxy, wantsPassword: true, takesNames: true } },
  );
  await expect(get(door, "http://shop.example/")).resolves.toMatchObject({ status: 403 });
  await expect(firstWords(door, "unknown.example:443")).resolves.toBe("403");
  await expect(get(door, `http://127.0.0.1:${port}/`)).resolves.toMatchObject({ status: 200 });
  expect(heard).toEqual([]);
  expect(refused).toMatchObject([
    {
      target: "shop.example:80",
      reason: expect.stringMatching(/wants a password.*only the kernel/),
    },
    { target: "unknown.example:443", reason: expect.stringMatching(/wants a password/) },
  ]);
});

it("waits neither for a proxy that says a letter now and then nor for one that never stops", async () => {
  const slow = await listening(
    createTcp((client) => {
      client.write("HTTP/1.1 200 OK\r\nx: ");
      const timer = setInterval(() => client.write("a"), 50);
      client.once("close", () => clearInterval(timer));
    }),
  );
  const long = await proxyTo(await site(), `HTTP/1.1 200 OK\r\nx: ${"a".repeat(20_000)}`);
  for (const [port, connectMs] of [
    [slow, 400],
    [long.proxy.port, 60_000],
  ] as const) {
    const proxy = { host: "127.0.0.1", port };
    const { door, refused } = await doorWith(
      { "shop.example": PUBLIC },
      { proxy, limits: { connectMs } },
    );
    const began = performance.now();
    await expect(get(door, "http://shop.example/")).resolves.toMatchObject({ status: 403 });
    // Far more than it needs, and far less than a minute.
    expect(performance.now() - began).toBeLessThan(30_000);
    expect(refused).toMatchObject([{ reason: expect.stringMatching(/opens no way there/) }]);
  }
});

it("loses nothing that a site says in the same piece as the answer of the proxy, and counts it", async () => {
  const { proxy } = await proxyTo(await site(), "HTTP/1.1 200 OK\r\n\r\n", "220 ready");
  const { door } = await doorWith({ "mail.example": PUBLIC }, { proxy });
  await expect(firstWords(door, "mail.example:25")).resolves.toBe("220 ready");

  const small = await doorWith({ "mail.example": PUBLIC }, { proxy, limits: { bytes: 9 } });
  await firstWords(small.door, "mail.example:25");
  await expect(firstWords(small.door, "mail.example:25")).resolves.toBe("403");
});
