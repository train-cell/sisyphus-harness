/** `run --batch FILE`: several tasks with one budget, a line for each, and the same command goes on where the last one stopped. */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { BRAND } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { cells } from "../src/show/look.ts";
import { startProgram } from "./support/cut-off.ts";
import { chosenAt, measured, speedOf } from "./support/measured.ts";
import { down, many, Thinking, twoModels } from "./support/two-models.ts";
import { bash, Workshop, writes } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

const FILE = "tasks.txt";
const file = (...lines: (string | object)[]) =>
  writeFileSync(
    shop.inProject(FILE),
    lines.map((line) => (typeof line === "string" ? line : JSON.stringify(line))).join("\n"),
  );
const batch = (...words: string[]) => shop.cli(["run", "--batch", FILE, ...words]);
/** Each answer costs what a provider would count: 1,100 tokens. */
const counted = (word: string, ms?: number) => ({
  ...says(text(word, ms)),
  usage: { dialect: "openai", prompt_tokens: 1_000, completion_tokens: 100, cached_tokens: 0 },
});
const answers = (...words: string[]) => words.map((word) => counted(word));
interface Told {
  readonly left: number;
  readonly tasks: readonly {
    readonly number: number;
    readonly goal: string;
    readonly state: string;
    readonly reason: string | null;
    readonly run_id: string | null;
    readonly answer: string | null;
    readonly before: boolean;
    readonly tokens: number | null;
  }[];
}
const told = async (...words: string[]) => {
  const done = await batch(...words, "--json");
  return { ...done, all: done.json() as Told };
};
const states = ({ tasks }: Told) => tasks.map(({ state }) => state);
const PLAN = ["--mode", "plan"];
/** What each task was allowed. */
const capsOf = ({ tasks }: Told) =>
  Promise.all(
    tasks.map(async ({ run_id }) => {
      const run = await shop.at.system.call("run.get", { run_id: run_id ?? "" });
      return run.contract.caps;
    }),
  );

describe("the tasks of a file", () => {
  it("are done one after the other, each with its line, and a failed one keeps no other from its turn", async () => {
    const server = await shop.scene([
      ...answers("Λέει ένα."),
      ...[writes("b.txt", "δύο\n"), ...answers("Το έγραψα.")],
      ...Array.from({ length: 12 }, () => says(text("Δεν μπορώ."))),
    ]);
    file(
      "Τι λέει το a.txt;",
      { goal: "Γράψε το b.txt", mode: "accept-edits", checks: ["test -f b.txt"] },
      { goal: "Γράψε το c.txt", mode: "accept-edits", checks: ["test -f c.txt"] },
    );
    const done = await batch();
    expect(done.exit, done.err).toBe(1);
    expect(done.out).toMatch(
      /Λέει ένα\.\n✓ \[1\/3\] succeeded · 1,100 tokens · .* · run [0-9a-f]{12}\n/,
    );
    expect(done.out).toContain("✓ [2/3] succeeded");
    expect(done.out).toMatch(/✗ \[3\/3\] /);
    expect(done.out).toContain("3 tasks: 2 succeeded, 1 did not");
    expect(done.err).toContain("One budget for all: 60 turns · 1,000,000 tokens · $1 · 45 min 0 s");
    expect(existsSync(shop.inProject("b.txt"))).toBe(true);
    const asked = server.player.requests.length;

    // Again: nothing is done twice, and the end is the same.
    const again = await batch();
    expect(again.exit).toBe(1);
    expect(again.err).toContain("3 of them done before");
    expect(again.out).toContain("3 tasks: 2 succeeded, 1 did not");
    expect(server.player.requests).toHaveLength(asked);
  });

  it("can become more: only the new one is done, and --from-start does all of them again", async () => {
    const server = await shop.scene(answers("ένα", "δύο", "τρία", "ένα", "δύο", "τρία"));
    file("Πες ένα", "Πες δύο");
    expect((await told(...PLAN)).exit).toBe(0);
    file("Πες τρία", "Πες δύο", "Πες ένα");
    const { all, exit } = await told(...PLAN);
    expect(exit).toBe(0);
    expect(all.tasks.map(({ goal, before, answer }) => [goal, before, answer])).toEqual([
      ["Πες τρία", false, "τρία"],
      ["Πες δύο", true, null],
      ["Πες ένα", true, null],
    ]);
    expect(server.player.requests).toHaveLength(3);
    // The answer of one that was done before stands in its record.
    expect((await shop.cli(["watch", all.tasks[2]?.run_id ?? ""])).out).toContain("ένα");
    expect((await told(...PLAN, "--from-start")).all.tasks.some(({ before }) => before)).toBe(
      false,
    );
    expect(server.player.requests).toHaveLength(6);
  });

  it("end at the first one without success when the person wants it, and the next command does the rest", async () => {
    const server = await shop.scene([
      ...answers("ένα"),
      ...Array.from({ length: 12 }, () => says(text("Δεν μπορώ."))),
    ]);
    file(
      "Πες ένα",
      { goal: "Γράψε το c.txt", mode: "accept-edits", checks: ["test -f c.txt"] },
      "Πες τρία",
    );
    const first = await told("--stop-at-first");
    expect(first.exit, first.err).toBe(1);
    expect(states(first.all)).toEqual(["succeeded", expect.not.stringMatching(/left/), "left"]);
    expect(first.all.left).toBe(1);
    const asked = server.player.requests.length;
    await shop.modelSays(answers("τρία"));
    const next = await told("--stop-at-first");
    // The one that failed has its result, so it does not stop the ones after it again.
    expect(states(next.all).at(-1)).toBe("succeeded");
    expect(next.all.left).toBe(0);
    expect(asked).toBeGreaterThan(1);
  });

  it("can each have a project and a model of their own", async () => {
    const server = await shop.scene([
      ...[writes("b.txt", "εδώ\n"), ...answers("Έγινε.")],
      ...[writes("b.txt", "εκεί\n"), ...answers("Έγινε.")],
    ]);
    const other = `${shop.root}-άλλο`;
    mkdirSync(other);
    execFileSync("git", ["-C", other, "init", "--quiet", "-b", "main"]);
    writeFileSync(join(other, "a.txt"), "ένα\n");
    const place = join(shop.at.home, "config", "models.json");
    const models = JSON.parse(readFileSync(place, "utf8"));
    const [provider] = models.providers;
    provider.models.push({ ...provider.models[0], id: "second-model" });
    shop.models(models);
    const task = { goal: "Γράψε το b.txt", mode: "accept-edits" };
    file(task, { ...task, project: `../${basename(other)}`, model: "replay/second-model" });
    const done = await told("--no-check");
    expect(done.exit, done.err).toBe(0);
    expect(readFileSync(shop.inProject("b.txt"), "utf8")).toBe("εδώ\n");
    expect(readFileSync(join(other, "b.txt"), "utf8")).toBe("εκεί\n");
    const asked = server.player.requests.map(({ request }) => request.model);
    expect(new Set(asked.slice(0, 2))).toEqual(new Set(["replay-model"]));
    expect(new Set(asked.slice(2))).toEqual(new Set(["second-model"]));
    // Again: both have their result, though their words are the same.
    expect((await told("--no-check")).all.tasks.every(({ before }) => before)).toBe(true);
  });

  it("are told to a program as they end, one JSON line for each and one for all", async () => {
    await shop.scene(answers("ένα", "δύο"));
    file("Πες ένα", "Πες δύο");
    const done = await batch(...PLAN, "--jsonl");
    const lines = done.out
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(lines).toMatchObject([
      { type: "task", number: 1, state: "succeeded", answer: "ένα" },
      { type: "task", number: 2, state: "succeeded", answer: "δύο" },
      { left: 0, tasks: [{ number: 1 }, { number: 2 }] },
    ]);
  });

  it("stand in a table that fits a narrow terminal, and no sign of a goal is obeyed", async () => {
    await shop.scene(answers("ένα", "δύο"));
    file("Πες ένα\u001b[2J και γράψε το με πολλές πολλές λέξεις", "Πες δύο");
    const done = await shop.cli(["run", "--batch", FILE, ...PLAN, "--plain"], { columns: 40 });
    expect(done.exit).toBe(0);
    expect(done.out + done.err).not.toContain("\u001b");
    expect(done.out.split("\n").filter((line) => cells(line) > 40)).toEqual([]);
  });
});

/** What is kept of the file with this run in it. */
function keptWith(run_id: string) {
  const folder = join(shop.at.home, "state", "batches");
  const places = readdirSync(folder).map((name) => join(folder, name));
  const place = places.find((one) => readFileSync(one, "utf8").includes(run_id)) ?? "";
  return { place, said: JSON.parse(readFileSync(place, "utf8")) };
}

describe("one budget for all tasks", () => {
  it("counts the time of every command that has worked on the file", async () => {
    const server = await shop.scene(answers("ένα", "δύο"));
    file("Πες ένα");
    const { all } = await told(...PLAN, "--max-minutes", "2");
    const { place, said } = keptWith(all.tasks[0]?.run_id ?? "?");
    expect(said.elapsed_ms).toBeGreaterThan(0);
    // stands in: two minutes that a test does not wait for.
    writeFileSync(place, JSON.stringify({ ...said, elapsed_ms: 119_500 }));
    file("Πες ένα", "Πες δύο");
    expect((await told(...PLAN, "--max-minutes", "2")).exit).toBe(5);
    expect(server.player.requests).toHaveLength(1);
    expect((await told(...PLAN, "--max-minutes", "3")).exit).toBe(0);
  });

  it("does not begin with a state that is broken, and says the way out", async () => {
    await shop.scene(answers("ένα", "δύο"));
    file("Πες ένα που χαλάει");
    const { all } = await told(...PLAN);
    const { place } = keptWith(all.tasks[0]?.run_id ?? "?");
    for (const broken of ["", "null", "[]", '{"version":1,"elapsed_ms":0}', '{"version":2}']) {
      writeFileSync(place, broken);
      const said = await batch(...PLAN);
      expect([broken, said.exit, said.err]).toEqual([
        broken,
        2,
        expect.stringContaining("--from-start begins anew"),
      ]);
    }
    expect((await told(...PLAN, "--from-start")).exit).toBe(0);
  });

  it("ends the batch when it is used up, and a larger one goes on with the rest", async () => {
    const server = await shop.scene(answers("ένα", "δύο", "τρία"));
    file("Πες ένα", "Πες δύο", "Πες τρία");
    const first = await told(...PLAN, "--max-turns", "2");
    expect(first.exit).toBe(5);
    expect(states(first.all)).toEqual(["succeeded", "succeeded", "left"]);
    expect(first.err).toContain("the budget for all tasks is used up");
    expect(first.err).toContain(`${BRAND.command} run --batch ${FILE}`);
    // The same budget is still used up: what was done before counts.
    expect((await told(...PLAN, "--max-turns", "2")).exit).toBe(5);
    expect(server.player.requests).toHaveLength(2);
    const rest = await told(...PLAN, "--max-turns", "3");
    expect([rest.exit, states(rest.all)]).toEqual([0, ["succeeded", "succeeded", "succeeded"]]);
  });

  it("gives each run only what is left", async () => {
    await shop.scene(answers("ένα", "δύο"));
    file("Πες ένα", "Πες δύο");
    const { all } = await told(...PLAN, "--max-turns", "7", "--max-tokens", "50000");
    const caps = await capsOf(all);
    expect(caps).toMatchObject([
      { max_turns: 7, max_tokens: 50_000 },
      { max_turns: 6, max_tokens: 48_900 },
    ]);
    expect(caps[1]?.max_wall_ms).toBeLessThan(caps[0]?.max_wall_ms ?? 0);
  });

  it("counts what another model has used that took a task over", async () => {
    const usage = counted("").usage;
    const { small, large } = await twoModels(
      shop,
      [{ ...bash("ls"), usage }, ...many(down(503), 12)],
      answers("Το είδα.", "δύο"),
    );
    file("Τι έχει εδώ;", "Πες δύο");
    const { all, exit, err } = await told(...PLAN, "--prefer", "economy", "--max-tokens", "90000");
    expect([exit, states(all)], err).toEqual([0, ["succeeded", "succeeded"]]);
    expect(large.player.requests.length).toBeGreaterThan(0);
    expect(small.player.requests.length).toBeGreaterThan(1);
    const caps = await capsOf(all);
    expect(all.tasks[0]?.tokens).toBe(2_200);
    expect(caps[1]?.max_tokens).toBeLessThanOrEqual(90_000 - 2_200);
  });
});

describe("a batch that stops", () => {
  const thinks = async (...words: string[]) => {
    const time = new Thinking();
    const server = await shop.scene(
      words.map((word) => counted(word, 1)),
      { sleep: time.sleep },
    );
    return { time, server };
  };
  const asked = (server: Awaited<ReturnType<typeof thinks>>["server"], times: number) =>
    expect.poll(() => server.player.requests.length, { timeout: 60_000 }).toBe(times);

  it("with Ctrl-C begins nothing more, and the next command does the rest", async () => {
    const { time, server } = await thinks("ένα", "ποτέ", "δύο", "τρία");
    file("Πες ένα", "Πες δύο", "Πες τρία");
    const stop = new AbortController();
    const going = shop.cli(["run", "--batch", FILE, ...PLAN, "--json"], {
      interrupted: stop.signal,
    });
    time.goOn();
    await asked(server, 2);
    stop.abort();
    const done = await going;
    expect(done.exit).toBe(130);
    expect(states(done.json() as Told)).toEqual(["succeeded", "cancelled", "left"]);
    // One word is for the answer that nobody waits for any more.
    for (let left = 3; left > 0; left -= 1) time.goOn();
    const rest = await told(...PLAN);
    expect([rest.exit, states(rest.all)]).toEqual([0, ["succeeded", "succeeded", "succeeded"]]);
    expect(server.player.requests).toHaveLength(4);
  });

  it("because its program was killed goes on with the same run", async () => {
    const { time, server } = await thinks("ένα", "ποτέ", "δύο");
    file("Πες ένα", "Πες δύο");
    const { child, gone } = startProgram(shop, ["run", "--batch", FILE, ...PLAN]);
    time.goOn();
    await asked(server, 2);
    const { runs } = await shop.at.system.call("run.list", { open: true, limit: 1 });
    child.kill("SIGKILL");
    await gone;
    for (let left = 2; left > 0; left -= 1) time.goOn();
    const rest = await told(...PLAN);
    expect([rest.exit, states(rest.all)], rest.err).toEqual([0, ["succeeded", "succeeded"]]);
    expect(rest.all.tasks.map(({ before }) => before)).toEqual([true, false]);
    expect(rest.all.tasks[1]?.run_id).toBe(runs[0]?.run_id);
  });

  it("between a run and what is written down of it loses nothing and does nothing twice", async () => {
    const server = await shop.scene(answers("ένα", "δύο", "δύο"));
    file("Πες ένα", "Πες δύο");
    const [first] = (await told(...PLAN)).all.tasks;
    const { place, said } = keptWith(first?.run_id ?? "?");
    const [one, two] = Object.values<{ runs: string[]; result: unknown }>(said.tasks);
    // The first run had its end, and the kernel never heard of the second one.
    if (one !== undefined) one.result = null;
    if (two !== undefined) Object.assign(two, { result: null, runs: ["run-0123456789abcdef"] });
    writeFileSync(place, JSON.stringify(said));
    const again = await told(...PLAN);
    expect([again.exit, states(again.all)]).toEqual([0, ["succeeded", "succeeded"]]);
    expect(again.all.tasks.map(({ before }) => before)).toEqual([true, false]);
    expect(again.all.tasks[0]?.run_id).toBe(first?.run_id);
    expect(server.player.requests).toHaveLength(3);
    // Only its owner reads what stands there, and it has no words of a task.
    expect(statSync(place).mode & 0o777).toBe(0o600);
    expect(readFileSync(place, "utf8")).not.toContain("Πες");
  });

  it("for want of a person keeps no other task from its turn, and asks again the next time", async () => {
    const server = await shop.scene([
      ...[bash("touch x"), ...answers("Δεν μπόρεσα.", "ένα")],
      ...[bash("touch x"), ...answers("Δεν μπόρεσα.")],
    ]);
    file({ goal: "Φτιάξε το x", mode: "ask", checks: ["test -f x"] }, "Πες ένα");
    const first = await told(...PLAN);
    expect([first.exit, first.all.left]).toEqual([3, 1]);
    expect(first.all.tasks[1]?.state).toBe("succeeded");
    expect(first.err).toContain("without a result yet: 1 of 2");
    const asked = server.player.requests.length;
    const again = await told(...PLAN);
    expect(again.all.tasks.map(({ before }) => before)).toEqual([false, true]);
    expect(server.player.requests.length).toBeGreaterThan(asked);
  });

  it("calls no task done that left its work for want of an answer", async () => {
    await shop.scene([bash("touch x"), ...answers("Έτοιμο!")]);
    file({ goal: "Φτιάξε το x", mode: "ask" });
    const done = await batch();
    expect(done.exit, done.err).toBe(3);
    expect(done.screen).toContain("✗ [1/1] answer missing");
    expect(done.screen).toContain("1 task: 0 succeeded, 1 did not");
  });

  it("because the provider takes nothing more asks it for no other task, and tries this one again", async () => {
    const limited = { chunks: [], finish: { error: { status: 429, retry_after_ms: 600_000 } } };
    const server = await shop.scene([limited, ...answers("ένα", "δύο")]);
    file("Πες ένα", "Πες δύο");
    const first = await told(...PLAN);
    expect([first.exit, states(first.all)]).toEqual([6, ["failed", "left"]]);
    expect(first.all.tasks[0]?.reason).toBe("provider_rate_limit");
    expect(server.player.requests).toHaveLength(1);
    const rest = await told(...PLAN);
    expect([rest.exit, states(rest.all)]).toEqual([0, ["succeeded", "succeeded"]]);
  });

  it("is not begun a second time while another terminal works on it", async () => {
    const { time, server } = await thinks("ένα");
    file("Πες ένα");
    const going = batch(...PLAN);
    await asked(server, 1);
    const second = await batch(...PLAN);
    expect(second.exit).toBe(6);
    expect(second.err).toContain("another terminal works on the tasks of this file");
    time.goOn();
    expect((await going).exit).toBe(0);
  });
});

describe("several tasks at once", () => {
  it("work beside each other, divide the budget, and each line says whose it is", async () => {
    const time = new Thinking();
    const server = await shop.scene(
      ["ένα", "δύο", "τρία"].map((word) => counted(word, 1)),
      { sleep: time.sleep },
    );
    // As long as nobody has measured that it gives more to two at once, a model of this computer gets one request at a time.
    await measured(shop.at, await chosenAt(shop.at), speedOf(40, [2, 30]));
    file("Πες ένα", "Πες δύο", "Πες τρία");
    const going = batch(...PLAN, "--at-once", "2", "--json");
    await expect.poll(() => server.player.requests.length, { timeout: 60_000 }).toBe(2);
    const { runs } = await shop.at.system.call("run.list", { open: true });
    const caps = await Promise.all(
      runs.map(async ({ run_id }) => (await shop.at.system.call("run.get", { run_id })).contract),
    );
    expect(caps.map(({ caps: { max_turns } }) => max_turns)).toEqual([30, 30]);
    for (let left = 3; left > 0; left -= 1) time.goOn();
    const done = await going;
    expect([done.exit, states(done.json() as Told)], done.err).toEqual([
      0,
      ["succeeded", "succeeded", "succeeded"],
    ]);
    expect(done.err).toMatch(/^\[1\] /m);
    expect(done.err).toMatch(/^\[2\] /m);
  });

  it("never change the same folder", async () => {
    const server = await shop.scene(answers("ένα"));
    file("Πες ένα", { goal: "Γράψε το b.txt", mode: "accept-edits" });
    const done = await batch("--at-once", "2", ...PLAN);
    expect(done.exit).toBe(2);
    expect(done.err).toContain("line 2: tasks at once must not work in the same folder");
    expect(server.player.requests).toHaveLength(0);
  });
});

describe("what is refused before anything begins", () => {
  it.each([
    [["--continue"], "--continue is for one task"],
    [["--detach"], "--detach is for one task"],
    [["--at-once", "9"], "from 1 to 8"],
    [["Κάνε", "κάτι"], "--batch takes the place of GOAL"],
    [["--no-check"], "line 2: its checks do not go with --no-check"],
    [["--model", "nobody/there"], "nobody"],
  ])("%j", async (words, why) => {
    const server = await shop.scene(answers("ένα"));
    file("Πες ένα", { goal: "Πες δύο", checks: ["true"] });
    const done = await batch(...words);
    expect([done.exit, server.player.requests.length]).toEqual([2, 0]);
    expect(done.err).toContain(why);
  });

  it("a mode that does not exist, with its line, and a file that is not there", async () => {
    await shop.scene(answers("ένα"));
    file("Πες ένα", "", { goal: "Πες δύο", mode: "fast" });
    expect((await batch()).err).toContain(
      'line 3: --mode is ask, plan, worktree, accept-edits, not "fast"',
    );
    file("Πες ένα", { goal: "Πες δύο", project: "nowhere" });
    expect((await batch()).err).toMatch(/line 2: .*nowhere/);
    file("Πες ένα", { goal: "Πες δύο", model: "nobody/there" });
    expect((await batch()).err).toMatch(/line 2: .*nobody/);
    const none = await shop.cli(["run", "--batch", "nothing.txt"]);
    expect([none.exit, none.err]).toEqual([2, expect.stringContaining("cannot be read")]);
    const alone = await shop.cli(["run", "--at-once", "2", "Πες ένα"]);
    expect([alone.exit, alone.err]).toEqual([2, expect.stringContaining("--batch FILE")]);
  });
});
