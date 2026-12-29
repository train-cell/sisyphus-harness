/** Several agents work on parts of one task at the same time (plan §8.3, H4): the real program, a real kernel and a replayed model. */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { setupOfRun } from "../src/work/story.ts";
import { at, flat, partOf, runsIn, switchOn } from "./support/team.ts";
import { down, many, twoModels } from "./support/two-models.ts";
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
const use = (input: number, output: number) => ({
  usage: { dialect: "openai", prompt_tokens: input, completion_tokens: output, cached_tokens: 0 },
});
const done = (words: string) => ({ ...says(text(words)), ...use(500, 20) });
const write = (path: string, content: string, id = "c1") => ({
  ...writes(path, content, id),
  ...use(300, 10),
});

const branches = (): string[] =>
  shop
    .git("branch", "--format=%(refname:short)")
    .split("\n")
    .filter((name) => name !== "" && name !== "main");
/** What the branch of the task has in a file. */
const onBranch = (path: string): string => shop.git("show", `${branches()[0]}:${path}`);
const copies = (): string[] =>
  shop
    .git("worktree", "list", "--porcelain")
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .slice(1);

describe("a task in parts", () => {
  it("is done by one agent for each part, and everything comes together on one branch of its own", async () => {
    const server = await shop.scene([
      partOf("part-1", write("α/ένα.txt", "πρώτο\n")),
      partOf("part-2", write("b/two.txt", "second\n")),
      partOf("part-1", done("Το πρώτο μέρος είναι έτοιμο.")),
      partOf("part-2", done("The second part is done.")),
    ]);
    const parts = ["--part", "α: γράψε το ένα.txt", "--part", "b: write two.txt"];
    const check = ["--check", "test -f α/ένα.txt && test -f b/two.txt"];
    const ran = await shop.cli(["run", "Φτιάξε δύο αρχεία", ...EDITS, ...parts, ...check]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(server.player.requests.map(({ matched }) => matched)).toEqual([true, true, true, true]);
    // The work of the person is as it was.
    expect(readdirSync(shop.root).sort()).toEqual([".git", "AGENTS.md", "a.txt"]);
    expect(shop.git("status", "--porcelain")).toBe("");
    // One commit for each part, nothing else, and nobody has left a copy or a branch behind.
    expect(branches()).toHaveLength(1);
    expect(copies()).toHaveLength(1);
    expect(shop.git("rev-list", "--count", `main..${branches()[0]}`).trim()).toBe("2");
    expect([onBranch("α/ένα.txt"), onBranch("b/two.txt")]).toEqual(["πρώτο\n", "second\n"]);
    // The person sees who did what, and what they have said.
    const seen = flat(ran);
    expect(seen).toContain("several agents work on parts of it at the same time");
    expect(seen).toContain("part-1 is done, and its work is taken");
    expect(seen).toContain("Το πρώτο μέρος είναι έτοιμο.");
    expect(seen).toContain("The second part is done.");
    expect(seen).toContain("1,600 tokens read, 60 tokens written");
  });

  it("has one run that leads, and each agent below it has rights for its part only", async () => {
    const [lead, ...agents] = await runsIn(shop);
    expect([lead?.state, lead?.parent_run_id]).toEqual(["succeeded", null]);
    expect(agents.map(({ parent_run_id }) => parent_run_id)).toEqual([lead?.run_id, lead?.run_id]);
    const contracts = [];
    for (const { run_id } of agents)
      contracts.push((await shop.at.system.call("run.get", { run_id })).contract);
    expect(contracts.map(({ editable_scope }) => editable_scope)).toEqual([["α"], ["b"]]);
    expect(new Set(contracts.map(({ project }) => project.root)).size).toBe(2);
    // The bar of the task and those of its agents say the same about money.
    const setups = [lead, ...agents].map((one) => setupOfRun(shop.at.system, one?.run_id ?? ""));
    const priced = (await Promise.all(setups)).map((setup) => setup?.has_price);
    expect(priced).toEqual([priced[0], priced[0], priced[0]]);
    expect(typeof priced[0]).toBe("boolean");
    expect(new Set(contracts.map(({ project }) => project.project_id)).size).toBe(1);
  });

  it("is told as one task by the other commands", async () => {
    const [lead, one, two] = await runsIn(shop);
    const inspected = await shop.cli(["inspect", "last"]);
    expect(inspected.out).toContain(`run ${lead?.run_id}`);
    expect(flat(inspected)).toContain(
      `Agents ✓ part-1: γράψε το ένα.txt run ${one?.run_id} ✓ part-2: write two.txt run ${two?.run_id}`,
    );
    const explained = flat(await shop.cli(["explain", "last"]));
    expect(explained).toContain("because you have asked for it");
    expect(explained).toContain("2 agents, each with a contract of its own");
    expect(explained).not.toContain("0 tools");
    const sessions = await shop.cli(["sessions", "--json"]);
    expect(JSON.stringify(JSON.parse(sessions.out))).not.toContain(one?.session_id);
    const costs = JSON.parse((await shop.cli(["costs", "--json"])).out);
    expect(JSON.stringify(costs.report)).toContain("1600");
    expect(JSON.stringify(costs.report)).not.toContain("3200");
  });

  it("goes on with one agent in the conversation of the task, which knows what the others have said", async () => {
    const [lead] = await runsIn(shop);
    const server = await shop.modelSays([done("Δύο αρχεία.")]);
    const ran = await shop.cli(["run", "Πόσα έγιναν;", "--session", lead?.session_id ?? ""]);
    expect(ran.exit, flat(ran)).toBe(0);
    const { messages } = server.player.requests[0]?.request ?? { messages: [] };
    const said = messages.map((message) => message.text).join("\n");
    expect(said).toContain("Φτιάξε δύο αρχεία");
    expect(said).toContain("Το πρώτο μέρος είναι έτοιμο.");
  });
});

describe("a part that goes wrong", () => {
  const TWO = ["--part", "one: write one/x.txt", "--part", "two: write two/x.txt"];

  it("writes nothing outside of its place, and the other part does not lose anything", async () => {
    const server = await shop.scene([
      partOf("part-1", write("two/x.txt", "κλεμμένο\n")),
      partOf("part-2", write("two/x.txt", "δικό μου\n")),
      at("core:scope", write("one/x.txt", "ένα\n", "c2")),
      partOf("part-2", done("Έτοιμο το δύο.")),
      partOf("part-1", done("Έτοιμο το ένα.")),
    ]);
    const ran = await shop.cli(["run", "Δύο φάκελοι", ...EDITS, ...TWO]);
    expect(ran.exit, flat(ran)).toBe(0);
    const refused = server.player.requests.flatMap(({ request }) =>
      request.messages.filter(({ role }) => role === "tool").map((message) => message.text),
    );
    expect(refused.join("\n")).toContain("does not let it change this place");
    expect([onBranch("one/x.txt"), onBranch("two/x.txt")]).toEqual(["ένα\n", "δικό μου\n"]);
  });

  it("is tried a second time with the reason, and what passed is there already", async () => {
    const check = "test ! -f one/x.txt || grep -q καλό one/x.txt";
    const server = await shop.scene([
      partOf("part-1", write("one/x.txt", "κακό\n")),
      partOf("part-2", write("two/x.txt", "δύο\n")),
      partOf("part-1", done("Έτοιμο.")),
      partOf("part-2", done("Έτοιμο το δύο.")),
      // The run of the part hears of its check itself, and answers the same.
      ...Array.from({ length: 3 }, () => partOf("part-1", done("Είναι καλό."))),
      partOf("part-1", bash("printf 'καλό\\n' > one/x.txt"), 2),
      partOf("part-1", done("Το διόρθωσα."), 2),
    ]);
    const ran = await shop.cli(["run", "Δύο φάκελοι", ...EDITS, ...TWO, "--check", check]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(flat(ran)).toContain("part-1 goes back:");
    expect(onBranch("one/x.txt")).toBe("καλό\n");
    const second = server.player.requests.find(({ request }) =>
      request.messages.some((message) => message.text.includes("-part-1-2, at")),
    );
    const told = second?.request.messages.map((message) => message.text).join("\n") ?? "";
    expect(told).toContain("Somebody has tried this before, and it was not taken");
  });
});

describe("the work that was taken", () => {
  it("stays where the task says it is when the agent for the rest gives up", async () => {
    const before = new Set(branches());
    await shop.scene([
      partOf("part-1", write("one/x.txt", "ένα\n")),
      partOf("part-1", done("Έτοιμο το ένα.")),
      partOf("part-2", done("Δεν χρειάζεται τίποτα.")),
      // The check of the task stays red, and whoever does the rest changes nothing about it.
      ...Array.from({ length: 8 }, () => done("Δεν τα καταφέρνω.")),
    ]);
    const parts = ["--part", "one: write one/x.txt", "--part", "two: look at two"];
    const check = ["--check", "test -f never.txt"];
    const ran = await shop.cli(["run", "Δύο φάκελοι", ...EDITS, ...parts, ...check]);
    expect(ran.exit, flat(ran)).toBe(1);
    const [, branch = ""] =
      /everything that was accepted is on the branch (\S+)/u.exec(flat(ran)) ?? [];
    expect(branches().filter((name) => !before.has(name))).toContain(branch);
    expect(shop.git("show", `${branch}:one/x.txt`)).toBe("ένα\n");
    expect(flat(ran)).not.toContain("nothing was changed");
    const named = flat(await shop.cli(["copies"]));
    expect(named).toContain(basename(branch));
    expect(named).toContain("1 commit that nothing else has");
  });
});

describe("a part that changes nothing", () => {
  it("is no failure, but the person sees it", async () => {
    await shop.scene([
      partOf("part-1", done("Δεν χρειάζεται τίποτα.")),
      partOf("part-2", write("two/x.txt", "δύο\n")),
      partOf("part-2", done("Έτοιμο.")),
    ]);
    const parts = ["--part", "one: διόρθωσε το one", "--part", "two: write two/x.txt"];
    const ran = await shop.cli(["run", "Δύο φάκελοι", ...EDITS, ...parts]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(flat(ran)).toContain("part-1 is done, and it has changed nothing");
    expect(shop.git("rev-list", "--count", `main..${branches()[0]}`).trim()).toBe("1");
  });
});

describe("the limits of a task in parts", () => {
  it("hold for all agents together: the kernel lets nobody ask for more", async () => {
    const server = await shop.scene([
      partOf("part-1", { ...writes("one/x.txt", "1\n"), ...use(30_000, 10) }),
      partOf("part-2", { ...writes("two/x.txt", "2\n"), ...use(30_000, 10) }),
      ...Array.from({ length: 6 }, () => ({ ...done("Έτοιμο."), ...use(30_000, 10) })),
    ]);
    const ran = await shop.cli([
      ...["run", "Δύο φάκελοι", ...EDITS, "--max-tokens", "50000"],
      ...["--part", "one: write one/x.txt", "--part", "two: write two/x.txt"],
    ]);
    expect(ran.exit, flat(ran)).toBe(5);
    expect(server.player.requests.length).toBeLessThan(4);
    const runs = await runsIn(shop);
    const lead = runs.findLast(({ parent_run_id }) => parent_run_id === null);
    expect([lead?.state, lead?.state_reason]).toEqual(["budget_exhausted", expect.any(String)]);
    // Nobody works any more, and nobody waits.
    expect(runs.filter(({ state }) => ["running", "queued", "accepted"].includes(state))).toEqual(
      [],
    );
  });
});

describe("a model that is away", () => {
  it("is replaced for the agent that needs it, and the others do not hear of it", async () => {
    const { small, large } = await twoModels(
      shop,
      [partOf("part-1", write("one/x.txt", "1\n")), partOf("part-1", done("Ένα."))].concat(
        many(partOf("part-2", down()), 8) as never,
      ),
      [write("two/x.txt", "2\n"), done("Δύο.")],
    );
    const parts = ["--part", "one: write one/x.txt", "--part", "two: write two/x.txt"];
    const ran = await shop.cli(["run", "Δύο φάκελοι", ...EDITS, ...parts]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(small.player.requests.length).toBeGreaterThan(2);
    expect(large.player.requests).toHaveLength(2);
    expect([onBranch("one/x.txt"), onBranch("two/x.txt")]).toEqual(["1\n", "2\n"]);
  });

  it("costs no work when the person stops the task before the next one has begun", async () => {
    const [before, known] = [branches(), (await runsIn(shop)).length];
    await twoModels(
      shop,
      [
        partOf("part-1", write("one/x.txt", "1\n")),
        partOf("part-2", done("Δύο.")),
        ...many(partOf("part-1", down()), 8),
      ],
      [done("Κανείς δεν με ρώτησε.")],
    );
    const stop = new AbortController();
    const parts = ["--part", "one: write one/x.txt", "--part", "two: look at two"];
    const going = shop.cli(["run", "Δύο φάκελοι", ...EDITS, ...parts], {
      interrupted: stop.signal,
    });
    // The task, its two agents, and the run that takes over from the first one. That one works after a pause.
    await expect.poll(async () => (await runsIn(shop)).length, { interval: 20 }).toBe(known + 4);
    stop.abort();
    const ran = await going;
    expect(ran.exit, flat(ran)).toBe(130);
    const [lead, first, second, next] = (await runsIn(shop)).slice(-4).map(({ state }) => state);
    expect([lead, first, next]).toEqual(["cancelled", "failed", "cancelled"]);
    // How far the other agent has come when the person stops the task is chance.
    expect(["succeeded", "cancelled"]).toContain(second);
    const [branch] = branches().filter(
      (name) => name.endsWith("-part-1-1") && !before.includes(name),
    );
    expect(shop.git("show", `${branch}:one/x.txt`)).toBe("1\n");
  });
});

describe("a split by a model", () => {
  const split = (parts: unknown) =>
    done(`Δύο κομμάτια δεν αγγίζουν το ένα το άλλο.\n${JSON.stringify({ parts })}`);

  it("is used when its parts can be done at the same time", async () => {
    await shop.scene([
      split([
        { id: "docs", goal: "γράψε docs/x.md", scope: ["docs"], done: ["test -f docs/x.md"] },
        { id: "code", goal: "γράψε code/x.js", scope: ["code"] },
      ]),
      partOf("docs", write("docs/x.md", "# x\n")),
      partOf("code", write("code/x.js", "1;\n")),
      partOf("docs", done("Τα κείμενα.")),
      partOf("code", done("Ο κώδικας.")),
    ]);
    const ran = await shop.cli(["run", "Κείμενα και κώδικας", ...EDITS, "--split"]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(flat(ran)).toContain("the task is split into parts");
    expect([onBranch("docs/x.md"), onBranch("code/x.js")]).toEqual(["# x\n", "1;\n"]);
  });

  it("leaves the task to one agent when there are no parts, and the person hears why", async () => {
    const server = await shop.scene([
      split([{ id: "all", goal: "όλο", scope: ["all"] }]),
      partOf("rest", write("all/x.txt", "όλο\n")),
      partOf("rest", done("Το έκανα μόνος μου.")),
    ]);
    const ran = await shop.cli(["run", "Ένα πράγμα", ...EDITS, "--split"]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(server.player.requests).toHaveLength(3);
    expect(flat(ran)).toContain(
      "one agent does the rest: the task has no parts that can be done at the same time",
    );
    expect(onBranch("all/x.txt")).toBe("όλο\n");
  });
});

describe("the copies", () => {
  it("begin with the last commit, and what the person has not committed is said and stays", async () => {
    await shop.scene([
      partOf("part-1", write("one/x.txt", "1\n")),
      partOf("part-2", write("two/x.txt", "2\n")),
      partOf("part-1", done("Ένα.")),
      partOf("part-2", done("Δύο.")),
    ]);
    writeFileSync(shop.inProject("a.txt"), "μισή δουλειά\n");
    const parts = ["--part", "one: write one/x.txt", "--part", "two: write two/x.txt"];
    const ran = await shop.cli(["run", "Δύο φάκελοι", ...EDITS, ...parts]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(readFileSync(shop.inProject("a.txt"), "utf8")).toBe("μισή δουλειά\n");
    expect(onBranch("a.txt")).toBe("ένα\n");
    const beside = readdirSync(dirname(shop.root)).filter((name) =>
      name.startsWith(basename(shop.root)),
    );
    expect(beside).toHaveLength(2);
    expect(existsSync(join(shop.root, "one"))).toBe(false);
  });
});

describe("a task that lists its parts itself", () => {
  const LIST = "Φτιάξε αυτά:\n- one/x.txt: γράψε 1\n- two/x.txt: γράψε 2";
  const parts = () => [
    partOf("part-1", write("one/x.txt", "1\n")),
    partOf("part-2", write("two/x.txt", "2\n")),
    partOf("part-1", done("Ένα.")),
    partOf("part-2", done("Δύο.")),
  ];

  it("is worked on in parts without a word about it, and the person reads why", async () => {
    await shop.scene(parts());
    const ran = await shop.cli(["run", LIST, ...EDITS]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(flat(ran)).toContain(
      "several agents work on parts of it at the same time, with replay/replay-model, because the task lists 2 parts with places of their own, and orchestration.parallel is switched on",
    );
    expect(
      (await runsIn(shop)).slice(-2).every(({ parent_run_id }) => parent_run_id !== null),
    ).toBe(true);
  });

  it.each<[string, readonly string[], (() => void) | null]>([
    ["the person wants one agent", ["--single"], null],
    ["a file is not committed yet", [], () => writeFileSync(shop.inProject("new.txt"), "x")],
  ])("is done by one agent when %s", async (_what, words, before) => {
    await shop.scene([done("Ένας είμαι.")]);
    before?.();
    const ran = await shop.cli(["run", LIST, ...EDITS, ...words]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(flat(ran)).not.toContain("several agents");
    expect((await runsIn(shop)).at(-1)?.parent_run_id).toBeNull();
  });
});

describe("four parts", () => {
  it("come together, also with Greek names in both spellings of Unicode", async () => {
    // The same letters with their accents apart, as macOS has written them for a long time.
    const names = ["ένα", "δύο", "τρία", "τέσσερα"].map((name, at) =>
      name.normalize(at % 2 === 0 ? "NFC" : "NFD"),
    );
    const file = (name: string) => `${name}/Άρθρο.md`;
    await shop.scene(
      names.flatMap((name, at) => [
        partOf(`part-${at + 1}`, write(file(name), `${name}\n`)),
        partOf(`part-${at + 1}`, done(`Το ${name} είναι έτοιμο.`)),
      ]),
    );
    const parts = names.flatMap((name) => ["--part", `${name}: γράψε το άρθρο`]);
    const ran = await shop.cli(["run", "Τέσσερα άρθρα", ...EDITS, ...parts]);
    expect(ran.exit, flat(ran)).toBe(0);
    const quoted = ["-c", "core.quotePath=false"];
    const there = shop
      .git(...quoted, "ls-tree", "-r", "--name-only", branches()[0] ?? "")
      .split("\n")
      .filter((path) => path.includes("/"))
      .map((path) => path.normalize("NFC"));
    expect(there.sort()).toEqual(names.map((name) => file(name).normalize("NFC")).sort());
    expect((await runsIn(shop)).slice(-4).map(({ state }) => state)).toEqual(
      Array(4).fill("succeeded"),
    );
  });
});
