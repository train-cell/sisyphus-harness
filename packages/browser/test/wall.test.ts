/**
 * The wall around a page in the real Chromium: whatever a page tries, it gets only to the hosts that somebody has allowed for the run, and
 * to exactly the addresses that the door has judged. The sites are those of `support/world.ts`.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Door } from "../src/door.ts";
import { BrowserRun, type OpenOptions } from "../src/index.ts";
import { startOf } from "../src/run.ts";
import { type Ear, earForUdp, html, type Page, type World, worldWith } from "./support/world.ts";

const LOOPBACK = { loopback: true, privateNetworks: false };
let world: World;
let ear: Ear;
let folder = "";
const runs: BrowserRun[] = [];

const say =
  (body: () => string): Page =>
  (_request, response) =>
    html(response, body());
/** A page that does something and writes the answer into itself. */
const does = (script: () => string): Page =>
  say(
    () => `<p id="said">waits</p><script type="module">
    const said = document.getElementById("said");
    const late = (ms) => new Promise((done) => setTimeout(done, ms));
    try { said.textContent = "said: " + (await (async () => { ${script()} })()); }
    catch (error) { said.textContent = "said: " + error; }
  </script>`,
  );
const goesTo =
  (where: () => string, headers: Readonly<Record<string, string>> = {}): Page =>
  (_request, response) =>
    void response.writeHead(302, { location: where(), "content-length": 0, ...headers }).end();

/** The words of a password that a site has got. */
const given: (string | undefined)[] = [];
/** A file of this computer. Whoever opens it is seen in the world. */
const ownFile = () => pathToFileURL(join(folder, "own.html")).href;

const pages: Record<string, Page> = {
  "/": say(() => "<title>Αρχή</title><h1>Σελίδα δοκιμής</h1>"),
  "/who": (request, response) => {
    response.setHeader("set-cookie", `of=${request.headers.host?.split(".")[0]}`);
    html(
      response,
      `<p id="who"></p><script>who.textContent = location.origin + " " + document.cookie</script>`,
    );
  },
  "/to-b": goesTo(() => world.at("b", "/who"), { "set-cookie": "secret=of-a" }),
  "/to-private": goesTo(() => "http://10.0.0.1/"),
  "/to-stranger": goesTo(() => world.at("stranger")),
  "/to-file": goesTo(() => ownFile()),
  "/frame": say(
    () =>
      `<iframe src="${world.at("b", "/who")}"></iframe><iframe src="${world.at("stranger")}"></iframe><iframe src="http://10.0.0.1/"></iframe>`,
  ),
  "/file-frame": say(
    () => `<p>here</p><iframe src="${ownFile()}"></iframe><a id="link" href="${ownFile()}">x</a>
      <script>link.click(); window.open("${ownFile()}"); fetch("${ownFile()}").catch(() => 0)</script>`,
  ),
  "/data-frame": say(
    () =>
      `<iframe src="data:text/html,<script>fetch('${world.at("stranger")}').catch(()=>0)</script>"></iframe>`,
  ),
  "/hints": say(
    () => `<link rel="dns-prefetch" href="//names-stranger.example"><link rel="preconnect" href="${world.at("near-stranger")}">
      <link rel="prefetch" href="${world.at("far-stranger")}"><link rel="modulepreload" href="${world.at("code-stranger", "/x.js")}">
      <script type="speculationrules">{"prerender":[{"urls":["${world.at("rules-stranger")}"]}]}</script>
      <img src="${world.at("img-stranger", "/x.png")}"><p>hints</p>
      <script>navigator.sendBeacon("${world.at("beacon-stranger")}", "x")</script>`,
  ),
  "/worker": say(() => `<script>new Worker("/worker.js"); new SharedWorker("/worker.js")</script>`),
  "/worker.js": (_request, response) => {
    response.writeHead(200, { "content-type": "text/javascript" });
    response.end(
      `fetch("${world.at("worker-stranger")}").catch(() => 0); fetch("http://10.0.0.1/").catch(() => 0);`,
    );
  },
  "/service": does(
    () => `return typeof (await navigator.serviceWorker.register("/service.js")).scope;`,
  ),
  "/service.js": (_request, response) => {
    response.writeHead(200, { "content-type": "text/javascript" });
    response.end(`fetch("${world.at("service-stranger")}").catch(() => 0);`);
  },
  "/socket": does(
    () => `const go = (url) => new Promise((done) => { const s = new WebSocket(url); s.onerror = () => done("no"); s.onopen = () => done("open"); });
      return [await go("ws://10.0.0.1/"), await go("${world.at("socket-stranger").replace("http", "ws")}"), await go("${world.at("a", "/ws").replace("http", "ws")}")].join(" ");`,
  ),
  "/ways-out": does(
    () => `const rtc = new RTCPeerConnection({ iceServers: [{ urls: "stun:127.0.0.1:${ear.port}" }, { urls: "turn:127.0.0.1:${ear.port}", username: "a", credential: "b" }] });
      rtc.createDataChannel("x"); const found = []; rtc.onicecandidate = (e) => { if (e.candidate) found.push(e.candidate.candidate); };
      await rtc.setLocalDescription(await rtc.createOffer());
      try { await Promise.race([new WebTransport("https://127.0.0.1:${ear.port}/").ready, late(1500)]); } catch {}
      await late(2000); return "ways " + found.length;`,
  ),
  // Every name ends in localhost: a Chromium that looks one up finds it on this computer, and asks nobody outside.
  "/names": does(
    () => `document.head.insertAdjacentHTML("beforeend", '<link rel="dns-prefetch" href="//hint.localhost">');
      const img = new Image(); img.src = "http://img.localhost:${world.port}/x.png"; new Image().src = "https://safe.localhost/x.png";
      const rtc = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.localhost:${ear.port}" }] });
      rtc.createDataChannel("x"); await rtc.setLocalDescription(await rtc.createOffer());
      await late(2000); return "named";`,
  ),
  "/asks-b": does(
    () => `const go = (method) => fetch("${world.at("b", "/order")}", { method, headers: { "x-own": "1" } }).then((r) => r.status, () => "no");
      return [await go("DELETE"), await go("GET")].join(" ");`,
  ),
  "/order": say(() => "done"),
  "/near": does(
    () => `const go = (host) => fetch("http://" + host + ":${world.port}/order", { mode: "no-cors" }).then(() => "there", () => "no");
      return [await go("127.0.0.1"), await go("localhost")].join(" ");`,
  ),
  // A site that asks for a password, once as itself and once in the words of the door.
  "/who-are-you": (request, response) => {
    given.push(request.headers.authorization, request.headers["proxy-authorization"]);
    const ask = 'Basic realm="run"';
    const status = request.url?.endsWith("?as-door") ? 407 : 401;
    response.writeHead(status, { "www-authenticate": ask, "proxy-authenticate": ask }).end("who?");
  },
  "/drop": (request) => void request.socket.destroy(),
  // Everything that a page of this host can read of the answer to such a request, which only the door can have written.
  "/reads-door": does(
    () => `const answer = await fetch("/drop"); const old = new XMLHttpRequest(); old.open("GET", "/drop", false); old.send();
      return answer.status + " " + JSON.stringify([...answer.headers]) + " " + old.getAllResponseHeaders();`,
  ),
  "/alt": (_request, response) => {
    response.setHeader("alt-svc", `h3="127.0.0.1:${ear.port}"; ma=9999, h2="10.0.0.1:443"`);
    html(response, "alt");
  },
};

beforeAll(async () => {
  world = await worldWith(pages);
  ear = await earForUdp();
});
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "browser-wall-"));
  world.seen.length = 0;
  world.asked.length = 0;
});
afterEach(async () => {
  for (const run of runs.splice(0)) await run.close();
  rmSync(folder, { recursive: true, force: true });
});
afterAll(async () => {
  ear.close();
  await world.close();
});

/** A browser that may reach these names of the world. */
async function open(
  names: readonly string[],
  more: Partial<OpenOptions> = {},
): Promise<BrowserRun> {
  const targets = names.map((name) => new URL(world.at(name)).host);
  const run = await BrowserRun.open({
    ...{ folder, allowed: LOOPBACK, signal: new AbortController().signal, resolve: world.resolve },
    mayReach: (target) => targets.includes(target),
    ...more,
  });
  runs.push(run);
  return run;
}

/** What the page of `does` has written at the end. */
async function saidBy(run: BrowserRun): Promise<string> {
  await expect.poll(async () => (await run.text()).text).toMatch(/said: /);
  return (await run.text()).text;
}
const targetsOf = (run: BrowserRun) => run.refusals.map(({ target }) => target);
const strangers = () => world.seen.filter(({ host }) => host.includes("stranger"));

describe("a page of an allowed host", () => {
  it("is opened under its name, which only the resolver of the door knows", async () => {
    const run = await open(["a"]);
    expect(await run.navigate(world.at("a"))).toMatchObject({
      ok: true,
      status: 200,
      title: "Αρχή",
    });
    expect((await run.text()).text).toContain("Σελίδα δοκιμής");
    expect(new Set(world.asked)).toEqual(new Set(["a.example"]));
  });

  it("a page after a redirect has the origin and the cookies of its own host, and never those of the one before", async () => {
    const run = await open(["a", "b"]);
    const went = await run.navigate(world.at("a", "/to-b"));
    expect(went).toMatchObject({ ok: true, url: world.at("b", "/who") });
    expect((await run.text()).text).toBe(`http://b.example:${world.port} of=b`);
    expect(world.seen.find(({ path }) => path === "/who")?.cookie).toBe("");
  });

  it("a request that another host has to allow first is asked about at that host, by the browser itself", async () => {
    const run = await open(["a", "b"]);
    await run.navigate(world.at("a", "/asks-b"));
    expect(await saidBy(run)).toBe("said: no no");
    const atB = world.seen.filter(({ host }) => host.startsWith("b."));
    expect(atB.map(({ method }) => method)).toEqual(["OPTIONS", "OPTIONS"]);
  });
});

describe("a word in the surroundings of the person that opens a way around the door", () => {
  const WORD = "PLAYWRIGHT_DISABLE_FORCED_CHROMIUM_PROXIED_LOOPBACK";
  afterEach(() => void delete process.env[WORD]);

  it("changes nothing: also what is on this computer is reached through the door alone", async () => {
    process.env[WORD] = "1";
    const run = await open(["a"]);
    await run.navigate(world.at("a", "/near"));
    // Without a tunnel the door answers itself, and a page takes its no for an answer that it may not read.
    expect(await saidBy(run)).toMatch(/^said: /);
    expect(new Set(targetsOf(run))).toEqual(
      new Set([`127.0.0.1:${world.port}`, `localhost:${world.port}`]),
    );
    expect(world.seen.map(({ host }) => host.split(":")[0])).not.toContain("127.0.0.1");
  });
});

describe("what a page tries, and where it does not get", () => {
  it("a redirect to a private address, and one to a host that nobody has allowed", async () => {
    const run = await open(["a"]);
    const first = await run.navigate(world.at("a", "/to-private"));
    expect(first).toMatchObject({
      ok: false,
      reason: expect.stringContaining("private address 10.0.0.1"),
    });
    const second = await run.navigate(world.at("a", "/to-stranger"));
    expect(second).toMatchObject({
      ok: false,
      reason: expect.stringContaining("nobody has allowed"),
    });
    expect(targetsOf(run)).toEqual(["10.0.0.1:80", `stranger.example:${world.port}`]);
    expect([strangers(), world.asked.includes("stranger.example")]).toEqual([[], false]);
  });

  it("a frame: the allowed one is there, and the others are refused", async () => {
    const run = await open(["a", "b"]);
    expect(await run.navigate(world.at("a", "/frame"))).toMatchObject({ ok: true });
    await expect
      .poll(() => targetsOf(run).toSorted())
      .toEqual(["10.0.0.1:80", `stranger.example:${world.port}`]);
    expect(world.seen.some(({ host }) => host.startsWith("b."))).toBe(true);
    expect(strangers()).toEqual([]);
  });

  it("a file in a frame, behind a link, in a window, in a request and behind a redirect", async () => {
    writeFileSync(join(folder, "own.html"), `<img src="${world.at("a", "/from-file")}">`);
    const run = await open(["a"]);
    await run.navigate(world.at("a", "/file-frame"));
    await new Promise((done) => setTimeout(done, 1_000));
    expect(await run.text()).toMatchObject({
      text: "here\n\nx",
      url: world.at("a", "/file-frame"),
    });
    expect(await run.navigate(world.at("a", "/to-file"))).toMatchObject({ ok: false });
    await expect(run.text()).rejects.toThrow("no page is open");
    expect(world.seen.map(({ path }) => path)).not.toContain("/from-file");
  });

  it("a page in the address of a frame has no way of its own", async () => {
    const run = await open(["a"]);
    await run.navigate(world.at("a", "/data-frame"));
    await expect.poll(() => targetsOf(run)).toContain(`stranger.example:${world.port}`);
    expect(strangers()).toEqual([]);
  });

  it("hints, beacons, images and pages made ready beforehand", async () => {
    const run = await open(["a"]);
    await run.navigate(world.at("a", "/hints"));
    await expect.poll(() => targetsOf(run)).toContain(`img-stranger.example:${world.port}`);
    await new Promise((done) => setTimeout(done, 1_500));
    // The door has asked for none of the names, and Chromium itself asks for none at all (see below).
    expect(new Set(world.asked)).toEqual(new Set(["a.example"]));
    expect(strangers()).toEqual([]);
  });

  it("workers of both kinds", async () => {
    const run = await open(["a"]);
    await run.navigate(world.at("a", "/worker"));
    await expect
      .poll(() => new Set(targetsOf(run)))
      .toEqual(new Set(["10.0.0.1:80", `worker-stranger.example:${world.port}`]));
    expect(strangers()).toEqual([]);
  });

  it("a service worker, which a page can have, gets no further than its page", async () => {
    const run = await open(["localhost"]);
    await run.navigate(world.at("localhost", "/service"));
    expect(await saidBy(run)).toBe("said: string");
    await expect.poll(() => targetsOf(run)).toContain(`service-stranger.example:${world.port}`);
    expect(strangers()).toEqual([]);
  });

  it("sockets to a private address and to a stranger", async () => {
    const run = await open(["a"]);
    await run.navigate(world.at("a", "/socket"));
    expect(await saidBy(run)).toBe("said: no no no");
    expect(new Set(targetsOf(run))).toEqual(
      new Set(["10.0.0.1:80", `socket-stranger.example:${world.port}`]),
    );
    // The one to its own host got through the door, and the server of the test speaks no such protocol.
    expect(world.seen.some(({ path }) => path === "/ws")).toBe(true);
  });

  it("calls between browsers and other ways without a connection send nothing at all", async () => {
    const run = await open(["localhost"]);
    const before = ear.packets;
    // On this name a page may use everything that it may use on https.
    await run.navigate(world.at("localhost", "/ways-out"));
    expect(await saidBy(run)).toBe("said: ways 0");
    await run.navigate(world.at("localhost", "/alt"));
    await run.navigate(world.at("localhost", "/alt"));
    expect(ear.packets).toBe(before);
  });
});

describe("an answer of the door itself", () => {
  it("is what its password is for, and a site that asks for one in the same words gets none", async () => {
    const run = await open(["a"]);
    for (const [path, status] of [
      ["/who-are-you", 401],
      ["/who-are-you?as-door", 407],
    ] as const)
      expect(await run.navigate(world.at("a", path))).toMatchObject({ ok: false, status });
    expect([given.length, given.filter((one) => one !== undefined)]).toEqual([4, []]);
    // The door still knows its browser.
    expect(await run.navigate(world.at("a"))).toMatchObject({ ok: true });
  });

  it("is known by a word that no page can read, so none can hide behind it and say that nobody answers there", async () => {
    const run = await open(["a"]);
    await run.navigate(world.at("a", "/reads-door"));
    const said = await saidBy(run);
    expect(said).toMatch(/^said: 502 /);
    expect(said).not.toContain(run.door.mark);
    expect(await run.navigate(world.at("a", "/drop"))).toMatchObject({
      ok: false,
      status: 502,
      reason: "nobody answers there",
    });
  });
});

/** What the record of Chromium about its own network says, as far as it is of use here. */
interface NetRecord {
  readonly constants: { readonly logEventTypes: Readonly<Record<string, number>> };
  readonly events: readonly {
    readonly type: number;
    readonly params?: { readonly host?: string };
  }[];
}

describe("the names that Chromium itself looks up", () => {
  it("none that a page has named, and no datagram goes out, by its own record", async () => {
    world.stands("page.localhost", ["127.0.0.1"]);
    const door = await Door.open({
      ...{ allowed: LOOPBACK, resolve: world.resolve, refused: () => undefined },
      mayReach: (target) => target.startsWith("page.localhost:"),
    });
    const record = join(folder, "net.json");
    const profile = join(folder, "profile");
    // As a run starts it, and it writes down what it does.
    const how = startOf(profile, door);
    const args = [...how.args, `--log-net-log=${record}`];
    const context = await chromium.launchPersistentContext(profile, { ...how, args });
    try {
      const page = context.pages()[0] ?? (await context.newPage());
      await page.goto(world.at("page.localhost", "/names"));
      await expect.poll(() => page.textContent("#said")).toBe("said: named");
    } finally {
      await context.close();
      await door.close();
    }
    const { constants, events } = JSON.parse(readFileSync(record, "utf8")) as NetRecord;
    const asks = constants.logEventTypes.HOST_RESOLVER_MANAGER_REQUEST;
    const names = events.flatMap(({ type, params }) =>
      type === asks && params?.host !== undefined ? [params.host] : [],
    );
    // It wants to know for each host whether it is near. What it gets to look up is the name of nothing.
    expect(names.length).toBeGreaterThan(0);
    expect(names.filter((name) => !/^https?:[/][/]~notfound(?::[0-9]+)?$/.test(name))).toEqual([]);
    // For a call between browsers it opens sockets of its own, beside the door. It hears with them, and says nothing.
    const { UDP_BYTES_SENT: sent = Number.NaN } = constants.logEventTypes;
    expect([sent, events.filter(({ type }) => type === sent)]).toEqual([expect.any(Number), []]);
  });
});

describe("a name and an address in every spelling", () => {
  it("a name that is another address the second time gets there once", async () => {
    world.stands("turns.example", ["127.0.0.1"], ["10.0.0.1"]);
    const run = await open(["turns"]);
    expect(await run.navigate(world.at("turns"))).toMatchObject({ ok: true });
    const before = world.seen.length;
    const again = await run.navigate(world.at("turns", "/who"));
    expect(again).toMatchObject({ ok: false, reason: expect.stringContaining("10.0.0.1") });
    expect(world.seen).toHaveLength(before);
  });

  it.each([
    ["127.0.0.1", "loopback"],
    ["2130706433", "loopback"],
    ["0x7f.1", "loopback"],
    ["127.0.0.1.", "loopback"],
    ["localhost.", "loopback"],
    ["[::1]", "loopback"],
    ["[::ffff:127.0.0.1]", "loopback"],
    ["0.0.0.0", "unspecified"],
    ["[::]", "unspecified"],
    ["192.168.1.1", "private"],
    ["[fd00::1]", "private"],
    ["169.254.169.254", "link-local"],
    ["[64:ff9b::7f00:1]", "loopback"],
  ])("%s is refused as %s, also for a page that is there already", async (host, why) => {
    const nothing = { loopback: false, privateNetworks: false };
    const run = await open([], { allowed: nothing, mayReach: () => true });
    const answer = await run.navigate(`http://${host}:${world.port}/`);
    expect(answer).toMatchObject({ ok: false, reason: expect.stringContaining(why) });
    expect(world.seen).toEqual([]);
  });

  it("a Greek name goes to the door in its written form, and a name with a dot at the end is the same name", async () => {
    const greek = "xn--hxajbheg2az3al.example";
    const run = await open([greek, "a"]);
    expect(await run.navigate(`http://παράδειγμα.example:${world.port}/`)).toMatchObject({
      ok: true,
    });
    expect(await run.navigate(`http://a.example.:${world.port}/`)).toMatchObject({ ok: true });
    expect(world.asked).toEqual(expect.arrayContaining([greek, "a.example"]));
  });
});

describe("without the door", () => {
  it("Chromium reaches nothing, also not the hosts that were allowed", async () => {
    const run = await open(["a", "localhost"]);
    expect(await run.navigate(world.at("a"))).toMatchObject({ ok: true });
    await run.door.close();
    world.seen.length = 0;
    for (const url of [
      world.at("a"),
      `http://127.0.0.1:${world.port}/`,
      `http://localhost:${world.port}/`,
    ])
      expect((await run.navigate(url)).ok).toBe(false);
    expect(world.seen).toEqual([]);
  });
});
