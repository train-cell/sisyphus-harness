/**
 * The pages of the Studio that the kernel answers (plan Appendix C, M7.1): the traces by pages, the galaxy of one project's notes,
 * away mode, the organs turned off and on, and a rollback. The kernel is real: a page asks it, passes on what it says, and refuses
 * what it cannot do.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Lab } from "./support/lab.ts";
import { ALL, Browser, codeOf, dataOf } from "./support/web.ts";

interface AwayMode {
  readonly is_on: boolean;
  readonly reason: string | null;
  readonly may_run: readonly string[];
  readonly max_tokens: number | null;
}

let lab: Lab;
beforeAll(async () => {
  lab = await Lab.open();
});
afterAll(() => lab.close());

const others = { projects: new Set(["elsewhere"]) };

describe("the traces and the galaxy", () => {
  it("lists the traces by pages, and a project that is not the session's is not listed", async () => {
    const server = await lab.serve();
    const browser = await Browser.signIn(server, ALL);
    const page = await browser.read<{ items: unknown[]; next_cursor: string | null }>(
      "/traces?limit=5",
    );
    expect(page.items).toEqual([]);
    expect(page.next_cursor).toBeNull();
    const wide = await browser.get("/traces?limit=500");
    expect([wide.status, codeOf(wide)]).toEqual([400, "ERR_INVALID_REQUEST"]);
    const stranger = await Browser.signIn(server, others);
    const hidden = await stranger.get("/traces?project_id=demo");
    expect([hidden.status, codeOf(hidden)]).toEqual([404, "ERR_NOT_FOUND"]);
  });

  it("gives the galaxy of one project, which needs its project", async () => {
    const server = await lab.serve();
    const browser = await Browser.signIn(server, ALL);
    const bare = await browser.get("/memory/galaxy");
    expect([bare.status, codeOf(bare)]).toEqual([400, "ERR_INVALID_REQUEST"]);
    const graph = await browser.read<{
      nodes: unknown[];
      edges: unknown[];
      left_out: number;
      edges_left_out: number;
    }>("/memory/galaxy?project_id=demo");
    expect(graph).toMatchObject({ nodes: [], edges: [], left_out: 0, edges_left_out: 0 });
    const stranger = await Browser.signIn(server, others);
    const hidden = await stranger.get("/memory/galaxy?project_id=demo");
    expect([hidden.status, codeOf(hidden)]).toEqual([404, "ERR_NOT_FOUND"]);
    const large = await browser.get("/memory/galaxy?project_id=demo&limit=5000");
    expect([large.status, codeOf(large)]).toEqual([400, "ERR_INVALID_REQUEST"]);
  });
});

describe("away mode, the organs and a rollback", () => {
  it("is turned on with its end and its reason, and off without them", async () => {
    const server = await lab.serve();
    const browser = await Browser.signIn(server, ALL);
    const until = new Date(Date.now() + 3_600_000).toISOString();
    const noEnd = await browser.post("/away", {
      command_id: "away-noend-1",
      enabled: true,
      reason: "στο γραφείο",
    });
    expect([noEnd.status, codeOf(noEnd)]).toEqual([400, "ERR_INVALID_REQUEST"]);
    const offWithReason = await browser.post("/away", {
      command_id: "away-offr-1",
      enabled: false,
      reason: "back",
    });
    expect([offWithReason.status, codeOf(offWithReason)]).toEqual([400, "ERR_INVALID_REQUEST"]);
    const longReason = await browser.post("/away", {
      command_id: "away-long-1",
      enabled: true,
      until_utc: until,
      reason: "x".repeat(201),
    });
    expect([longReason.status, codeOf(longReason)]).toEqual([400, "ERR_INVALID_REQUEST"]);
    const on = dataOf<AwayMode>(
      await browser.post("/away", {
        command_id: "away-on-1",
        enabled: true,
        until_utc: until,
        reason: "στο γραφείο",
        may_run: ["cron"],
        max_tokens: 50,
      }),
    );
    expect(on).toMatchObject({
      is_on: true,
      reason: "στο γραφείο",
      may_run: ["cron"],
      max_tokens: 50,
    });
    const read = await browser.read<AwayMode>("/away");
    expect(read).toMatchObject({ is_on: true, reason: "στο γραφείο", max_tokens: 50 });
    const off = dataOf<AwayMode>(
      await browser.post("/away", { command_id: "away-off-1", enabled: false }),
    );
    expect(off.is_on).toBe(false);
  });

  it("turns an organ that the kernel does not know off and on with a refusal, and lists the organs that are off", async () => {
    const server = await lab.serve();
    const browser = await Browser.signIn(server, ALL);
    const listed = await browser.read<{ items: unknown[]; disabled: unknown[] }>("/organs");
    expect(listed.disabled).toEqual([]);
    const off = await browser.post("/organs/artifact-none/disable", { command_id: "organ-off-1" });
    expect([off.status, codeOf(off)]).toEqual([404, "ERR_NOT_FOUND"]);
    const on = await browser.post("/organs/artifact-none/enable", { command_id: "organ-on-1" });
    expect([on.status, codeOf(on)]).toEqual([404, "ERR_NOT_FOUND"]);
  });

  it("refuses a rollback over changed files, asks for the digest the person saw, and says when nothing is promoted", async () => {
    const server = await lab.serve();
    const browser = await Browser.signIn(server, ALL);
    const digest = "a".repeat(64);
    const over = await browser.post("/evolve/rollback/artifact-none", {
      command_id: "rollback-drift-1",
      reason: "back",
      candidate_sha256: digest,
      force_overwrite_drift: true,
    });
    // A forced rollback names the digest of the edits that the person saw; without it the page refuses the request as a request.
    expect([over.status, codeOf(over)]).toEqual([400, "ERR_INVALID_REQUEST"]);
    expect(JSON.parse(over.text).error.message).toContain("edited_sha256");
    const flag = await browser.post("/evolve/rollback/artifact-none", {
      command_id: "rollback-flag-1",
      reason: "back",
      candidate_sha256: digest,
      force_overwrite_drift: "yes",
    });
    expect([flag.status, codeOf(flag)]).toEqual([400, "ERR_INVALID_REQUEST"]);
    const unseen = await browser.post("/evolve/rollback/artifact-none", {
      command_id: "rollback-unseen-1",
      reason: "back",
    });
    expect([unseen.status, codeOf(unseen)]).toEqual([400, "ERR_INVALID_REQUEST"]);
    const malformed = await browser.post("/evolve/rollback/artifact-none", {
      command_id: "rollback-bad-1",
      reason: "back",
      candidate_sha256: "not-a-digest",
    });
    expect([malformed.status, codeOf(malformed)]).toEqual([400, "ERR_INVALID_REQUEST"]);
    // Nothing is promoted in this kernel: the same command asked twice gives the same refusal, and nothing is taken back.
    const body = { command_id: "rollback-none-1", reason: "back", candidate_sha256: digest };
    const none = await browser.post("/evolve/rollback/artifact-none", body);
    expect([none.status, codeOf(none)]).toEqual([409, "ERR_INVALID_TRANSITION"]);
    const again = await browser.post("/evolve/rollback/artifact-none", body);
    expect([again.status, codeOf(again)]).toEqual([409, "ERR_INVALID_TRANSITION"]);
  });
});
