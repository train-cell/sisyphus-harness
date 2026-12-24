/** What stands between a task and its agents: the hooks of the owner and the answers of the person (plan §6.2, H5), with a real kernel. */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { flat, partOf, runsIn, switchOn } from "./support/team.ts";
import { bash, Workshop, writes } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Ναι."))]);
  await switchOn(shop, "parallel");
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

const EDITS = ["--mode", "accept-edits"];
const TWO = ["--part", "one: write one/x.txt", "--part", "two: write two/x.txt"];
const done = (words: string) => says(text(words));
/** What is on the branch that a task has named. */
const files = (ran: Parameters<typeof flat>[0]) => {
  const branch = /on the branch ([\w/-]+)/.exec(flat(ran))?.[1] ?? "";
  return shop
    .git("ls-tree", "-r", "--name-only", branch)
    .split("\n")
    .filter((name) => name !== "");
};
const bothParts = () => [
  partOf("part-1", writes("one/x.txt", "1\n")),
  partOf("part-2", writes("two/x.txt", "2\n")),
  partOf("part-1", done("Ένα.")),
  partOf("part-2", done("Δύο.")),
];

describe("questions of agents", () => {
  it("come to the person one after the other, and each says whose it is", async () => {
    await shop.scene(bothParts());
    const ran = await shop.cli(["run", "Δύο φάκελοι", "--mode", "ask", ...TWO], {
      isTerminal: true,
      replies: [
        ["Allow this once?", "y"],
        ["Allow this once?", "y"],
      ],
    });
    expect(ran.exit, flat(ran)).toBe(0);
    expect(ran.screen).toMatch(/write one\/x\.txt\n[\s\S]*Allow this once\?/);
    expect(ran.screen).toMatch(/write two\/x\.txt\n[\s\S]*Allow this once\?/);
    expect(files(ran)).toEqual(["AGENTS.md", "a.txt", "one/x.txt", "two/x.txt"]);
  });

  it("are heard by whoever follows the task, and can be answered from another terminal", async () => {
    await shop.scene([
      partOf("part-1", bash("mkdir one && touch one/x.txt")),
      partOf("part-2", writes("two/x.txt", "2\n")),
      partOf("part-2", done("Δύο.")),
      partOf("part-1", done("Ένα.")),
    ]);
    const going = shop.cli(["run", "Δύο φάκελοι", ...EDITS, ...TWO, "--wait-minutes", "2"]);
    const code = await shop.questionCode();
    const lead = (await runsIn(shop)).findLast(({ parent_run_id }) => parent_run_id === null);
    // The question is open a moment before the task has written it down.
    const asked = async () => {
      const wanted = { run_id: lead?.run_id ?? "", after_seq: 0 };
      const { events } = await shop.at.system.call("run.events", wanted);
      return events.find(({ event_type }) => event_type === "approval_needed")?.payload;
    };
    await expect
      .poll(asked, { timeout: 30_000 })
      .toMatchObject({ asked_by: "part-1: write one/x.txt" });
    const yes = await shop.cli(["approve", code], {
      isTerminal: true,
      replies: [["Allow this once?", "y"]],
    });
    expect(yes.exit, flat(yes)).toBe(0);
    const ran = await going;
    expect(ran.exit, flat(ran)).toBe(0);
    expect(files(ran)).toContain("one/x.txt");
  });
});

describe("a hook at SubagentStart", () => {
  /** Reads what it answers from its own folder, so that a test can change it only before the yes of the person. */
  const guard = async (id: string, answer: string) => {
    const folder = join(shop.at.home, "hooks", id);
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, "guard.mjs"),
      `import { readFileSync } from "node:fs";
const { arguments: given } = JSON.parse(readFileSync(0, "utf8"));
const answer = (${answer})(given);
process.stdout.write(JSON.stringify(answer));
`,
    );
    const manifest = {
      ...{ hook_id: id, event: "SubagentStart", priority: 10, security: true, timeout_ms: 5000 },
      command: ["node", "guard.mjs"],
    };
    writeFileSync(join(folder, "hook.json"), JSON.stringify(manifest));
    const yes = await shop.cli(["hooks", "approve", id, "--yes"]);
    expect(yes.exit, flat(yes)).toBe(0);
  };
  const withdraw = async (id: string) => {
    expect((await shop.cli(["hooks", "withdraw", id])).exit).toBe(0);
  };

  it("refuses an agent, and no model hears of its work", async () => {
    await guard(
      "no-one",
      `({ scope }) => scope.includes("one") ? { action: "deny", reason: "όχι το one" } : { action: "allow", reason: "ναι" }`,
    );
    const server = await shop.scene([
      partOf("part-2", writes("two/x.txt", "2\n")),
      partOf("part-2", done("Δύο.")),
      // One agent does what is left, with the places of the whole task.
      partOf("rest", done("Δεν γίνεται αλλιώς.")),
    ]);
    const ran = await shop.cli(["run", "Δύο φάκελοι", ...EDITS, ...TWO]);
    expect(flat(ran)).toContain("an agent was refused");
    expect(flat(ran)).toContain("όχι το one");
    expect(server.player.requests).toHaveLength(3);
    expect(files(ran)).toEqual(["AGENTS.md", "a.txt", "two/x.txt"]);
    await withdraw("no-one");
  });

  it("can make its work smaller and add a check, and the kernel holds it to that", async () => {
    await guard(
      "smaller",
      `(given) => given.scope.includes("one") ? { action: "modify", reason: "μόνο ένα αρχείο", changed_arguments: { ...given, scope: ["one/x.txt"], done: [...given.done, "test -f one/x.txt"] } } : { action: "allow", reason: "ναι" }`,
    );
    await shop.scene(bothParts());
    const ran = await shop.cli(["run", "Δύο φάκελοι", ...EDITS, ...TWO]);
    expect(ran.exit, flat(ran)).toBe(0);
    const agents = (await runsIn(shop)).slice(-2);
    const contracts = [];
    for (const { run_id } of agents)
      contracts.push((await shop.at.system.call("run.get", { run_id })).contract);
    expect(contracts.map(({ editable_scope }) => editable_scope).sort()).toEqual([
      ["one/x.txt"],
      ["two"],
    ]);
    const narrow = contracts.find(({ editable_scope }) => editable_scope[0] === "one/x.txt");
    expect(narrow?.acceptance_checks.map(({ target }) => target)).toContain("test -f one/x.txt");
    await withdraw("smaller");
  });

  it("can never make it larger: such an answer is a refusal", async () => {
    await guard(
      "larger",
      `(given) => ({ action: "modify", reason: "περισσότερα", changed_arguments: { ...given, scope: ["."] } })`,
    );
    // Whoever does what is left has the places of the whole task, so there the same answer makes nothing larger.
    const server = await shop.scene([partOf("rest", done("Εγώ έχω όλα τα μέρη."))]);
    const ran = await shop.cli(["run", "Δύο φάκελοι", ...EDITS, ...TWO]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(flat(ran)).toContain("the agent was not to change .");
    expect(flat(ran)).toContain("one agent does the rest: these parts were not done");
    expect(server.player.requests).toHaveLength(1);
    await withdraw("larger");
  });
});
