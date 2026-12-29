/** Servers over HTTP on this computer: sessions, deadlines, cancel, and answers that are none (plan H4). */
import { setTimeout as pause } from "node:timers/promises";
import { ALL_OFF, type Approver } from "@harness/tools";
import { afterEach, describe, expect, it } from "vitest";
import { closeServers, overHttp, stopWhenCalled, withServers } from "./support/servers.ts";

afterEach(closeServers);
const direct = { settings: ALL_OFF };

describe("a server over HTTP", () => {
  it("gives its tools, answers in Greek and with data, and says when they change", async () => {
    const server = await overHttp({}, { headers: { "X-Region": "Attica" } });
    const at = await withServers([server.settings]);
    expect(at.servers.status()).toMatchObject([{ state: "ready", problem: null }]);
    await at.call("tool_search", { load: ["mcp__demo__echo"] });
    const said = await at.call("tool_search", {
      call: "mcp__demo__echo",
      arguments: { text: "γεια σου, world" },
    });
    expect(said.text).toBe("Είπες: γεια σου, world");
    const script = "return (await tools.mcp__demo__add({ a: 1.5, b: 2 })).sum";
    expect((await at.call("code", { script })).text).toBe("3.5");
    expect(
      server
        .log()
        .every(({ http, headers }) => http === undefined || headers?.["x-region"] === "Attica"),
    ).toBe(true);
    expect((await at.call("code", { script: "return await tools.mcp__demo__grow({})" })).text).toBe(
      "grown",
    );
    const steering = at.tools.steering();
    let heard: readonly unknown[] = [];
    for (let tries = 0; heard.length === 0 && tries < 100; tries += 1) {
      await pause(50);
      heard = await steering();
    }
    expect(heard).toEqual(["[harness] The tools of mcp:demo have changed. New: mcp__demo__late."]);
  });

  it("asks the kernel about its host and port, for the start and for each call", async () => {
    const server = await overHttp();
    const about: unknown[] = [];
    let isAllowed = true;
    // stands in: the person at the screen, with the answer that this test needs. The rules are those of the kernel.
    const approver: Approver = {
      ask: async ({ request, tool }) => {
        about.push([tool, request]);
        return isAllowed ? { yes: true } : { yes: false, reason: "όχι" };
      },
    };
    const at = await withServers([server.settings], { ...direct, approver });
    const target = new URL(server.settings.url).host;
    const request = { permission: "network_connect", tool_class: "mcp", target };
    // The question, and again after the yes, because the rules can be others by then.
    expect(at.kernel.asked).toEqual([request, request]);
    await at.call("mcp__demo__echo", { text: "x" });
    // The call says which tool gets which values, for the rules of the person about one of them.
    const asked = { ...request, tool: { server: "demo", name: "echo", values: { text: "x" } } };
    // Before anything is planned, right before the call, and after the yes.
    expect(at.kernel.asked).toEqual([request, request, asked, asked, asked]);
    expect(about).toEqual([
      ["mcp:demo", request],
      ["mcp__demo__echo", asked],
    ]);
    isAllowed = false;
    expect((await at.call("mcp__demo__echo", { text: "x" })).code).toBe("ERR_APPROVAL_DENIED");
    const sent = server
      .log()
      .filter(({ http, method }) => http === "POST" && method === "tools/call");
    expect(sent).toHaveLength(1);
    // Values that are too long are not looked at, and the kernel hears that nobody has.
    await at.call("mcp__demo__echo", { text: "x".repeat(64 << 10) });
    expect(at.kernel.asked.at(-1)).toEqual({ ...request, tool: { server: "demo", name: "echo" } });
  });

  it("is not reached without a yes", async () => {
    const server = await overHttp();
    const at = await withServers([server.settings], { begin: false, nobody: true });
    const go = new AbortController().signal;
    expect((await at.servers.start(go))[0]?.problem).toContain("ERR_APPROVAL_REQUIRED");
    expect(server.log()).toEqual([]);
    const other = await withServers([server.settings], { begin: false });
    expect((await other.servers.start(go))[0]?.state).toBe("ready");
  });
});

describe("a server over HTTP at which the person signs in while the run works", () => {
  it("is asked about once more, because the run now acts in the name of the person", async () => {
    const server = await overHttp();
    const asked: string[] = [];
    let signedIn = false;
    const at = await withServers([server.settings], {
      ...direct,
      // stands in: the person at the screen, who says yes each time.
      approver: {
        ask: async ({ summary }) => {
          asked.push(summary);
          return { yes: true };
        },
      },
      // stands in: the way through the kernel, which has tests of its own. Here only whether there is one counts.
      wayTo: async () => (signedIn ? fetch : null),
    });
    const { url } = server.settings;
    const plain = `Connect to the MCP server demo: ${url}`;
    expect(asked).toEqual([plain]);
    await at.servers.again("demo", new AbortController().signal);
    expect(asked).toEqual([plain]);
    signedIn = true;
    await at.servers.again("demo", new AbortController().signal);
    await at.servers.again("demo", new AbortController().signal);
    expect(asked).toEqual([plain, `Connect to the MCP server demo with your sign-in: ${url}`]);
    expect(at.servers.status()[0]?.state).toBe("ready");
  });
});

describe("a server over HTTP that wants a key of the person", () => {
  it("is a question for a person and for no other model, and without a way for the key there is no question", async () => {
    const server = await overHttp({}, { key: { name: "tickets", header: "X-API-Key" } });
    const asked: [string, string][] = [];
    // stands in: the person at the screen, who says yes each time.
    const approver: Approver = {
      ask: async ({ summary, answeredBy }) => {
        asked.push([answeredBy, summary]);
        return { yes: true };
      },
    };
    const without = await withServers([server.settings], { ...direct, approver });
    expect(without.servers.status()[0]?.problem).toContain("ERR_MCP_KEY");
    expect(asked).toEqual([]);
    expect(server.log()).toEqual([]);
    // stands in: the way through the kernel, which adds the key and has tests of its own.
    const wayTo = async () => fetch;
    await withServers([server.settings], { ...direct, approver, wayTo });
    const how = 'with your key "tickets" in the header X-API-Key';
    expect(asked).toEqual([
      ["person", `Connect to the MCP server demo ${how}: ${server.settings.url}`],
    ]);
  });
});

describe("a server over HTTP that nobody has called", () => {
  it("is left when it sends lines without end that say nothing", async () => {
    const server = await overHttp({ mode: "flood-comments" });
    const at = await withServers([server.settings]);
    while (at.servers.status()[0]?.state === "ready") await pause(20);
    // It can also come so early that the start fails.
    const [status] = at.servers.status();
    expect(status?.problem).toContain("it sent more than 10000 lines in a second");
  });

  it("is not asked again and again when it ends its stream each time", async () => {
    const server = await overHttp({ mode: "reconnect" });
    const at = await withServers([server.settings], direct);
    const streams = () => server.log().filter(({ http }) => http === "GET").length;
    while (streams() < 5) await pause(20);
    const [before, began] = [streams(), performance.now()];
    await pause(2_000);
    const seconds = (performance.now() - began) / 1_000;
    expect(streams() - before).toBeLessThanOrEqual(Math.ceil(seconds) * 5 + 5);
    expect(at.servers.status()[0]?.state).toBe("ready");
  });
});

describe("a call over HTTP that gets no result", () => {
  it("is cancelled in the server too, and a change stays unknown, because the server is elsewhere", async () => {
    const server = await overHttp();
    const at = await withServers([server.settings], direct);
    expect(await at.call("mcp__demo__slow", {}, stopWhenCalled(server))).toEqual({
      ok: false,
      code: "ERR_TOOL_STOPPED",
      text: "demo was told to stop. It runs elsewhere, so nobody here knows whether it still works on this.",
      effect: "unknown",
    });
    for (let tries = 0; tries < 100; tries += 1) {
      if (server.log().some(({ method }) => method === "stopped by the client")) break;
      await pause(20);
    }
    expect(server.log().map(({ method }) => method)).toEqual(
      expect.arrayContaining(["notifications/cancelled", "stopped by the client"]),
    );
    // The session is still there for the next call.
    expect((await at.call("mcp__demo__echo", { text: "x" })).ok).toBe(true);
  });

  it.each([
    ["hang-call", "ERR_TOOL_TIMEOUT", "unknown", "did not answer within 0.5 seconds"],
    ["status-500", "ERR_MCP_LOST", "unknown", "status 500: σφάλμα inside"],
    ["status-401", "ERR_MCP_REFUSED", "none", "wants you to sign in: "],
    ["redirect", "ERR_MCP_LOST", "unknown", "leads to another address"],
    ["cut-stream", "ERR_MCP_LOST", "unknown", "response stream failed"],
    ["wrong-json", "ERR_MCP_LOST", "unknown", "JSON"],
    ["flood-line", "ERR_MCP_LOST", "unknown", "exceeds 100000 bytes"],
  ] as const)("%s", async (mode, code, effect, why) => {
    // Only the one that hangs may run into its time, also on a busy computer.
    const callMs = mode === "hang-call" ? 500 : 15_000;
    const server = await overHttp({ mode }, { limits: { callMs, messageBytes: 100_000 } });
    const at = await withServers([server.settings], direct);
    const done = await at.call("mcp__demo__note", { text: "x" });
    expect(done).toMatchObject({ ok: false, code, effect });
    expect(done.text).toContain(why);
    // Never a second time by itself.
    expect(server.log().filter(({ method }) => method === "tools/call")).toHaveLength(1);
  });

  it("and one to a server that is not there", async () => {
    const settings = { kind: "http", name: "demo", url: "http://127.0.0.1:1/mcp" } as const;
    const at = await withServers([settings]);
    expect(at.servers.status()[0]).toMatchObject({ state: "failed", tools: [] });
    expect(at.servers.status()[0]?.problem).toContain("ERR_MCP_START");
  });
});
