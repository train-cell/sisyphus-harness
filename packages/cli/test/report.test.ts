/** `report` over the real kernel (plan §15, H12): one file for a report of a problem, shown first, without a word of the person in it. */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { codesOf, shapeOf } from "../src/doctor/shape.ts";
import { storyOf } from "../src/work/story.ts";
import { Workshop } from "./support/workshop.ts";
import { Opened } from "./tui/support/desk.ts";

/** Words that stand in the run, and may not stand in its report. */
const GOAL = "Διάβασε το ημερολόγιο της Ελένης";
const ANSWER = "Η Ελένη γράφει για τη θάλασσα.";
const SECRET_FILE = "ημερολόγιο-ελένης.txt";
const PLANTED = [GOAL, ANSWER, SECRET_FILE, "Ελέν", "ελένης", "ημερολόγιο", "replay-model", "echo"];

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

interface Report {
  readonly contents: Record<string, string>;
  readonly last_errors: { code: string; of: string; times: number }[];
  readonly run: {
    readonly state: string;
    readonly turns: { calls: { tool: string; ok: boolean; code: string | null }[] }[];
  } | null;
}
const inReport = (file: string) => JSON.parse(readFileSync(file, "utf8")) as Report;
const cleanOf = (all: string) => {
  for (const word of PLANTED) expect(all, word).not.toContain(word);
};
const folder = () => join(shop.at.home, "reports");

describe("a report of a problem", () => {
  it("can be made before any run is there, and writes nothing when nobody can say yes", async () => {
    await shop.scene([says(text("Ναι."))]);
    const said = await shop.cli(["report", "--no-servers"]);
    expect(said.exit, said.err).toBe(3);
    expect(said.err).toContain('"run": null');
    expect(existsSync(folder()) ? readdirSync(folder()) : []).toEqual([]);
  });

  it("has the shape of the run and the codes, a list of what is inside, and no word of the person, the model or a file", async () => {
    await shop.scene([
      calls(call("r", "read"), args({ path: SECRET_FILE })),
      calls(call("m", "read"), args({ path: `${SECRET_FILE}.no` })),
      says(text(ANSWER)),
    ]);
    writeFileSync(shop.inProject(SECRET_FILE), ANSWER);
    const ran = await shop.cli(["run", GOAL, "--max-turns", "2"]);
    expect(ran.exit).toBe(5);
    const said = await shop.cli(["report", "--no-servers", "--yes"]);
    expect(said.exit, said.err).toBe(0);
    const [name = ""] = readdirSync(folder());
    const file = join(folder(), name);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const report = inReport(file);
    // What it lists is what it has, in this order.
    expect(["contents", ...Object.keys(report.contents)]).toEqual(Object.keys(report));
    expect(report.run?.state).toBe("budget_exhausted");
    expect(
      report.run?.turns.map(({ calls: made }) =>
        made.map(({ tool, ok, code }) => [tool, ok, code]),
      ),
    ).toEqual([[["read", true, null]], [["read", false, "ERR_FILE_MISSING"]]]);
    expect(report.last_errors).toEqual([
      { code: "ERR_FILE_MISSING", of: "tool", times: 1 },
      { code: "turn_limit", of: "run", times: 1 },
    ]);
    cleanOf(readFileSync(file, "utf8"));
    cleanOf(`${said.out}${said.err}`);
    // Whoever reads the screen reads all of the file before it is written.
    expect(said.err).toContain(readFileSync(file, "utf8").trimEnd());
    expect(said.out).toContain("sent nowhere");
  });

  it("asks a person, takes a file and a run by name, and is never written over a file", async () => {
    mkdirSync(shop.inProject("out"), { recursive: true });
    const file = join(shop.inProject("out"), "mine.json");
    const words = ["report", "last", "--no-servers", "--to", "out/mine.json"];
    const no = await shop.cli(words, { isTerminal: true, replies: [["Write the report", "n"]] });
    expect([no.exit, existsSync(file)]).toEqual([3, false]);
    const yes = await shop.cli(words, { isTerminal: true, replies: [["Write the report", "y"]] });
    expect([yes.exit, existsSync(file)]).toEqual([0, true]);
    const again = await shop.cli([...words, "--yes"]);
    expect([again.exit, again.err.includes("is there already")]).toEqual([2, true]);
    const none = await shop.cli(["report", "0123456789ab", "--no-servers", "--yes"]);
    expect(none.exit).toBe(2);
  });

  it("is a question on the screen, with the whole report in it", async () => {
    const at = new Opened(shop);
    open.push(at);
    await at.desk.open();
    const before = readdirSync(folder()).length;
    const no = at.desk.submit("/report last");
    expect(await at.asks()).toContain("sent: nowhere");
    expect(at.question?.shown.text).toContain('"last_errors"');
    cleanOf(at.question?.shown.text ?? "");
    at.answers(false);
    await no;
    expect(readdirSync(folder())).toHaveLength(before);
    const yes = at.desk.submit("/report last");
    await at.asks();
    at.answers(true);
    await yes;
    expect(readdirSync(folder())).toHaveLength(before + 1);
    expect(at.lines.at(-1)).toContain("sent nowhere");
  });
});

describe("the shape of a run", () => {
  it("has the names of our own tools, and a tool that somebody has named is another one", async () => {
    await shop.scene([says(text("Ναι."))]);
    const ran = await shop.cli(["run", "Τι;", "--json"]);
    const { run_id } = ran.json() as { run_id: string };
    const run = await shop.at.system.call("run.get", { run_id });
    const story = await storyOf(shop.at.system, run_id);
    const made = { summary: "Ελένη", ok: true, code: null, ms: 5 };
    const [turn] = story.turns;
    if (turn === undefined) throw new Error("no turn");
    const calls = [
      { tool: "mcp__eleni__diary", ...made },
      { tool: "bash", ...made },
    ];
    const shape = shapeOf(run, { ...story, turns: [{ ...turn, calls }] });
    expect(shape.turns[0]?.calls.map(({ tool }) => tool)).toEqual(["other", "bash"]);
    expect(JSON.stringify(shape)).not.toMatch(/eleni|Ελένη/);
  });
});

describe("the codes", () => {
  it("are ours alone: any other text counts as another one, and so does the name of a tool that is not ours", () => {
    const story = {
      turns: [
        {
          ...{ number: 1, at: "", usage: null, refused: "Η Ελένη", was_shortened: false },
          retries: ["rate_limit", "http://eleni.example.com"],
          calls: [{ tool: "mcp__eleni", summary: "", ok: false, code: null, ms: 1 }],
        },
      ],
    };
    expect(codesOf([{ reason: "failed because of Eleni", story }])).toEqual([
      { code: "other", of: "answer", times: 1 },
      { code: "other", of: "request", times: 1 },
      { code: "other", of: "run", times: 1 },
      { code: "other", of: "tool", times: 1 },
      { code: "rate_limit", of: "request", times: 1 },
    ]);
  });
});
