/**
 * The servers of a run as the person sees them (plan M8.2 `/mcp` and `servers`): whether each answers, what it offers, whether it
 * is on for this run, and how it begins again after a fall. Each start is asked for again, as it always is.
 */
import { afterEach, describe, expect, it } from "vitest";
import { closeServers, program, withServers } from "./support/servers.ts";

afterEach(async () => {
  await closeServers();
});

const signal = () => new AbortController().signal;

describe("what the person can see of the servers", () => {
  it("says for each server whether it answers, and what it offers", async () => {
    const at = await withServers([program().settings]);
    const answer = await at.servers.check("demo", signal());
    expect(answer).toMatchObject({ ok: true, text: "demo answers", effect: "none" });
    expect(at.servers.status()).toMatchObject([
      { name: "demo", state: "ready", on: true, offers: { resources: true, prompts: true } },
    ]);
  });

  it("says that a server offers no resources when it has none", async () => {
    const at = await withServers([program({ offers: ["prompts"] }).settings]);
    expect(at.servers.status()).toMatchObject([{ offers: { resources: false, prompts: true } }]);
  });

  it("says that a server does not answer, and why, when it cannot be started", async () => {
    const at = await withServers(
      [program({ mode: "crash-start" }, { limits: { connectMs: 500 } }).settings],
      { begin: false },
    );
    const answer = await at.servers.check("demo", signal());
    expect(answer.ok).toBe(false);
    expect(answer.text).toContain("demo:");
    expect(at.servers.status()[0]).toMatchObject({ state: "failed", on: true });
  });
});

describe("switching a server off and on for this run", () => {
  it("takes its tools off the shelf while it is off, and puts them back when it is on", async () => {
    const at = await withServers([program().settings]);
    expect(at.servers.status()[0]?.tools).toContain("mcp__demo__echo");
    await at.servers.setOn("demo", false);
    expect(at.servers.status()[0]).toMatchObject({ state: "off", on: false, tools: [] });
    const refused = await at.servers.readResource("demo", "demo://notes", signal());
    expect(refused).toMatchObject({ ok: false, code: "ERR_MCP_OFF" });
    await at.servers.setOn("demo", true, signal());
    expect(at.servers.status()[0]).toMatchObject({ state: "ready", on: true });
    expect(at.servers.status()[0]?.tools).toContain("mcp__demo__echo");
  });

  it("does not start a server that is off, so nothing is asked of it", async () => {
    const stand = program();
    const at = await withServers([stand.settings], { begin: false });
    await at.servers.setOn("demo", false);
    await at.servers.start(signal());
    expect(stand.log().filter(({ method }) => method === "started")).toEqual([]);
    expect(at.servers.status()[0]).toMatchObject({ state: "off", on: false });
  });
});

describe("begin again after a fall", () => {
  it("starts a server again when the person asks, after it has ended", async () => {
    const stand = program({ mode: "crash-call" });
    const at = await withServers([stand.settings]);
    await at.call("tool_search", { load: ["mcp__demo__echo"] });
    const fell = await at.call("tool_search", {
      call: "mcp__demo__echo",
      arguments: { text: "x" },
    });
    expect(fell.ok).toBe(false);
    expect(at.servers.status()[0]).toMatchObject({ state: "idle" });
    const again = await at.servers.again("demo", signal());
    expect(again).toMatchObject({ ok: true, text: "demo is ready again" });
    expect(at.servers.status()[0]).toMatchObject({ state: "ready" });
    // The stand-in writes that it has started, once for each start.
    expect(stand.log().filter(({ method }) => method === "started")).toHaveLength(2);
  });
});
