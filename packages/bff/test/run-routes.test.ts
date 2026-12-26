/**
 * The routing decisions of one run, for the turn page of the History (plan H13 "Turn inspector"): the kernel's `route.list` for the run,
 * read with the rights of the system. A run that is not there is not found. The kernel and its ledger are real.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Lab } from "./support/lab.ts";
import { Browser, codeOf } from "./support/web.ts";

let lab: Lab;
beforeAll(async () => {
  lab = await Lab.open();
});
afterAll(() => lab.close());

const project = { id: "demo", name: "demo", branch: async () => "main" };
const ALL_PROJECTS = { projects: null };

describe("the routing decisions of a run", () => {
  it("answers the page of the decisions of a run, and does not find a run that is not there", async () => {
    const run = await lab.run("routes-one");
    await run.ends();
    const server = await lab.serve({ ports: { ...lab.ports, project } });
    const browser = await Browser.signIn(server, ALL_PROJECTS);

    const page = await browser.read<{ items: readonly unknown[]; next_cursor: string | null }>(
      "/runs/routes-one/routes",
    );
    expect(Array.isArray(page.items)).toBe(true);
    expect(page.next_cursor).toBeNull();

    const missing = await browser.get("/runs/routes-missing/routes");
    expect([missing.status, codeOf(missing)]).toEqual([404, "ERR_NOT_FOUND"]);
  });
});
