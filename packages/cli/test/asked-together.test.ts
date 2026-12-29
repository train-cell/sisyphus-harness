/**
 * "Similar questions are grouped into one" (plan §6.2, point 4, D291). Several calls of one answer that one yes would cover are one question, and the
 * kernel keeps an approval for each of them. The real program, kernel and files; the replay server stands in for the model.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { hookAt } from "./support/guards.ts";
import { Workshop } from "./support/workshop.ts";
import { Opened } from "./tui/support/desk.ts";

let shop: Workshop;
const open: Opened[] = [];
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(async () => {
  for (const { desk, kernel } of open.splice(0)) {
    await desk.close(5_000);
    await kernel.close();
  }
  await closeReplays();
});
afterAll(() => shop.close());

type Step = readonly [tool: string, values: object];
const bash = (command: string, more: object = {}): Step => ["bash", { command, ...more }];
const writes = (path: string, content = `${path}\n`): Step => ["write", { path, text: content }];
/** One answer of the model with all of these calls. */
const answer = (...steps: Step[]) =>
  calls(...steps.flatMap(([tool, values], at) => [call(`c${at + 1}`, tool), args(values)]));
const scene = (...steps: Step[]) =>
  shop.scene([answer(...steps), says(text("Έγινε.")), says(text("Έγινε."))]);

const ONE = "Allow this once?";
const both = (count: number) => `Allow these ${count} once?`;
/** Answers whatever is asked next, for one or for several, so the screen says which it was. */
const typed = (...answers: string[]) => ({
  ...{ isTerminal: true, columns: 120, env: { ...shop.env, NO_COLOR: "1" } },
  replies: answers.map((answer) => ["once?", answer] as const),
});
const count = (screen: string, words: string) => screen.split(words).length - 1;
const isThere = (...names: string[]) => names.map((name) => existsSync(shop.inProject(name)));

interface Ended {
  readonly run_id: string;
  readonly approvals: readonly string[];
}

describe("commands of one answer that are alike", () => {
  it("are one question that shows each of them whole, and one yes with an approval for each", async () => {
    await scene(bash("touch one.txt"), bash("touch two.txt"), bash("touch 'the third.txt'"));
    const ran = await shop.cli(["run", "Κάνε τρία αρχεία", "--json"], typed("y"));
    expect(ran.exit, ran.screen).toBe(0);
    const before = ran.screen.slice(0, ran.screen.indexOf(both(3)));
    for (const command of ["touch one.txt", "touch two.txt", "touch 'the third.txt'"])
      expect(before).toContain(command);
    expect(ran.screen).not.toContain(ONE);
    expect(isThere("one.txt", "two.txt", "the third.txt")).toEqual([true, true, true]);
    const { approvals } = ran.json() as Ended;
    expect(new Set(approvals).size).toBe(3);
  });

  it("are refused together by one no", async () => {
    await scene(bash("touch one.txt"), bash("touch two.txt"));
    const ran = await shop.cli(["run", "Κάνε δύο αρχεία"], typed("n"));
    expect(count(ran.screen, "once?")).toBe(1);
    expect(isThere("one.txt", "two.txt")).toEqual([false, false]);
  });

  it.each([
    ["another program", bash("mkdir two")],
    ["another folder", bash("touch two.txt", { folder: "sub" })],
    ["a place outside of its folder", bash("touch ../two.txt")],
    ["a time of its own", bash("touch two.txt", { seconds: 5 })],
    ["more than one plain command", bash("touch two.txt; touch three.txt")],
  ])("are not alike when one has %s", async (_what, other) => {
    await scene(bash("touch one.txt"), other);
    const ran = await shop.cli(["run", "Κάνε το"], typed("y", "n"));
    expect(count(ran.screen, ONE), ran.screen).toBe(2);
    expect(isThere("one.txt", "two.txt", "two")).toEqual([true, false, false]);
  });

  it("are not asked together over a change that stands between them", async () => {
    await scene(bash("touch one.txt"), writes("between.txt"), bash("touch two.txt"));
    const ran = await shop.cli(["run", "Κάνε το"], typed("y", "n", "y"));
    expect(count(ran.screen, ONE), ran.screen).toBe(3);
    expect(isThere("one.txt", "between.txt", "two.txt")).toEqual([true, false, true]);
  });

  it("are asked about again when a call before them has changed what the yes was for", async () => {
    await scene(bash("cp a.txt b.txt"), bash("cp b.txt c.txt"));
    writeFileSync(shop.inProject("b.txt"), "παλιό\n");
    const ran = await shop.cli(["run", "Αντίγραψε"], typed("y", "n"));
    expect(count(ran.screen, "once?"), ran.screen).toBe(2);
    expect(readFileSync(shop.inProject("b.txt"), "utf8")).toBe("ένα\n");
    expect(isThere("c.txt")).toEqual([false]);
  });

  it("are one question in the interface, too", async () => {
    await scene(bash("touch one.txt"), bash("touch two.txt"));
    const at = new Opened(shop);
    open.push(at);
    await at.desk.open();
    const task = at.desk.submit("Κάνε δύο αρχεία");
    const rows = await at.asks();
    expect(rows).toContain("command: touch one.txt");
    expect(rows).toContain("command: touch two.txt");
    at.answers(true);
    await task;
    expect(isThere("one.txt", "two.txt")).toEqual([true, true]);
    expect(at.asked).toHaveLength(1);
  });
});

describe("files of one answer", () => {
  it("in one folder are one question with the lines of each, and one yes", async () => {
    await scene(writes("one.txt", "πρώτο\n"), writes("two.txt", "δεύτερο\n"));
    const ran = await shop.cli(["run", "Γράψε δύο αρχεία"], typed("y"));
    expect(ran.exit, ran.screen).toBe(0);
    const before = ran.screen.slice(0, ran.screen.indexOf(both(2)));
    expect(before).toMatch(/\+ πρώτο$/m);
    expect(before).toMatch(/\+ δεύτερο$/m);
    expect(readFileSync(shop.inProject("two.txt"), "utf8")).toBe("δεύτερο\n");
  });

  it("are two questions when they lie in two folders, or when both write the same one", async () => {
    await scene(writes("one.txt"), writes("sub/two.txt"));
    const ran = await shop.cli(["run", "Γράψε το"], typed("y", "y"));
    expect(count(ran.screen, ONE), ran.screen).toBe(2);
    expect(isThere("one.txt", "sub/two.txt")).toEqual([true, true]);
  });
});

describe("where nobody sits", () => {
  it.each([
    ["yes", ["approve", "--yes"], 2],
    ["no", ["deny"], 1],
  ])(
    "each question waits with its own code, and the calls begin when all have an answer: %s to the last",
    async (_word, [word = "", ...rest], made) => {
      await scene(bash("touch one.txt"), bash("touch two.txt"));
      const going = shop.cli(["run", "Κάνε δύο αρχεία", "--wait-minutes", "5", "--json"]);
      const waiting = async () => {
        const { questions } = await shop.at.owner.call("trust.approval_list", {});
        const own = questions.filter(({ approval }) => approval.target === shop.root);
        return own.map(({ short_code }) => short_code);
      };
      await expect.poll(waiting, { timeout: 20_000 }).toHaveLength(2);
      const [first = "", second = ""] = await waiting();
      const said = await shop.cli(["approve", first, "--yes"]);
      expect(said.exit, said.screen).toBe(0);
      expect(said.err).toContain(`the run goes on when these have an answer, too: ${second}`);
      // One of the two still waits, so nothing changes under it, however long that takes.
      await new Promise((done) => setTimeout(done, 1_500));
      expect(isThere("one.txt", "two.txt")).toEqual([false, false]);
      expect((await shop.cli([word, second, ...rest])).exit).toBe(0);
      const ran = await going;
      expect(isThere("one.txt", "two.txt").filter(Boolean)).toHaveLength(made);
      expect((ran.json() as Ended).approvals).toHaveLength(made);
    },
  );
});

it("a hook of the person looks at each call at its turn, so nothing is asked before it", async () => {
  const look = `() => ({ action: "allow", reason: "it is fine" })`;
  await hookAt(shop, { id: "looks", event: "PreToolUse", security: false }, look);
  expect((await shop.cli(["flags", "set", "hooks.enabled", "on"])).exit).toBe(0);
  try {
    await scene(bash("touch one.txt"), bash("touch two.txt"));
    const ran = await shop.cli(["run", "Κάνε το"], typed("y", "y"));
    expect(count(ran.screen, ONE), ran.screen).toBe(2);
  } finally {
    await shop.cli(["flags", "set", "hooks.enabled", "off"]);
  }
});
