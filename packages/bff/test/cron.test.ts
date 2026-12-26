/**
 * Cron (plan Appendix C): the jobs on a schedule are listed by the kernel, and a change of a job the kernel does not have does nothing.
 * The kernel is real. The rows are for the whole person, so a session for some projects is refused them (scope.test.ts walks the table).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Lab } from "./support/lab.ts";
import { ALL, Browser, codeOf } from "./support/web.ts";

let lab: Lab;
beforeAll(async () => {
  lab = await Lab.open();
});
afterAll(() => lab.close());

describe("the cron jobs", () => {
  it("are listed by the kernel, and a change of a job that the kernel does not have does nothing", async () => {
    const server = await lab.serve();
    const browser = await Browser.signIn(server, ALL);
    const listed = await browser.read<{ items: unknown[]; unreadable: unknown[] }>("/cron");
    expect(listed.items).toEqual([]);
    expect(listed.unreadable).toEqual([]);
    for (const [path, body] of [
      ["/cron/job-none-1/pause", { command_id: "cron-pause-01" }],
      ["/cron/job-none-1/resume", { command_id: "cron-resume-01" }],
      ["/cron/job-none-1/trigger", { command_id: "cron-trigger-01" }],
    ] as const) {
      const answer = await browser.post(path, body);
      expect([path, answer.status, codeOf(answer)]).toEqual([path, 404, "ERR_NOT_FOUND"]);
    }
  });

  it("refuses a new job that is not a job of the kernel, and says nothing of a job it did not make", async () => {
    const server = await lab.serve();
    const browser = await Browser.signIn(server, ALL);
    const bare = await browser.post("/cron", { command_id: "cron-new-01", name: "probe" });
    expect(bare.status).toBeGreaterThanOrEqual(400);
    expect(bare.status).toBeLessThan(500);
    expect(codeOf(bare)).not.toBe("ERR_UNAVAILABLE");
    const listed = await browser.read<{ items: unknown[] }>("/cron");
    expect(listed.items).toEqual([]);
  });

  it("answers a pause with a field that is not known here as a bad request", async () => {
    const server = await lab.serve();
    const browser = await Browser.signIn(server, ALL);
    const extra = await browser.post("/cron/job-none-1/pause", {
      command_id: "cron-pause-02",
      revision: 1,
    });
    expect([extra.status, codeOf(extra)]).toEqual([400, "ERR_INVALID_REQUEST"]);
  });
});
