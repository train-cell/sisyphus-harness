/**
 * The evolution surfaces (plan Appendix B and C): flags and profiles, the kill switch and automatic promotion, the radar, arena
 * reports, the queue of candidates, the economics, the gaps and the search of sessions. The kernel is real, and every answer is its own.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Lab } from "./support/lab.ts";
import { Browser, codeOf, dataOf } from "./support/web.ts";

let lab: Lab;
beforeAll(async () => {
  lab = await Lab.open();
});
afterAll(() => lab.close());

const others = { projects: new Set(["elsewhere"]) };

describe("flags and profiles", () => {
  it("are listed, and a flag is set once for one command with the evidence that the kernel keeps", async () => {
    await lab.run("run-evidence-1");
    const server = await lab.serve();
    const browser = await Browser.signIn(server);
    const body = {
      command_id: "flag-set-0001",
      flag_id: "lab.evolve.fastpath",
      model_id: "qwen-local",
      value: { kind: "switch", value: true },
      default_value: { kind: "switch", value: false },
      proven_benefit: true,
      evidence_run_id: "run-evidence-1",
    };
    const first = await browser.change("PUT", "/flags", body);
    expect(first.status).toBe(200);
    const again = await browser.change("PUT", "/flags", body);
    expect(again.status).toBe(200);
    expect(again.text).toBe(first.text);
    const listed = await browser.read<{ items: { flag_id: string }[] }>("/flags");
    expect(listed.items.filter(({ flag_id }) => flag_id === "lab.evolve.fastpath")).toHaveLength(1);
  });

  it("refuses a value that is not a switch, a number or a text, and says why", async () => {
    const server = await lab.serve();
    const browser = await Browser.signIn(server);
    const bad = await browser.change("PUT", "/flags", {
      command_id: "flag-set-0002",
      flag_id: "bad-kind",
      model_id: "replay",
      value: { kind: "switch", value: "yes" },
      default_value: { kind: "switch", value: false },
      proven_benefit: false,
    });
    expect([bad.status, codeOf(bad)]).toEqual([400, "ERR_INVALID_REQUEST"]);
  });

  it("lists the profiles of the kernel", async () => {
    const server = await lab.serve();
    const browser = await Browser.signIn(server);
    const listed = await browser.read<{ items: unknown[] }>("/profiles");
    expect(Array.isArray(listed.items)).toBe(true);
  });
});

describe("the kill switch and automatic promotion", () => {
  it("is read and changed through the kernel, and one switch does not change the other", async () => {
    const server = await lab.serve();
    const browser = await Browser.signIn(server);
    const before = await browser.read<{ evolution_enabled: boolean; growth_enabled: boolean }>(
      "/killswitch",
    );
    const after = dataOf<{ evolution_enabled: boolean; growth_enabled: boolean }>(
      await browser.change("PUT", "/killswitch", {
        command_id: "switch-growth-01",
        growth_enabled: !before.growth_enabled,
      }),
    );
    expect(after.growth_enabled).toBe(!before.growth_enabled);
    expect(after.evolution_enabled).toBe(before.evolution_enabled);
    const read = await browser.read<{ growth_enabled: boolean }>("/killswitch");
    expect(read.growth_enabled).toBe(!before.growth_enabled);
  });

  it("a change that names no switch is refused", async () => {
    const server = await lab.serve();
    const browser = await Browser.signIn(server);
    const bare = await browser.change("PUT", "/killswitch", { command_id: "switch-none-01" });
    expect([bare.status, codeOf(bare)]).toEqual([400, "ERR_INVALID_REQUEST"]);
  });

  it("automatic promotion is read through the kernel, and turning it on needs a sealed checkout, but turning it off is always possible", async () => {
    const server = await lab.serve();
    const browser = await Browser.signIn(server);
    const read = await browser.read<{ switched_on: boolean; may_promote: boolean }>("/autopromote");
    expect(read.may_promote).toBe(false);
    const refused = await browser.change("PUT", "/autopromote", {
      command_id: "autopromote-01",
      enabled: true,
    });
    expect([refused.status, codeOf(refused)]).toEqual([403, "ERR_RING0_UNSEALED"]);
    const off = dataOf<{ switched_on: boolean }>(
      await browser.change("PUT", "/autopromote", { command_id: "autopromote-02", enabled: false }),
    );
    expect(off.switched_on).toBe(false);
    const bad = await browser.change("PUT", "/autopromote", {
      command_id: "autopromote-03",
      enabled: "yes",
    });
    expect([bad.status, codeOf(bad)]).toEqual([400, "ERR_INVALID_REQUEST"]);
  });
});

describe("away mode and the radar", () => {
  it("is read through the kernel, and it is off until somebody sets it", async () => {
    const server = await lab.serve();
    const browser = await Browser.signIn(server);
    const mode = await browser.read<{ is_on: boolean; may_run: string[] }>("/away");
    expect(mode.is_on).toBe(false);
    expect(Array.isArray(mode.may_run)).toBe(true);
  });

  it("lists the ideas of the kernel, which are none until one is added", async () => {
    const server = await lab.serve();
    const browser = await Browser.signIn(server);
    const listed = await browser.read<{ items: unknown[] }>("/ideas");
    expect(listed.items).toEqual([]);
  });
});

describe("the queue of candidates", () => {
  it("is listed, and a candidate that the kernel does not have is not made up", async () => {
    const server = await lab.serve();
    const browser = await Browser.signIn(server);
    const queue = await browser.read<{ items: unknown[] }>("/evolve/queue?limit=5");
    expect(queue.items).toEqual([]);
    const missing = await browser.get("/evolve/candidates/cand-unknown-1");
    expect([missing.status, codeOf(missing)]).toEqual([404, "ERR_NOT_FOUND"]);
    const badStatus = await browser.get("/evolve/queue?status=invented");
    expect([badStatus.status, codeOf(badStatus)]).toEqual([400, "ERR_INVALID_REQUEST"]);
  });

  it("an approval or a rejection of a candidate that the kernel does not have does nothing", async () => {
    const server = await lab.serve();
    const browser = await Browser.signIn(server);
    const approve = await browser.change("POST", "/evolve/candidates/cand-unknown-2/approve", {
      command_id: "approve-unknown-1",
      candidate_sha256: "a".repeat(64),
    });
    expect(approve.status).toBeGreaterThanOrEqual(400);
    const reject = await browser.change("POST", "/evolve/candidates/cand-unknown-2/reject", {
      command_id: "reject-unknown-1",
      reason: "no such candidate",
    });
    expect(reject.status).toBeGreaterThanOrEqual(400);
  });

  it("the economics and the arena runs are read through the kernel", async () => {
    const server = await lab.serve();
    const browser = await Browser.signIn(server);
    const economics = await browser.read<{ accounts: unknown[] }>("/evolve/economics");
    expect(Array.isArray(economics.accounts)).toBe(true);
    // A fresh kernel has no arena run: the list is empty, and a run it does not know is not found rather than invented.
    const runs = await browser.read<{ items: unknown[] }>("/arena/runs");
    expect(runs.items).toEqual([]);
    const unknown = await browser.get("/arena/runs/arn-unknown-1");
    expect([unknown.status, codeOf(unknown)]).toEqual([404, "ERR_NOT_FOUND"]);
  });
});

describe("the gaps and the search of sessions", () => {
  it("the gaps need a UTC time, and are read from the record", async () => {
    const server = await lab.serve();
    const browser = await Browser.signIn(server);
    const bare = await browser.get("/evolve/gaps");
    expect([bare.status, codeOf(bare)]).toEqual([400, "ERR_INVALID_REQUEST"]);
    // Only the form that the kernel writes is a time: the milliseconds and Z. Dates that a parser would take are not.
    for (const since of ["2026", "Jan 5", "2026-01-01T00:00:00Z", "2026-13-01T00:00:00.000Z"]) {
      const refused = await browser.get(`/evolve/gaps?since=${encodeURIComponent(since)}`);
      expect([since, refused.status, codeOf(refused)]).toEqual([since, 400, "ERR_INVALID_REQUEST"]);
    }
    const gaps = await browser.read<{ items: unknown[] }>(
      "/evolve/gaps?since=2026-01-01T00:00:00.000Z",
    );
    expect(Array.isArray(gaps.items)).toBe(true);
  });

  it("the search needs a text, and a session that sees some projects names one of them", async () => {
    const server = await lab.serve();
    const browser = await Browser.signIn(server);
    const bare = await browser.get("/sessions/search");
    expect([bare.status, codeOf(bare)]).toEqual([400, "ERR_INVALID_REQUEST"]);
    const narrow = await Browser.signIn(server, others);
    const unnamed = await narrow.get("/sessions/search?q=anything");
    expect([unnamed.status, codeOf(unnamed)]).toEqual([400, "ERR_INVALID_REQUEST"]);
  });

  it("the search of a session shows only the hits of the projects it may see", async () => {
    const server = await lab.serve();
    const mine = await Browser.signIn(server, { projects: new Set(["demo"]) });
    const found = await mine.read<{ items: { project_id: string }[] }>(
      "/sessions/search?q=anything&project_id=demo&limit=5",
    );
    for (const hit of found.items) expect(hit.project_id).toBe("demo");
    const theirs = await Browser.signIn(server, others);
    const hidden = await theirs.read<{ items: unknown[] }>(
      "/sessions/search?q=anything&project_id=demo&limit=5",
    );
    expect(hidden.items).toEqual([]);
  });
});
