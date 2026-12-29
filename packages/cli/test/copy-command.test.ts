/**
 * `config/worktrees.json`: a command of the person that gets each new copy of a project ready before a run works in it. The kernel, its sandbox
 * and git are the real ones. stands in: the replay server, for a real model.
 */
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { OwnerRules } from "../../tools/test/support/rules.ts";
import { flat } from "./support/team.ts";
import { Workshop, writes } from "./support/workshop.ts";
import { Opened, until } from "./tui/support/desk.ts";

let shop: Workshop;
const file = () => join(shop.at.home, "config", "worktrees.json");
const setFor = (root: string, command: unknown) =>
  writeFileSync(file(), JSON.stringify({ [root]: command }), { mode: 0o600 });
const copies = () =>
  shop
    .git("worktree", "list", "--porcelain")
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length))
    .slice(1);
const runs = async () => (await shop.at.system.call("run.list", { limit: 500 })).runs;
const DONE = [says(text("Έτοιμο.")), says(text("Έτοιμο."))];
/** Writes what it finds into a file of the copy. */
const READY = `perl -e 'open(F, ">ready.txt"); print F "linked"; close F'`;

beforeAll(async () => {
  shop = await Workshop.open();
  new OwnerRules(shop.at.home).command("allow", ["perl"]);
});
beforeEach(async () => {
  await shop.scene(DONE);
  rmSync(file(), { force: true });
});
afterEach(closeReplays);
afterAll(() => shop.close());

const inCopy = (...more: string[]) => shop.cli(["run", "Γεια", "-m", "worktree", ...more]);

describe("the command for a new copy", () => {
  it("runs in the copy, in the sandbox, before the run begins, and not in the project", async () => {
    setFor(shop.root, READY);
    const ran = await inCopy();
    expect(ran.exit, flat(ran)).toBeLessThan(2);
    const [copy = ""] = copies();
    expect(readFileSync(join(copy, "ready.txt"), "utf8")).toBe("linked");
    expect(existsSync(shop.inProject("ready.txt"))).toBe(false);
    expect(flat(ran)).toContain("ready.txt");
    const all = await runs();
    const [mine, prepared] = ["Γεια", `! ${READY}`].map((goal) =>
      all.find((run) => run.goal === goal && run.project_id === all[0]?.project_id),
    );
    expect(prepared?.state).toBe("succeeded");
    expect(String(prepared?.created_at) <= String(mine?.created_at)).toBe(true);
  });

  it("is no conversation that the person goes on with", async () => {
    const first = await shop.cli(["run", "Γεια", "-m", "plan", "--json"]);
    setFor(shop.root, "false");
    expect((await inCopy()).exit).toBe(6);
    const more = await shop.cli(["run", "--continue", "Και τώρα;", "-m", "plan", "--json"]);
    expect(more.exit, flat(more)).toBeLessThan(2);
    const [before, after] = await Promise.all(
      [first, more].map(async (ran) => {
        const { run_id } = ran.json() as { run_id: string };
        return (await shop.at.system.call("run.get", { run_id })).session_id;
      }),
    );
    expect(after).toBe(before);
  });

  it("belongs to one project, and a run without a copy has no use for it", async () => {
    setFor(join(shop.root, "elsewhere"), "false");
    expect((await inCopy()).exit).toBeLessThan(2);
    setFor(shop.root, "false");
    expect((await shop.cli(["run", "Γεια", "-m", "plan"])).exit).toBeLessThan(2);
  });

  it("ends everything when it fails: its words are shown, the run does not begin and the copy goes", async () => {
    setFor(shop.root, `perl -e 'open(F, ">half.txt"); print "no such store\\n"; exit 3'`);
    const before = (await runs()).length;
    const ran = await inCopy();
    expect(ran.exit).toBe(6);
    expect(flat(ran)).toMatch(/no such store/);
    expect(flat(ran)).toMatch(/config\/worktrees\.json.*the run did not begin/s);
    expect(copies()).toEqual([]);
    expect(shop.git("branch", "--list").trim().split("\n")).toHaveLength(1);
    // Only the command itself is in the record.
    expect((await runs()).length).toBe(before + 1);
  });

  it("is asked about like every command, and where nobody sits nothing is allowed by itself", async () => {
    setFor(shop.root, "rm -rf build");
    const ran = await inCopy();
    expect(ran.exit, flat(ran)).toBe(3);
    expect(flat(ran)).toContain("rm -rf build");
    expect(copies()).toEqual([]);
    const answered = (word: string) =>
      shop.cli(["run", "Γεια", "-m", "worktree"], {
        isTerminal: true,
        columns: 200,
        replies: [["Allow this once?", word]],
      });
    const refused = await answered("n");
    expect(refused.exit, flat(refused)).toBe(4);
    expect(copies()).toEqual([]);
    const asked = await answered("y");
    expect(asked.exit, flat(asked)).toBeLessThan(2);
    // The task began in its copy. It has changed nothing there, so the copy is gone again.
    expect(flat(asked)).toContain("nothing was changed, so its copy is gone again");
    expect(copies()).toEqual([]);
  });

  it("leaves no run and no copy behind when Ctrl-C comes while it asks", async () => {
    setFor(shop.root, "rm -rf build");
    const keys = new AbortController();
    const ran = await shop.cli(["run", "Γεια", "-m", "worktree"], {
      isTerminal: true,
      columns: 200,
      interrupted: keys.signal,
      replies: [
        [
          "Allow this once?",
          () => {
            keys.abort();
            return "";
          },
        ],
      ],
    });
    expect(ran.exit, flat(ran)).toBe(130);
    expect(copies()).toEqual([]);
    expect((await shop.at.system.call("run.list", { open: true })).runs).toEqual([]);
  });

  it("counts only from a file that is right and that nobody else can change", async () => {
    const wrong = async (say: RegExp) => {
      const ran = await inCopy();
      expect(ran.exit).toBe(2);
      expect(flat(ran)).toMatch(say);
      expect(copies()).toEqual([]);
    };
    setFor(shop.root, 7);
    await wrong(/worktrees\.json.*command/s);
    setFor("shop", READY);
    await wrong(/worktrees\.json.*whole path/s);
    setFor(shop.root, READY);
    chmodSync(file(), 0o666);
    await wrong(/others can change/);
  });
});

it("runs for the copy of a fork, after the files of its turn are there", async () => {
  setFor(shop.root, READY);
  await shop.scene([writes("n.txt", "one\n"), says(text("Έτοιμο."))]);
  setFor(shop.root, READY);
  expect((await shop.cli(["run", "Γεια", "-m", "accept-edits"])).exit).toBeLessThan(2);
  const [run] = await runs();
  const forked = await shop.cli(["fork", run?.run_id ?? "", "--files", "--json"]);
  expect(forked.exit, flat(forked)).toBe(0);
  const { copy } = forked.json() as { copy: { folder: string } };
  expect(readFileSync(join(copy.folder, "ready.txt"), "utf8")).toBe("linked");
  setFor(shop.root, "false");
  expect((await shop.cli(["fork", run?.run_id ?? "", "--files"])).exit).toBe(6);
  expect(copies()).toHaveLength(1);
});

it("asks on the screen before the first task has begun, and a no leaves no copy and no run", async () => {
  setFor(shop.root, "rm -rf build");
  const before = (await runs()).length;
  const at = new Opened(shop);
  try {
    await at.desk.open(undefined);
    await at.desk.submit("/mode worktree");
    const going = at.desk.submit("Πρώτο");
    expect(await at.asks()).toContain("rm -rf build");
    expect(copies()).toHaveLength(1);
    at.answers(false);
    await going;
    await until(() => at.desk.task === null);
    expect(at.lines.join("\n")).toMatch(/the run did not begin/);
    expect(copies()).toEqual([]);
    expect((await runs()).length).toBe(before + 1);
  } finally {
    await at.desk.close(5_000);
  }
});

it("runs for the copy of a task that has waited in the interface", async () => {
  setFor(shop.root, READY);
  const at = new Opened(shop);
  try {
    await at.desk.open(undefined);
    await at.desk.submit("Πρώτο");
    await until(() => at.desk.task === null && at.of("receipt").length === 1);
    await at.desk.submit("/mode worktree");
    // It waits behind the first one, so the conversation begins it by itself and not `run`.
    await at.desk.queue("Δεύτερο");
    await until(() => at.desk.task === null && at.of("receipt").length === 2);
    const [copy = ""] = copies();
    expect(readFileSync(join(copy, "ready.txt"), "utf8")).toBe("linked");
  } finally {
    await at.desk.close(5_000);
  }
});
