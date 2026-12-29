/**
 * The servers of a run as the person sees them (plan M8.2 `/mcp` and `servers`): whether each answers, what it offers, whether it
 * is on for this run, and how it begins again after a fall. Each start is asked for again, as it always is.
 */

import type { Question } from "@harness/tools";
import { afterEach, describe, expect, it } from "vitest";
import { closeServers, isAlive, program, withServers } from "./support/servers.ts";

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

function slowPerson() {
  const asked: Question[] = [];
  const waiting: (() => void)[] = [];
  let isSlow = false;
  return {
    asked,
    /** From now on every question waits until `yes`. */
    slow: () => {
      isSlow = true;
    },
    yes: () => {
      for (const one of waiting.splice(0)) one();
    },
    // stands in: the person at the screen, who takes their time. The rules are those of the kernel.
    approver: {
      ask: async (question: Question) => {
        asked.push(question);
        if (isSlow) await new Promise<void>((done) => waiting.push(done));
        return { yes: true as const };
      },
    },
  };
}
const startsOf = (stand: { log(): { readonly method?: string; readonly pid?: number }[] }) =>
  stand.log().filter(({ method }) => method === "started");
const moment = (ms = 300) => new Promise((done) => setTimeout(done, ms));

describe("a server that is switched off while something is under way", () => {
  it("does not start any more when the yes to its start comes later", async () => {
    const stand = program();
    const person = slowPerson();
    const at = await withServers([stand.settings], { begin: false, approver: person.approver });
    person.slow();
    const starting = at.servers.start(signal());
    await expect.poll(() => person.asked.length).toBe(1);
    await at.servers.setOn("demo", false);
    person.yes();
    await starting;
    await moment();
    expect(startsOf(stand)).toEqual([]);
    // Off is what the person wanted, and no problem of the server.
    expect(at.servers.status()[0]).toMatchObject({ state: "off", tools: [], problem: null });
  });

  it("puts no tool on the shelf and leaves no program when it is off before it has answered", async () => {
    const stand = program({ mode: "hang-start" });
    const at = await withServers([stand.settings], { begin: false });
    const starting = at.servers.start(signal());
    await expect.poll(() => startsOf(stand).length, { timeout: 10_000 }).toBe(1);
    const began = performance.now();
    await at.servers.setOn("demo", false);
    await starting;
    // Its own time to answer is twenty seconds.
    expect(performance.now() - began).toBeLessThan(10_000);
    expect(isAlive(startsOf(stand)[0]?.pid)).toBe(false);
    expect(at.servers.status()[0]).toMatchObject({ state: "off", tools: [] });
  });

  it("does not come back for a call that was asked for before", async () => {
    const stand = program();
    const person = slowPerson();
    const at = await withServers([stand.settings], {
      approver: person.approver,
      hasNoRules: true,
    });
    await at.call("tool_search", { load: ["mcp__demo__note"] });
    person.slow();
    const before = person.asked.length;
    const values = { call: "mcp__demo__note", arguments: { text: "x" } };
    const calling = at.call("tool_search", values);
    await expect.poll(() => person.asked.length).toBe(before + 1);
    await at.servers.setOn("demo", false);
    person.yes();
    const said = await calling;
    expect(said.ok).toBe(false);
    expect(said.text).toContain("it is off for this run");
    expect(startsOf(stand)).toHaveLength(1);
    expect(stand.notes()).toEqual([]);
    expect(at.servers.status()[0]).toMatchObject({ state: "off", tools: [] });
  });

  it("comes on as often as the person wants it, whatever it did before", async () => {
    const stand = program({}, { limits: { restarts: 1 } });
    const at = await withServers([stand.settings]);
    for (let time = 0; time < 4; time += 1) {
      await at.servers.setOn("demo", false);
      expect(await at.servers.setOn("demo", true, signal())).toMatchObject({ ok: true });
    }
    expect(startsOf(stand)).toHaveLength(5);
  });

  it("is off from the beginning when the run says so, and can come on later", async () => {
    const stand = program();
    const at = await withServers([stand.settings], { off: ["demo"] });
    expect(startsOf(stand)).toEqual([]);
    expect(at.servers.status()[0]).toMatchObject({ state: "off", on: false, problem: null });
    expect(await at.servers.again("demo", signal())).toMatchObject({ code: "ERR_MCP_OFF" });
    // Neither does a message of the person bring it back that names something of it.
    const read = await at.servers.readResource("demo", "demo://notes", signal());
    expect(read).toMatchObject({ ok: false, code: "ERR_MCP_OFF" });
    expect(startsOf(stand)).toEqual([]);
    expect(at.servers.status()[0]?.problem).toBeNull();
    expect(await at.servers.setOn("demo", true, signal())).toMatchObject({ ok: true });
    expect(at.servers.status()[0]?.tools).toContain("mcp__demo__echo");
  });

  it("can be on again at once", async () => {
    const at = await withServers([program().settings]);
    const [off, on] = [at.servers.setOn("demo", false), at.servers.setOn("demo", true, signal())];
    await off;
    expect(await on).toMatchObject({ ok: true });
    expect(at.servers.status()[0]).toMatchObject({ state: "ready", on: true });
    expect(at.servers.status()[0]?.tools).toContain("mcp__demo__echo");
  });
});

describe("begin again after a fall", () => {
  it("connects anew also when the server is there, with one more question", async () => {
    const stand = program();
    const person = slowPerson();
    const at = await withServers([stand.settings], { approver: person.approver });
    const [first] = startsOf(stand);
    expect(await at.servers.again("demo", signal())).toMatchObject({ ok: true });
    expect(startsOf(stand)).toHaveLength(2);
    expect(isAlive(first?.pid)).toBe(false);
    expect(at.servers.status()[0]).toMatchObject({ state: "ready" });
    expect(person.asked).toHaveLength(2);
  });

  it("is not refused because somebody else who waited for the same start has gone", async () => {
    const stand = program();
    const person = slowPerson();
    const at = await withServers([stand.settings], { begin: false, approver: person.approver });
    person.slow();
    const gone = new AbortController();
    const first = at.servers.check("demo", gone.signal);
    const second = at.servers.check("demo", signal());
    await expect.poll(() => person.asked.length).toBe(1);
    gone.abort();
    expect(await first).toMatchObject({ ok: false });
    await expect.poll(() => person.asked.length).toBe(2);
    person.yes();
    expect(await second).toMatchObject({ ok: true, text: "demo answers" });
  });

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
