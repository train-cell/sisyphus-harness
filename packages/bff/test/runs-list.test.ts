/**
 * The list of runs with the words of a filter and no search word: by branch, by how a run ended, by time, and in pages that go on
 * from a cursor (plan H13 "search by project, branch, outcome and time", Appendix C). The kernel and its ledger are real.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openAccount } from "../../cli/test/support/account.ts";
import type { RunList, RunView } from "../src/wire.ts";
import { Lab } from "./support/lab.ts";
import { Browser, codeOf } from "./support/web.ts";

let lab: Lab;
beforeAll(async () => {
  lab = await Lab.open();
});
afterAll(() => lab.close());

const project = { id: "demo", name: "demo", branch: async () => "main" };
const ALL_PROJECTS = { projects: null };
const TWO_PROJECTS = { projects: new Set(["demo", "elsewhere"]) };
// The sessions of the test begin on the branch that the test lab gives them.
const BRANCH = "δοκιμή";
/** The kernel gives a program five seconds to come back. */
const LONG = { timeout: 20_000 };

describe("the list of runs with words and without a search word", () => {
  it("pages from a cursor and filters by branch, by how a run ended and by time", async () => {
    const first = await lab.run("list-words-one");
    await lab.run("list-words-two");
    await lab.run("list-words-three");
    await first.ends();
    const server = await lab.serve({ ports: { ...lab.ports, project } });
    const browser = await Browser.signIn(server, ALL_PROJECTS);

    const everything = (await browser.read<RunList>("/runs?limit=200")).runs.map(
      (one) => one.run_id,
    );
    expect(everything.slice(0, 3)).toEqual([
      "list-words-three",
      "list-words-two",
      "list-words-one",
    ]);

    const page = await browser.read<RunList>("/runs?project_id=demo&limit=2");
    expect(page.runs.map((one) => one.run_id)).toEqual(everything.slice(0, 2));
    expect(page.has_more).toBe(true);
    expect(page.next_cursor).not.toBeNull();
    const rest = await browser.read<RunList>(
      `/runs?project_id=demo&limit=2&cursor=${page.next_cursor ?? ""}`,
    );
    expect(rest.runs.map((one) => one.run_id)).toEqual(everything.slice(2, 2 + rest.runs.length));
    expect(rest.has_more).toBe(false);
    expect(rest.next_cursor).toBeNull();

    const cancelled = await browser.read<RunList>("/runs?outcome=cancelled");
    expect(cancelled.runs.map((one) => one.run_id)).toEqual(["list-words-one"]);
    const succeeded = await browser.read<RunList>("/runs?outcome=succeeded");
    expect(succeeded.runs).toEqual([]);

    const onBranch = await browser.read<RunList>(
      `/runs?branch=${encodeURIComponent(BRANCH)}&limit=200`,
    );
    expect(onBranch.runs.map((one) => one.run_id)).toEqual(everything);
    const onOther = await browser.read<RunList>("/runs?branch=main&limit=200");
    expect(onOther.runs).toEqual([]);

    const since = await browser.read<RunList>("/runs?since=2000-01-01T00:00:00.000Z&limit=200");
    expect(since.runs).toHaveLength(everything.length);
    const later = await browser.read<RunList>("/runs?since=2100-01-01T00:00:00.000Z");
    expect(later.runs).toEqual([]);
    const before = await browser.read<RunList>("/runs?until=2000-01-01T00:00:00.000Z");
    expect(before.runs).toEqual([]);
  });

  it("refuses a time that is no UTC time, and a cursor that a session with several projects cannot follow", async () => {
    const server = await lab.serve({ ports: { ...lab.ports, project } });
    const browser = await Browser.signIn(server, ALL_PROJECTS);
    const badTime = await browser.get("/runs?since=yesterday");
    expect([badTime.status, codeOf(badTime)]).toEqual([400, "ERR_INVALID_REQUEST"]);

    const several = await Browser.signIn(server, TWO_PROJECTS);
    const refused = await several.get("/runs?cursor=1");
    expect([refused.status, codeOf(refused)]).toEqual([400, "ERR_INVALID_REQUEST"]);
    const named = await several.get("/runs?project_id=demo&cursor=not-a-cursor");
    expect(named.status).toBe(400);
  });

  it("tells the account of a trial of the harness as one, and not as a run whose program is gone", async () => {
    const at_work = await lab.run("list-at-work");
    const gone = await lab.run("list-gone");
    gone.leaves();
    await openAccount(lab.at.system, "evolve-one-0", "Try one change.");
    const server = await lab.serve({ ports: { ...lab.ports, project } });
    const browser = await Browser.signIn(server, ALL_PROJECTS);
    const told = (runs: RunList["runs"]) =>
      runs.map(({ run_id, is_lost, is_account }) => [run_id, is_lost, is_account]);
    await expect
      .poll(async () => told((await browser.read<RunList>("/runs?limit=3")).runs), LONG)
      .toEqual([
        ["evolve-one-0", false, true],
        ["list-gone", true, false],
        ["list-at-work", false, false],
      ]);
    // The page of one run says the same as the list.
    const one = async (id: string) => (await browser.read<RunView>(`/runs/${id}`)).is_lost;
    expect(await one("evolve-one-0")).toBe(false);
    expect(await one("list-gone")).toBe(true);
    await at_work.ends();
  });

  it("leaves out a question of the harness to the index of the code also while it is open", async () => {
    const its = { project_id: "ask-index-one", session_id: "ask-index-one" };
    await openAccount(lab.at.system, "ask-index-one-0", "Say who uses the files.", its);
    const server = await lab.serve({ ports: { ...lab.ports, project } });
    const browser = await Browser.signIn(server, ALL_PROJECTS);
    const { runs } = await browser.read<RunList>("/runs?limit=200");
    expect(runs.map(({ run_id }) => run_id)).toContain("evolve-one-0");
    expect(runs.map(({ run_id }) => run_id)).not.toContain("ask-index-one-0");
  });
});
