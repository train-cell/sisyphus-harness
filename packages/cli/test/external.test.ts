/** `external`, and a part of a task that goes to a program of somebody else (plan §8.6): the real program, a real kernel, stand-ins. */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { TERMS_READ } from "@harness/orchestrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { SYSTEM_PATH } from "../src/work/sandbox-file.ts";
import {
  agreeTo,
  atTerminal,
  branchOf,
  CHECK,
  GIVEN,
  OURS,
  onBranch,
  standIns,
  verdict,
  willDo,
} from "./support/stand-ins.ts";
import { flat, runsIn, switchOn } from "./support/team.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
let programs: string;
beforeAll(async () => {
  shop = await Workshop.open();
  programs = await standIns(shop);
  await shop.scene([says(text("Ναι."))]);
  await switchOn(shop, "parallel");
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

const file = () => join(shop.at.home, "config", "external.json");
const written = () => JSON.parse(readFileSync(file(), "utf8")).workers;
const listed = async () => (await shop.cli(["external", "--json"])).json();
describe("the search path of these tests", () => {
  it("has the stand-ins and nothing else, and a command in the sandbox finds no program of these names", () => {
    expect(readdirSync(programs).sort()).toEqual(["claude", "codex"]);
    for (const name of ["claude", "codex"]) {
      expect(readFileSync(join(programs, name), "utf8")).toContain("A stand-in for");
      for (const folder of SYSTEM_PATH) expect(existsSync(join(folder, name))).toBe(false);
    }
  });
});

describe("a program of somebody else", () => {
  it("is off until its owner says yes to the notice at a terminal, and to nothing less", async () => {
    expect(await listed()).toMatchObject({
      is_on: false,
      workers: [
        { name: "claude", state: "off", program: null },
        { name: "codex", state: "off", program: null },
      ],
    });
    const env = { ...shop.env, PATH: programs };
    const alone = await shop.cli(["external", "on", "claude"], { env });
    expect([alone.exit, existsSync(file())]).toEqual([3, false]);
    expect(flat(alone)).toContain("only you can say yes to this, at a terminal");
    const yes = await shop.cli(["external", "on", "claude", "--yes"], { env });
    expect([yes.exit, existsSync(file())]).toEqual([2, false]);
    const no = await agreeTo(shop, programs, "claude", "");
    expect([no.exit, existsSync(file())]).toEqual([3, false]);
    expect(await listed()).toMatchObject({ is_on: false });
  });

  it("shows before the yes where the words go, what its maker says and what cannot work yet", async () => {
    const said = await agreeTo(shop, programs, "claude", "ναι", ["--minutes", "2"]);
    expect(said.exit, flat(said)).toBe(0);
    for (const words of [
      ...["goes to Anthropic", `said on ${TERMS_READ}, in our words`, "never reads its password"],
      ...["https://code.claude.com/docs/en/legal-and-compliance", "has no network", "2 minutes"],
      ...[join(programs, "claude"), "What it costs is not seen here"],
    ])
      expect(flat(said)).toContain(words);
    expect(statSync(file()).mode & 0o777).toBe(0o600);
    const program = join(programs, "claude");
    expect(written()).toEqual({ claude: { program, minutes: 2, agreed: TERMS_READ } });
    // The sandbox does not see it yet, and the person hears how to change that.
    expect(flat(said)).toContain("sandbox open");
    expect(await listed()).toMatchObject({ is_on: true, workers: [{ state: "blocked" }, {}] });
    expect((await shop.cli(["sandbox", "open", programs, "--yes"])).exit).toBe(0);
    expect(await listed()).toMatchObject({ workers: [{ state: "on" }, { state: "off" }] });
  });

  it("that is not there, lies in a project or has another name is refused", async () => {
    const env = { ...shop.env, PATH: programs };
    const on = (...words: string[]) => shop.cli(["external", "on", ...words], { env });
    const inside = join(import.meta.dirname, "../../orchestrator/test/external/stand-ins/claude");
    for (const [words, why] of [
      [["gemini"], 'there is no worker "gemini"'],
      [["codex", "--program", "/not/there"], "is not there"],
      [["codex", "--program", "codex"], "whole path"],
      [["codex", "--program", inside], "lies in a project"],
      [["codex", "--minutes", "90"], "from 1 to 60"],
    ] as const) {
      const said = await on(...words);
      expect([said.exit, flat(said)]).toEqual([2, expect.stringContaining(why)]);
    }
    const nowhere = await shop.cli(["external", "on", "codex"]);
    expect([nowhere.exit, flat(nowhere)]).toEqual([2, expect.stringContaining("finds no program")]);
  });
});

describe("a part that goes to it", () => {
  it("comes back as a diff, passes our check and our review, and is on the branch of the task", async () => {
    const server = await shop.scene([...OURS, verdict()]);
    willDo(shop, 'mkdir -p one; echo καλό > one/x.txt; says="Το έγραψα."');
    const ran = await shop.cli(["run", "Δύο φάκελοι", ...GIVEN, ...CHECK], atTerminal());
    expect(ran.exit, ran.screen).toBe(0);
    expect([onBranch(shop, "one/x.txt"), onBranch(shop, "two/x.txt")]).toEqual([
      "καλό\n",
      "good\n",
    ]);
    // Nobody has touched the folder of the person.
    expect(existsSync(shop.inProject("one"))).toBe(false);
    expect(shop.git("status", "--porcelain")).toBe("");
    expect(server.player.requests.map(({ matched }) => matched)).toEqual([true, true, true]);
    const seen = flat(ran);
    for (const words of [
      ...["What it reads of the project goes to Anthropic", "has no network"],
      ...["part-1 is done, and its work is taken", "claude has ended with exit code 0"],
      "an agent of ours reads part-1, because it came from outside",
      "It says: 1,050 tokens read, 40 tokens written, $0.0123. Nobody has checked that",
      // Its numbers are in no sum of ours.
      "tokens unknown · cost unknown",
    ])
      expect(seen).toContain(words);
  });

  it("has a run of its own below the task, with the rights for commands and nothing else", async () => {
    const [task, ...below] = await runsIn(shop);
    expect(task).toMatchObject({ state: "succeeded", parent_run_id: null });
    expect(new Set(below.map((one) => one.parent_run_id))).toEqual(new Set([task?.run_id]));
    const contracts = await Promise.all(
      below.map(async ({ run_id }) => (await shop.at.system.call("run.get", { run_id })).contract),
    );
    const mine = contracts.filter(({ privacy }) =>
      privacy.allowed_providers.includes("external-claude"),
    );
    const own = mine.find(({ tool_classes }) => tool_classes.length === 1);
    expect(own).toMatchObject({
      ...{ tool_classes: ["shell"], editable_scope: ["one"] },
      privacy: { local_only: false, allowed_providers: ["external-claude"] },
    });
    expect(own?.project.root).toContain("-part-1-1");
  });

  it("can be looked at afterwards: what was started, how it ended, and what is only its word", async () => {
    const [task, ...below] = await runsIn(shop);
    const whole = flat(await shop.cli(["inspect", task?.run_id ?? ""]));
    expect(whole).toContain("✓ a look at part-1");
    const stories = await Promise.all(
      below.map(async ({ run_id }) => flat(await shop.cli(["inspect", run_id]))),
    );
    const mine = stories.find((one) => one.includes("A program of somebody else")) ?? "";
    expect(mine).toContain(`claude, started from ${join(programs, "claude")}`);
    expect(mine).toContain("- one/x.txt");
    expect(mine).toMatch(/what it has written: \d+ bytes, evidence:\/\/[0-9a-f]{64}/);
    expect(mine).not.toContain("$0.00");
    const costs = (await shop.cli(["costs", "--json"])).json() as {
      report: { all: { usd: unknown } };
    };
    expect(JSON.stringify(costs.report)).not.toContain('"usd":0,');
  });

  it("opens the way for that program only: the conversation goes to no other place by itself", async () => {
    const [task] = await runsIn(shop);
    const privacyOf = async (run_id = "") =>
      (await shop.at.system.call("run.get", { run_id })).contract.privacy;
    expect(await privacyOf(task?.run_id)).toMatchObject({ local_only: false });
    // Since then the owner lets tasks go to a model far away. This conversation was here, and one part of it went to one program.
    const { url } = await shop.modelSays([says(text("Δύο αρχεία."))]);
    const size = { context_window: 128_000, max_output_tokens: 4_096 };
    const price = {
      ...{ input_per_mtok: 1, cached_input_per_mtok: 0.1, output_per_mtok: 5 },
      as_of: "2026-12-01",
    };
    const far = { id: "far", dialect: "openai", base_url: "https://models.example/v1" };
    const here = { id: "replay", dialect: "openai", base_url: `${url}/v1` };
    shop.models({
      default: "replay/replay-model",
      providers: [
        { ...here, models: [{ id: "replay-model", ...size }] },
        { ...far, secret: "far", models: [{ id: "big", ...size, price }] },
      ],
      routing: { local_only: false, models: ["replay/replay-model", "far/big"] },
    });
    const ran = await shop.cli(["run", "Πόσα έγιναν;", "--session", task?.session_id ?? ""]);
    expect(ran.exit, flat(ran)).toBe(0);
    const next = (await runsIn(shop)).at(-1);
    expect(next?.session_id).toBe(task?.session_id);
    expect(await privacyOf(next?.run_id)).toMatchObject({ local_only: true });
  });

  it("works in the usual mode too, in which every change is asked about", async () => {
    await shop.scene([...OURS, verdict()]);
    willDo(shop, "mkdir -p one; echo καλό > one/x.txt");
    const words = GIVEN.filter((word) => word !== "-m" && word !== "accept-edits");
    const ran = await shop.cli(["run", "Δύο φάκελοι", ...words, ...CHECK], atTerminal());
    expect(ran.exit, ran.screen).toBe(0);
    expect([onBranch(shop, "one/x.txt"), onBranch(shop, "two/x.txt")]).toEqual([
      "καλό\n",
      "good\n",
    ]);
    expect(flat(ran)).toContain("claude has ended with exit code 0");
  });

  it("is the same with the other program, which is talked to while it works", async () => {
    await agreeTo(shop, programs, "codex");
    await shop.scene([...OURS, verdict()]);
    willDo(shop, 'mkdir -p one; echo καλό > one/x.txt; says="Written."');
    const words = GIVEN.map((word) => (word === "part-1=claude" ? "part-1=codex" : word));
    const ran = await shop.cli(["run", "Two folders", ...words, ...CHECK], atTerminal());
    expect(ran.exit, ran.screen).toBe(0);
    expect(onBranch(shop, "one/x.txt")).toBe("καλό\n");
    expect(flat(ran)).toContain("goes to OpenAI");
    expect(flat(ran)).toContain("> Written.");
  });
});

describe("a part is not given away", () => {
  const refused = async (words: readonly string[]) => {
    const before = (await runsIn(shop)).length;
    const said = await shop.cli(["run", "Δύο φάκελοι", ...words], atTerminal());
    // Nothing has begun: no run, no copy, no branch.
    expect((await runsIn(shop)).length).toBe(before);
    expect(branchOf(shop)).toBe("");
    return [said.exit, flat(said)];
  };

  it("when no command can say whether the work is good, or when nothing may leave this computer", async () => {
    await shop.scene([says(text("Nobody should have asked me."))]);
    expect(await refused(GIVEN)).toEqual([2, expect.stringContaining("Name one with --check")]);
    expect(await refused([...GIVEN, ...CHECK, "--local-only"])).toEqual([
      2,
      expect.stringContaining("this work stays here"),
    ]);
  });

  it("when nobody has named the part, or there is no worker of that name", async () => {
    for (const [words, why] of [
      [["--give", "part-1=claude"], "needs parts"],
      [["--single", "--give", "part-1=claude"], "needs parts"],
      [[...GIVEN, "--give", "part-9=claude"], 'there is no "part-9"'],
      [[...GIVEN, "--give", "part-2=gemini"], "The names are claude and codex"],
    ] as const)
      expect(await refused([...words, ...CHECK])).toEqual([2, expect.stringContaining(why)]);
  });

  it("when its owner has switched it off, or all of them with the flag, or has not read the notice of today", async () => {
    await shop.cli(["flags", "set", "orchestration.external", "off"]);
    expect(await refused([...GIVEN, ...CHECK])).toEqual([
      2,
      expect.stringContaining("orchestration.external is switched off"),
    ]);
    await switchOn(shop, "external");
    const before = readFileSync(file(), "utf8");
    writeFileSync(file(), before.replaceAll(TERMS_READ, "2026-01-01"), { mode: 0o600 });
    expect(await refused([...GIVEN, ...CHECK])).toEqual([
      2,
      expect.stringContaining("the notice about claude is another one"),
    ]);
    expect(await listed()).toMatchObject({ workers: [{ state: "blocked" }, {}] });
    writeFileSync(file(), before, { mode: 0o600 });
    expect((await shop.cli(["external", "off", "claude"])).exit).toBe(0);
    expect(await refused([...GIVEN, ...CHECK])).toEqual([
      2,
      expect.stringContaining("it is not switched on here"),
    ]);
    expect(Object.keys(written())).toEqual(["codex"]);
  });
});
