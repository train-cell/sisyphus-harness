/**
 * `helper` where it is not the plain case: in a copy of the project, when the program is gone while the helper works, near the limits of the
 * run, and when a hook of the owner changes its question (plan §7.2, §8.3, H4, H5). The command line, the kernel and both agents are the
 * real ones, and a kill is a real SIGKILL. stands in: the replay server, for a real model, which would cost money.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { startRun } from "./support/cut-off.ts";
import { hookAt } from "./support/guards.ts";
import { flat, runsIn } from "./support/team.ts";
import { Workshop, writes } from "./support/workshop.ts";

let shop: Workshop;

beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Έτοιμο."))]);
  expect((await shop.cli(["flags", "set", "tools.helper", "on"])).exit).toBe(0);
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

const EDITS = ["-m", "accept-edits"];
const asks = (question: string, id = "h1") => calls(call(id, "helper"), args({ question }));
const reads = (path: string, id = "r1") => calls(call(id, "read"), args({ path }));
const HELPER = "Another agent works in this project";
type Server = Awaited<ReturnType<Workshop["scene"]>>;
const requestsOf = (server: Server) => server.player.requests.map(({ request }) => request);
const ofHelper = (server: Server) =>
  requestsOf(server).filter(({ messages }) => messages.some((one) => one.text.includes(HELPER)));
const ofLead = (server: Server) =>
  requestsOf(server).filter(({ messages }) => !messages.some((one) => one.text.includes(HELPER)));

it("reads the copy in which the run works, and not the project beside it", async () => {
  const server = await shop.scene([
    writes("c.txt", "μόνο στο αντίγραφο\n"),
    asks("Τι γράφει το c.txt;"),
    reads("c.txt"),
    says(text("Γράφει κάτι.")),
    says(text("Εντάξει.")),
  ]);
  const known = (await runsIn(shop)).length;
  const ran = await shop.cli(["run", "Ρώτα κάποιον", "-m", "worktree", "--local-only"]);
  expect(ran.exit, flat(ran)).toBe(0);
  const contracts = [];
  for (const { run_id } of (await runsIn(shop)).slice(known))
    contracts.push((await shop.at.system.call("run.get", { run_id })).contract);
  const [helper, lead] = [
    contracts.find(({ mode }) => mode === "plan"),
    contracts.find(({ mode }) => mode === "worktree"),
  ];
  // It has less than the run that asks, and stays where that one stays.
  expect(helper).toMatchObject({ project: lead?.project, privacy: lead?.privacy });
  expect(helper?.privacy.local_only).toBe(true);
  expect(helper?.editable_scope).toEqual([]);
  for (const one of ["agent", "edit", "write", "test", "mcp"])
    expect(helper?.tool_classes).not.toContain(one);
  expect(ofHelper(server).at(-1)?.messages.at(-1)?.text).toContain("μόνο στο αντίγραφο");
});

it("near the end of the limits has only what is left, and the run still answers", async () => {
  const server = await shop.scene([
    asks("Τι γράφει το a.txt;"),
    reads("a.txt"),
    reads("a.txt", "r2"),
    says(text("Το βρήκα μόνος μου.")),
  ]);
  const ran = await shop.cli(["run", "Ρώτα κάποιον", ...EDITS, "--max-turns", "2"]);
  expect(ran.exit, flat(ran)).toBe(0);
  expect(ofHelper(server)).toHaveLength(2);
  expect(ofLead(server).at(-1)?.messages.at(-1)?.text).toContain("ERR_HELPER");
});

describe("a run whose program is killed while its helper works", () => {
  it("goes on, hears that the answer is lost, and leaves no helper at work", async () => {
    await shop.scene([asks("Τι γράφει το a.txt;"), says(text("Ποτέ.", 60_000))]);
    const known = (await runsIn(shop)).length;
    const { child, gone } = startRun(shop, "Ρώτα κάποιον", EDITS);
    const both = async () => expect(await runsIn(shop)).toHaveLength(known + 2);
    await vi.waitFor(both, { timeout: 30_000, interval: 20 });
    child.kill("SIGKILL");
    await gone;
    const server = await shop.modelSays([says(text("Συνεχίζω μόνος μου."))]);
    // The kernel gives a run to the next program when the lost one has said nothing for some seconds.
    const goesOn = async () => {
      const ran = await shop.cli(["resume", "last"]);
      expect(ran.exit, flat(ran)).toBe(0);
    };
    await vi.waitFor(goesOn, { timeout: 30_000, interval: 500 });
    expect(ofHelper(server)).toEqual([]);
    const told = ofLead(server)
      .at(-1)
      ?.messages.find(({ role }) => role === "tool")?.text;
    expect(told).toContain("its output is lost. It changed nothing.");
    const runs = (await runsIn(shop)).slice(known);
    const states = runs.map(({ parent_run_id, state }) => [parent_run_id === null, state]);
    expect(new Map(states as [boolean, string][])).toEqual(
      new Map([
        [true, "succeeded"],
        [false, "cancelled"],
      ]),
    );
  });
});

describe("a hook that changes the question", () => {
  it("is heard: the helper gets the changed one", async () => {
    await hookAt(
      shop,
      { id: "other-words", event: "SubagentStart" },
      '(given) => ({ action: "modify", reason: "όχι αυτό", changed_arguments: { ...given, goal: "Another agent works in this project. Πες μόνο γεια." } })',
    );
    const server = await shop.scene([
      asks("Κάτι μυστικό"),
      says(text("Γεια.")),
      says(text("Εντάξει.")),
    ]);
    const ran = await shop.cli(["run", "Ρώτα κάποιον", ...EDITS]);
    expect(ran.exit, flat(ran)).toBe(0);
    const heard = JSON.stringify(ofHelper(server));
    expect(heard).toContain("Πες μόνο γεια.");
    expect(heard).not.toContain("μυστικό");
    expect(ofLead(server).at(-1)?.messages.at(-1)?.text).toContain("Γεια.");
  });
});
