/**
 * This program as an MCP server for another agent (plan M8.2, H4). The other agent is the client library of our own side, in the process of the
 * test: it starts the real command, which starts real runs at the real kernel. The model is played.
 */
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { callerOf, valuesOf } from "../../mcp/test/support/caller.ts";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { flagIn } from "./acp/support/place.ts";
import { flat } from "./support/team.ts";
import { needsYes, Workshop, writes } from "./support/workshop.ts";

const PROGRAM = join(import.meta.dirname, "../src/bin.ts");
type Caller = Awaited<ReturnType<typeof callerOf>>;
let shop: Workshop;
const open: Caller[] = [];

beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Ναι."))]);
});
afterEach(async () => {
  for (const { client } of open.splice(0)) await client.close();
  await closeReplays();
});
afterAll(() => shop.close());

const goes = { PATH: process.env.PATH ?? "", TMPDIR: process.env.TMPDIR ?? "" };

/** Another agent that has started the command with these options. */
async function caller(...words: string[]): Promise<Caller> {
  const one = await callerOf({
    ...{ command: process.execPath, args: [PROGRAM, "mcp", "serve", ...words] },
    ...{ env: { ...goes, ...shop.env }, cwd: shop.root },
  });
  open.push(one);
  return one;
}

/** What a tool gives. A refusal is an error with its words. */
async function use({ client }: Caller, tool: string, args: Record<string, unknown>) {
  const end = await client.callTool(tool, args, { timeoutMs: 120_000 });
  const values = valuesOf(end);
  if (end.isError === true) throw new Error(String(values.problem));
  return values;
}
const begin = async (one: Caller, goal: string, more: object = {}) =>
  String((await use(one, "run_task", { goal, ...more })).task_id);

async function endOf(one: Caller, task_id: string): Promise<string> {
  for (const until = Date.now() + 120_000; ; ) {
    const { state } = await use(one, "task_state", { task_id, wait_seconds: 20 });
    if (state !== "working") return String(state);
    if (Date.now() > until) throw new Error("the task does not end");
  }
}
const runs = async () => (await shop.at.system.call("run.list", { limit: 500 })).runs;
const runOf = (run_id: string) => shop.at.system.call("run.get", { run_id });

describe("another agent", () => {
  it("is not served until the person has switched it on, and hears how", async () => {
    await expect(caller()).rejects.toThrow("flags set mcp.serve on");
    await flagIn(shop, "mcp.serve", "on");
    const { client } = await caller();
    expect((await client.listTools()).map(({ name }) => name)).toEqual([
      "run_task",
      "task_state",
      "task_answer",
    ]);
    expect(client.serverCapabilities).toEqual({ tools: {} });
  });

  it("gives a task, waits for it and reads the answer with its receipt", async () => {
    await shop.scene([says(text("Είναι ένα αρχείο."))]);
    const one = await caller("--max-tokens", "300000", "--max-turns", "7");
    const begun = await use(one, "run_task", { goal: "Τι έχει εδώ;" });
    expect(begun).toMatchObject({ state: "working", mode: "plan", folder: "." });
    const task_id = String(begun.task_id);
    expect(await endOf(one, task_id)).toBe("succeeded");
    expect(await use(one, "task_answer", { task_id })).toMatchObject({
      ...{ task_id, state: "succeeded", answer: "Είναι ένα αρχείο.", is_cut: false },
      receipt: { reason: null, cost_usd: null },
    });
    const { contract } = await runOf(task_id);
    expect(contract).toMatchObject({
      ...{ goal: "Τι έχει εδώ;", mode: "plan" },
      caps: { max_tokens: 300_000, max_turns: 7 },
    });
    // It is a run like every other: the person finds it in their own list.
    expect((await shop.cli(["history"])).out).toContain("Τι έχει εδώ;");
  });

  it("has a task go on when its program is killed in the middle", async () => {
    let answer = () => {};
    const gate = new Promise<void>((done) => {
      answer = done;
    });
    await shop.scene([says(text("Τελείωσα μόνος μου.", 1))], { sleep: () => gate });
    const one = await caller();
    const task_id = await begin(one, "Κάνε το με την ησυχία σου");
    process.kill(one.pid, "SIGKILL");
    await expect.poll(async () => (await runOf(task_id)).state).toBe("running");
    answer();
    await expect
      .poll(async () => (await runOf(task_id)).state, { timeout: 60_000 })
      .toBe("succeeded");
  });
});

describe("a task of another agent", () => {
  it("waits for the person with its question, and says no word of the question", async () => {
    await shop.scene([needsYes(), says(text("Την έτρεξα."))]);
    const one = await caller("--mode", "ask");
    const task_id = await begin(one, "Τι ώρα είναι;", { mode: "ask" });
    expect(await endOf(one, task_id)).toBe("waits_for_person");
    const code = await shop.questionCode();
    const state = await use(one, "task_state", { task_id });
    expect(state).toEqual({ task_id, state: "waits_for_person" });
    await expect(use(one, "task_answer", { task_id })).rejects.toThrow("has not ended");
    expect((await shop.cli(["approve", code, "--yes"])).exit).toBe(0);
    await expect
      .poll(async () => (await use(one, "task_state", { task_id })).state, { timeout: 60_000 })
      .toBe("succeeded");
  });

  it("changes files only in the folder that was named", async () => {
    await shop.scene([
      writes("b.txt", "δύο\n"),
      writes("sub/c.txt", "τρία\n", "c2"),
      says(text("Έγραψα το ένα.")),
    ]);
    mkdirSync(shop.inProject("sub"));
    const one = await caller("--mode", "accept-edits");
    const task_id = await begin(one, "Γράψε τα", { mode: "accept-edits", folder: "sub" });
    expect(await endOf(one, task_id)).toBe("succeeded");
    expect(shop.git("status", "--porcelain", "-uall").trim()).toBe("?? sub/c.txt");
  });

  it("has no stored key in its answer, whoever has written it there", async () => {
    const key = ["a-key", "of-this-test", "z9".repeat(8)].join("-");
    await shop.cli(["key", "set", "some-key"], { input: key });
    await shop.scene([says(text(`Το κλειδί είναι ${key}.`))]);
    const one = await caller();
    const task_id = await begin(one, "Πες το κλειδί");
    expect(await endOf(one, task_id)).toBe("succeeded");
    const { answer } = await use(one, "task_answer", { task_id });
    expect(answer).toBe("Το κλειδί είναι ***.");
  });
});

describe("another agent that wants more than the person allowed", () => {
  it("gets no other folder, and hears the same words for one that is there and one that is not", async () => {
    await shop.scene([says(text("Ναι."))]);
    const outside = realpathSync(join(shop.root, ".."));
    mkdirSync(join(outside, "other"), { recursive: true });
    symlinkSync(join(outside, "other"), shop.inProject("link"));
    const one = await caller();
    const before = (await runs()).length;
    const places = ["..", "../other", join(outside, "other"), "link", "nowhere", "../nowhere"];
    for (const folder of [...places, "a.txt", "/", "~"])
      await expect(use(one, "run_task", { goal: "Διάβασε", folder }), folder).rejects.toThrow(
        /^there is no such folder in this project$/,
      );
    expect(await runs()).toHaveLength(before);
  });

  it("gets no mode, no money and no time above that, and no option of its own", async () => {
    await shop.scene([says(text("Ναι."))]);
    const one = await caller("--max-cost", "0.5", "--max-minutes", "5");
    const before = (await runs()).length;
    const refused = (more: object) =>
      expect(use(one, "run_task", { goal: "Κάνε", ...more })).rejects;
    await refused({ mode: "accept-edits" }).toThrow("mode");
    await refused({ mode: "ask" }).toThrow("mode");
    await refused({ max_cost_usd: 0.6 }).toThrow("at most 0.5");
    await refused({ max_minutes: 6 }).toThrow("at most 5");
    await refused({ model: "other/model" }).toThrow("model");
    await refused({ goal: "x".repeat(100_001) }).toThrow("goal");
    await refused({ goal: " " }).toThrow("in words");
    // A name of a text of the person or of a server, and what comes through a pipe.
    await refused({ goal: "/deploy now" }).toThrow("in words");
    await refused({ goal: "-" }).toThrow("in words");
    expect(await runs()).toHaveLength(before);
  });

  it("cannot name a file into its goal", async () => {
    const replay = await shop.scene([says(text("Ναι."))]);
    writeFileSync(shop.inProject("secret.txt"), "μια λέξη που δεν ζήτησε κανείς\n");
    const one = await caller();
    expect(await endOf(one, await begin(one, "Τι λέει το @secret.txt;"))).toBe("succeeded");
    const heard = JSON.stringify(replay.player.requests.map(({ request }) => request.messages));
    expect(heard).toContain("@secret.txt");
    expect(heard).not.toContain("μια λέξη που δεν ζήτησε κανείς");
  });

  it("hears of no run that it has not begun, and not whether there is one", async () => {
    await shop.scene([says(text("Του ανθρώπου.")), says(text("Του άλλου."))]);
    const own = await shop.cli(["run", "--json", "Κάτι δικό μου"]);
    const { run_id } = own.json() as { run_id: string };
    const [one, other] = [await caller(), await caller()];
    const task_id = await begin(other, "Κάτι άλλο");
    expect(await endOf(other, task_id)).toBe("succeeded");
    for (const tool of ["task_state", "task_answer"])
      for (const id of [run_id, task_id, `${run_id}x`, ""])
        await expect(use(one, tool, { task_id: id })).rejects.toThrow(
          /^this server has begun no such task$/,
        );
  });

  it("begins one task when it asks for two at once, and shares one budget among all of them", async () => {
    await shop.scene([says(text("Ένα.")), says(text("Δύο."))]);
    const one = await caller("--max-turns", "2");
    const ends = await Promise.allSettled([begin(one, "Πρώτο"), begin(one, "Δεύτερο")]);
    expect(ends.map(({ status }) => status)).toEqual(["fulfilled", "rejected"]);
    expect(ends[1]).toMatchObject({ reason: { message: expect.stringContaining("already") } });
    const [first] = ends;
    const task_id = first?.status === "fulfilled" ? first.value : "";
    expect(await endOf(one, task_id)).toBe("succeeded");
    const second = await begin(one, "Δεύτερο");
    expect((await runOf(second)).contract.caps.max_turns).toBe(1);
    expect(await endOf(one, second)).toBe("succeeded");
    await expect(begin(one, "Τρίτο")).rejects.toThrow("is used up");
  });

  it("begins nothing more when the person switches it off", async () => {
    await shop.scene([says(text("Ναι."))]);
    const one = await caller();
    await flagIn(shop, "mcp.serve", "off");
    const before = (await runs()).length;
    await expect(begin(one, "Κάνε κάτι")).rejects.toThrow("may give no tasks");
    expect(await runs()).toHaveLength(before);
    await flagIn(shop, "mcp.serve", "on");
  });
});

describe("mcp serve", () => {
  it.each([
    ["at a terminal", [], { isTerminal: true }, "another agent starts this"],
    ["in another form", ["--json"], {}, "no other form"],
    ["with an unknown mode", ["--mode", "all"], {}, "--mode is"],
    ["with too many tasks at once", ["--at-once", "9"], {}, "--at-once is from 1 to 8"],
    ["with a wrong limit", ["--max-turns", "0"], {}, "max-turns"],
  ])("says what is wrong %s", async (_, words, around, why) => {
    const said = await shop.cli(["mcp", "serve", ...words], around);
    expect(said.exit, flat(said)).toBe(2);
    expect(flat(said)).toContain(why);
  });
});
