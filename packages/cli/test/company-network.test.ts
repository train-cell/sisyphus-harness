/**
 * `config/network.json`: the proxy and the certificates of a company, for what the harness itself asks. The command line, the kernel and the
 * door are the real ones. stands in: a proxy on this computer, which leads every way to a site of the test, for the proxy of a company; and
 * the replay server, for a real model.
 */
import { chmodSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createSecure } from "node:https";
import { type AddressInfo, connect } from "node:net";
import { join } from "node:path";
import { createServer as createTls } from "node:tls";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { testCertificate } from "../../bff/test/support/home.ts";
import { closeProxies, closing, listening, proxyTo } from "../../browser/test/support/proxy.ts";
import { html, type World, worldWith } from "../../browser/test/support/world.ts";
import { closeServers, overHttp } from "../../mcp/test/support/servers.ts";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { readCompany } from "../src/work/company.ts";
import { flat } from "./support/team.ts";
import type { Around } from "./support/terminal.ts";
import { Workshop } from "./support/workshop.ts";

/** An address outside. Whatever goes there without the proxy is stopped by the guard of the tests, and the test fails. */
const OUTSIDE = [93, 184, 215, 14].join(".");
const NO_ENV = { HTTPS_PROXY: undefined, HTTP_PROXY: undefined, ALL_PROXY: undefined };
let shop: Workshop;
let world: World;

const place = (name: string) => join(shop.at.home, "config", name);
const network = (file: unknown) =>
  writeFileSync(place("network.json"), JSON.stringify(file), { mode: 0o600 });

beforeAll(async () => {
  world = await worldWith({
    "/": (_request, response) => html(response, "<p>Η τιμή είναι 42.</p>"),
    "/find/search": (_request, response) =>
      void response
        .writeHead(200, { "content-type": "application/json" })
        .end(
          JSON.stringify({ results: [{ title: "A", url: "https://a.example/", content: "b" }] }),
        ),
  });
  shop = await Workshop.open();
  await shop.scene([says(text("Έτοιμο."))]);
  for (const flag of ["tools.web", "browser.enabled"])
    expect((await shop.cli(["flags", "set", flag, "on"])).exit).toBe(0);
});
beforeEach(() => {
  world.seen.length = 0;
  rmSync(place("network.json"), { force: true });
});
afterEach(closeProxies);
afterAll(async () => {
  await closeReplays();
  await shop.close();
  await closeServers();
  await world.close();
});

const use = (tool: string, values: object) => calls(call("w1", tool), args(values));
const DONE = says(text("Εντάξει."));
const seated: Around = {
  ...{ isTerminal: true, columns: 200 },
  replies: [["Allow this once?", "y"]],
};
type Server = Awaited<ReturnType<Workshop["scene"]>>;
const told = (server: Server): string =>
  server.player.requests.at(-1)?.request.messages.at(-1)?.text ?? "";
const run = () => shop.cli(["run", "Διάβασε", "-m", "accept-edits"], seated);

describe("the proxy of a company", () => {
  it("gets every address outside that a page or a search needs, and none of this computer", async () => {
    const { heard, proxy } = await proxyTo(world.port);
    network({ proxy: `http://${proxy.host}:${proxy.port}` });
    const page = await shop.scene([use("web", { do: "read", url: `http://${OUTSIDE}/` }), DONE]);
    expect((await run()).exit).toBe(0);
    expect(told(page)).toContain("Η τιμή είναι 42.");

    writeFileSync(place("search.json"), JSON.stringify({ searxng: `http://${OUTSIDE}/find/` }));
    const search = await shop.scene([use("web", { do: "search", words: "τιμή" }), DONE]);
    expect((await run()).exit).toBe(0);
    expect(told(search)).toContain("https://a.example/");
    expect(heard.map((head) => head.split("\r\n")[0])).toEqual([
      `CONNECT ${OUTSIDE}:80 HTTP/1.1`,
      `CONNECT ${OUTSIDE}:80 HTTP/1.1`,
    ]);

    // The model of this run and this page stand here, and neither has asked the proxy.
    writeFileSync(place("browser.json"), JSON.stringify({ loopback: true }));
    const near = await shop.scene([
      use("web", { do: "read", url: `http://127.0.0.1:${world.port}/` }),
      DONE,
    ]);
    expect((await run()).exit).toBe(0);
    expect(told(near)).toContain("Η τιμή είναι 42.");
    expect(heard).toHaveLength(2);
  });

  it("gets the pages of the browser too", async () => {
    const { heard, proxy } = await proxyTo(world.port);
    network({ proxy: `http://${proxy.host}:${proxy.port}` });
    const server = await shop.scene([
      use("browser", { do: "open", url: `http://${OUTSIDE}/` }),
      use("browser", { do: "text" }),
      DONE,
    ]);
    expect((await run()).exit).toBe(0);
    expect(told(server)).toContain("Η τιμή είναι 42.");
    expect(heard.map((head) => head.split("\r\n")[0])).toContain(`CONNECT ${OUTSIDE}:80 HTTP/1.1`);
  });

  it("can sign with a certificate that stands beside the settings, and with no other", async () => {
    const { cert, key } = testCertificate(OUTSIDE);
    const site = createSecure({ cert, key }, (_request, response) =>
      html(response, "<p>Η τιμή είναι 42.</p>"),
    );
    await new Promise<void>((done) => site.listen(0, "127.0.0.1", done));
    closing(() => new Promise((done) => site.close(done)));
    const { proxy } = await proxyTo((site.address() as AddressInfo).port);
    const address = `http://${proxy.host}:${proxy.port}`;
    const ask = async () => {
      const server = await shop.scene([
        use("web", { do: "read", url: `https://${OUTSIDE}/` }),
        DONE,
      ]);
      expect((await run()).exit).toBe(0);
      return told(server);
    };
    network({ proxy: address });
    expect(await ask()).toMatch(/SELF_SIGNED|UNABLE_TO/);
    writeFileSync(place("company.pem"), cert, { mode: 0o644 });
    network({ proxy: address, certificates: "company.pem" });
    expect(await ask()).toContain("Η τιμή είναι 42.");
  });

  it("can want a password, which no page gets, and the run works on", async () => {
    const { heard, proxy } = await proxyTo(world.port);
    network({
      ...{ proxy: `http://${proxy.host}:${proxy.port}`, names: "proxy" },
      ...{ user: "Μαρία", password_key: "corp-proxy" },
    });
    const page = await shop.scene([use("web", { do: "read", url: `http://${OUTSIDE}/` }), DONE]);
    expect((await run()).exit).toBe(0);
    expect(told(page)).toMatch(/wants a password.*only the kernel has it/s);
    expect(heard).toEqual([]);
  });

  it("gets the messages to a server of tools and the first step of a sign-in there", async () => {
    const behind = await overHttp();
    const { cert, key } = testCertificate(OUTSIDE);
    // stands in: a server of tools on the internet. Behind its certificate the real one of the other tests answers.
    const front = createTls({ cert, key }, (client) => {
      const inner = connect(Number(new URL(behind.settings.url).port), "127.0.0.1");
      client.on("error", () => inner.destroy()).pipe(inner);
      inner.on("error", () => client.destroy()).pipe(client);
    });
    const { heard, proxy } = await proxyTo(await listening(front));
    writeFileSync(place("company.pem"), cert, { mode: 0o644 });
    network({ proxy: `http://${proxy.host}:${proxy.port}`, certificates: "company.pem" });
    writeFileSync(
      place("mcp.json"),
      JSON.stringify({ mcpServers: { far: { type: "http", url: `https://${OUTSIDE}/mcp` } } }),
    );
    closing(() => rmSync(place("mcp.json")));
    const server = await shop.scene([
      calls(call("c1", "tool_search"), args({ load: ["mcp__far__echo"] })),
      calls(call("c2", "mcp__far__echo"), args({ text: "γεια" })),
      DONE,
    ]);
    const ran = await shop.cli(["run", "Ρώτα τον server"], {
      isTerminal: true,
      replies: Array.from({ length: 9 }, () => ["[y", "y"] as const),
    });
    expect(ran.exit, flat(ran)).toBe(0);
    expect(JSON.stringify(server.player.requests)).toContain("Είπες: γεια");
    const asked = heard.length;
    expect(asked).toBeGreaterThan(0);
    expect(new Set(heard.map((head) => head.split("\r\n")[0]))).toEqual(
      new Set([`CONNECT ${OUTSIDE}:443 HTTP/1.1`]),
    );

    const signIn = await shop.cli(["mcp", "signin", "far"], { isTerminal: true });
    expect(flat(signIn)).toContain("far takes messages without a sign-in");
    expect(heard).toHaveLength(asked + 1);

    // Both say what is wrong with the proxy, and neither goes around it.
    network({
      ...{ proxy: `http://${proxy.host}:${proxy.port}`, certificates: "company.pem" },
      ...{ user: "me", password_key: "corp-proxy" },
    });
    const locked = await shop.cli(["mcp", "signin", "far"], { isTerminal: true });
    expect([locked.exit === 0, flat(locked)]).toEqual([
      false,
      expect.stringMatching(/wants a password.*only the kernel/),
    ]);
    await shop.scene([DONE]);
    const without = await shop.cli(["run", "Ρώτα τον server"], {
      isTerminal: true,
      replies: Array.from({ length: 3 }, () => ["[y", "y"] as const),
    });
    expect(without.exit, flat(without)).toBe(0);
    expect(flat(without)).toMatch(/server far is not there.*wants a password/);
    expect(heard).toHaveLength(asked + 1);
  });

  it("is not passed by when its file is wrong or others can change it: the run does not begin", async () => {
    const wrong = async (say: RegExp) => {
      const server = await shop.scene([DONE]);
      const ran = await run();
      expect(ran.exit, flat(ran)).toBe(2);
      expect(flat(ran)).toMatch(say);
      expect(server.player.requests).toEqual([]);
    };
    for (const proxy of [
      "proxy.example:3128",
      "https://proxy.example:3128",
      "http://proxy.example",
      "http://proxy.example:3128/way",
      `http://${["me", "hush"].join(":")}${"@"}proxy.example:3128`,
      7,
    ]) {
      network({ proxy });
      await wrong(/config\/network\.json.*http:\/\/HOST:PORT/s);
    }
    network({ proxies: "" });
    await wrong(/"proxies", which nobody knows/);
    const proxy = "http://proxy.example:3128";
    for (const half of [{ user: "me" }, { password_key: "corp-proxy" }]) {
      network({ proxy, ...half });
      await wrong(/network\.json.*"user" and "password_key" go together, with a proxy/s);
    }
    network({ user: "me", password_key: "corp-proxy" });
    await wrong(/go together, with a proxy/);
    for (const user of ["", "me:hush", "me\nhush", "μ".repeat(129), 7]) {
      network({ proxy, user, password_key: "corp-proxy" });
      await wrong(/"user" is a name without a colon/);
    }
    // Somebody writes the password itself there. No text repeats it.
    network({ proxy, user: "me", password_key: "Tide hush!" });
    const server = await shop.scene([DONE]);
    const ran = await run();
    expect(flat(ran)).toMatch(/"password_key" is the NAME of a stored key/);
    expect(flat(ran)).not.toContain("hush");
    expect(server.player.requests).toEqual([]);
    network({ names: "nobody" });
    await wrong(/"names" is "proxy"/);
    network({ certificates: "no-such.pem" });
    await wrong(/network\.json.*certificates/s);
    writeFileSync(place("company.pem"), "nothing of the kind");
    network({ certificates: "company.pem" });
    await wrong(/network\.json.*certificates/s);
    network({ proxy: "http://proxy.example:3128" });
    chmodSync(place("network.json"), 0o666);
    await wrong(/others can change/);
  });
});

describe("doctor", () => {
  const network_of = async (env: Readonly<Record<string, string | undefined>> = {}) => {
    const around = { env: { ...shop.env, ...NO_ENV, ...env }, columns: 200 };
    const said = await shop.cli(["doctor", "--no-servers"], around);
    const report = await shop.cli(["doctor", "--no-servers", "--json"], around);
    const { checks } = report.json() as { checks: { id: string; state: string; key: string }[] };
    return {
      said: flat(said),
      report: report.out,
      found: checks.find(({ id }) => id === "network"),
    };
  };

  it("has no line about a network that nobody has set up", async () => {
    const { said, found } = await network_of();
    expect(found).toBeUndefined();
    expect(said).not.toMatch(/proxy/i);
  });

  it("says that a proxy of the environment is not used, by the name of its variable alone", async () => {
    const { said, report, found } = await network_of({
      https_proxy: "http://proxy.company.example:3128",
    });
    expect(found).toMatchObject({ state: "limited", key: "network.environment" });
    expect(said).toMatch(/https_proxy.*not used.*config\/network\.json/s);
    expect(said + report).not.toContain("company.example");
  });

  it("names the proxy to the person and not in a report, and says when the file does not count", async () => {
    network({ proxy: "http://proxy.company.example:3128" });
    const good = await network_of({ HTTPS_PROXY: "http://other.example:1" });
    expect(good.found).toMatchObject({ state: "ok", key: "network.proxy" });
    expect(good.said).toContain("proxy.company.example:3128");
    expect(good.report).not.toContain("company.example");
    const person = { user: "me", password_key: "corp-proxy" };
    network({ proxy: "http://proxy.company.example:3128", ...person });
    const locked = await network_of();
    expect(locked.found).toMatchObject({ state: "limited", key: "network.key" });
    expect(locked.said).toMatch(/password_key.*not stored.*key set/s);
    const around = { input: "tide-of-march" };
    expect((await shop.cli(["key", "set", "corp-proxy"], around)).exit).toBe(0);
    const open = await network_of();
    expect(open.found).toMatchObject({ state: "ok", key: "network.password" });
    expect(open.said).toMatch(/proxy\.company\.example:3128.*only the kernel has/s);
    // The kernel would have to ask such a program for every request, so it does not take its word here.
    const words = ["key", "command", "corp-proxy", "--", "/bin/echo", "tide-of-march"];
    expect((await shop.cli(words)).exit).toBe(0);
    expect((await network_of()).found).toMatchObject({ state: "limited", key: "network.key" });
    expect(open.report + locked.report).not.toMatch(/company\.example|corp-proxy/);

    network({ proxy: "nowhere" });
    const bad = await network_of();
    expect(bad.found).toMatchObject({ state: "limited", key: "network.wrong" });
  });
});

it("asks the proxy for names only when the person has written that, and doctor says so", async () => {
  const proxy = "http://proxy.company.example:3128";
  network({ proxy });
  expect(await readCompany(shop.at.home)).toEqual({
    proxy: { host: "proxy.company.example", port: 3128 },
  });
  network({ proxy, names: "proxy" });
  expect((await readCompany(shop.at.home)).proxy).toMatchObject({ takesNames: true });
  const { out } = await shop.cli(["doctor", "--no-servers"], {
    env: { ...shop.env, ...NO_ENV },
    columns: 200,
  });
  expect(out.replace(/\s+/g, " ")).toContain("whose name is unknown here is looked up there");
});

it("stands in the list of settings, and its content does not", async () => {
  network({ proxy: "http://proxy.company.example:3128" });
  const { out, exit } = await shop.cli(["config", "network.json"], { columns: 200 });
  expect([exit, out]).toEqual([0, expect.stringContaining("config/network.json")]);
  expect(out).not.toContain("company.example");
});
