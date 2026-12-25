/** One arm of an experiment, alone (plan §11.6): the program itself with a played model, its account, and nothing left behind. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { args, call, calls, says, text } from "../../../runtime/test/support/replay.ts";
import { MEASURED_FLAGS, switchesId } from "../../src/parts/switches.ts";
import { attempt, experiments, folder, leftBy, removeFolders, runArm } from "./support.ts";

afterEach(removeFolders);

const at = (when: object, turn: object) => ({ ...turn, when });
const GREEK = 'Διόρθωσε το src/λείπει.py ώστε να τυπώνει "γεια".';
const ENGLISH = "Write the word done into notes.txt";

describe("an arm", () => {
  it("runs the program itself, and gives what the Arena reads and an account", async () => {
    const write = calls(call("c1", "write"), args({ path: "notes.txt", text: "done\n" }));
    const here = experiments({
      prompt: ENGLISH,
      turns: { played: [at({ turn: 1 }, write), at({ turn: 2 }, says(text('Done.\n{"ok":1}')))] },
      arms: { baseline: {} },
      task: { checks: ["grep done notes.txt"] },
    });
    const place = attempt({ "README.md": "x\n" });
    const done = await runArm({ here, arm: "baseline", prompt: ENGLISH, at: place });
    expect([done.exit, done.err.split("\n").filter((line) => line.startsWith("arm:"))]).toEqual([
      0,
      [],
    ]);
    expect(done.lines.map((line) => Object.keys(line))).toEqual([
      ["usage"],
      ["usage"],
      ["final_text"],
    ]);
    expect(done.lines.at(-1)).toEqual({ final_text: 'Done.\n{"ok":1}' });
    expect(readFileSync(join(place.work, "notes.txt"), "utf8")).toBe("done\n");
    const { account } = done;
    expect(account).toMatchObject({
      ...{ format: "account/1", experiment: "e1", arm: "baseline", task: "t" },
      ...{ state: "succeeded", exit: 0, turns: 2, repeated: 0, helpers: 0, unrecorded: 0 },
      tools: [{ tool: "write", is_inside: false, ok: true }],
      checks: { passed: 1, failed: 0, missing: 0 },
    });
    // The account counts the same tokens as the lines for the Arena.
    const usages = done.lines.flatMap(({ usage }) =>
      usage === undefined ? [] : [usage as { prompt_tokens: number; completion_tokens: number }],
    );
    const { fresh_tokens = 0, cached_tokens = 0, output_tokens } = account?.models.played ?? {};
    const sum = (values: number[]) => values.reduce((all, one) => all + one, 0);
    expect(fresh_tokens + cached_tokens).toBe(sum(usages.map((one) => one.prompt_tokens)));
    expect(output_tokens).toBe(sum(usages.map((one) => one.completion_tokens)));
    // The time of the program and the time of the experiment are two numbers.
    expect(account?.program_ms).toBeGreaterThan(0);
    expect(account?.begin_ms).toBeGreaterThan(0);
    expect(account?.end_ms).toBeGreaterThan(0);
    expect(leftBy(place)).toEqual([]);
  });

  it("switches on what belongs to it, and the same recording answers both arms", async () => {
    const question = says(text('Ποιο αρχείο εννοείς;\n{"status":"question"}'));
    const here = experiments({
      prompt: GREEK,
      turns: {
        played: [
          at({ contains: "Input check" }, question),
          at({ turn: 1 }, calls(call("c1", "read"), args({ path: "src/λείπει.py" }))),
          at({ turn: 2 }, question),
        ],
      },
      arms: { baseline: {}, checked: { flags: ["runtime.input_check"] } },
      task: { checks: ["test -f README.md"] },
    });
    const run = (arm: string) =>
      runArm({ here, arm, prompt: GREEK, at: attempt({ "README.md": "x\n" }) });
    const [plain, checked] = [await run("baseline"), await run("checked")];
    expect([plain.exit, checked.exit]).toEqual([0, 0]);
    expect([plain.account?.turns, checked.account?.turns]).toEqual([2, 1]);
    expect(plain.account?.tools).toMatchObject([{ tool: "read", ok: false }]);
    expect(checked.account?.tools).toEqual([]);
    expect(plain.lines.at(-1)).toEqual(checked.lines.at(-1));
  });

  it("works with the parts that it is given, and says which switches changed something", async () => {
    const turns = { played: [says(text("Το διάβασα."))] };
    const here = experiments({ prompt: GREEK, turns, arms: { baseline: {} } });
    const run = async (on: readonly string[] | null) => {
      const parts = folder("parts-");
      const switches = [...MEASURED_FLAGS].map((id) => ({
        flag_id: id,
        is_on: on?.includes(id) ?? false,
      }));
      mkdirSync(join(parts, switchesId("played")));
      writeFileSync(
        join(parts, switchesId("played"), "flags.json"),
        JSON.stringify({ model_id: "played", switches }),
      );
      const at = attempt({ "README.md": "x\n" });
      const given = on === null ? {} : { parts };
      const done = await runArm({ here, arm: "baseline", prompt: GREEK, at, ...given });
      expect(done.exit, done.err).toBe(0);
      return done.account;
    };
    const [none, off, on] = [
      await run(null),
      await run([]),
      // The second one has nothing to do in this task, so it has changed nothing.
      await run(["tools.deferral", "context.read_cache"]),
    ];
    expect([none?.used, off?.used]).toEqual([
      { model_id: "played", flags: [] },
      { model_id: "played", flags: [] },
    ]);
    expect(on?.used).toEqual({
      model_id: "played",
      flags: [{ flag_id: "tools.deferral", times: 1 }],
    });
    expect(on?.offered.length).toBeLessThan(off?.offered.length ?? 0);
  });

  it("gives the same tokens when it is run again", async () => {
    const here = experiments({
      prompt: GREEK,
      turns: {
        played: [
          at({ turn: 1 }, calls(call("c1", "bash"), args({ command: "ls" }))),
          at({ turn: 2 }, says(text("Δεν υπάρχει."))),
        ],
      },
      arms: { baseline: {} },
      task: { checks: ["test -f README.md"] },
    });
    const run = async () => {
      const at = attempt({ "README.md": "x\n" });
      return (await runArm({ here, arm: "baseline", prompt: GREEK, at })).account?.models;
    };
    const first = await run();
    expect(first?.played?.requests).toBe(2);
    expect(await run()).toEqual(first);
  });
});

describe("an arm that cannot do its work", () => {
  const plain = { prompt: ENGLISH, arms: { baseline: {} }, turns: { played: [says(text("x"))] } };

  it.each([
    ["ERR_RECORDING_MISSING", "a task without a recording", { prompt: "Κάτι άλλο" }],
    ["ERR_ARM_USAGE", "an arm that the experiment does not have", { arm: "other" }],
    ["ERR_ARM_USAGE", "an experiment that is not there", { experiment: "e9" }],
    ["ERR_ARM_USAGE", "a name that is a path", { experiment: "../e1" }],
  ])("says %s for %s, and starts nothing", async (code, _what, more) => {
    const place = attempt({ "README.md": "x\n" });
    const here = experiments(plain);
    const done = await runArm({ here, arm: "baseline", prompt: ENGLISH, at: place, ...more });
    expect([done.exit, done.lines]).toEqual([1, []]);
    expect(done.err).toContain(`arm: ${code}`);
    expect(existsSync(join(place.env.APP_HOME ?? "", "state"))).toBe(false);
    expect(leftBy(place)).toEqual([]);
  });

  it("gives no result when the program asks something that the recording does not know", async () => {
    const here = experiments({
      ...plain,
      turns: { played: [at({ contains: "nobody says this" }, says(text("made up")))] },
      task: { checks: ["test -f README.md"] },
    });
    const place = attempt({ "README.md": "x\n" });
    const done = await runArm({ here, arm: "baseline", prompt: ENGLISH, at: place });
    expect([done.exit, done.lines]).toEqual([1, []]);
    expect(done.err).toContain("arm: ERR_RECORDING_GAP");
    expect(done.account?.unrecorded).toBe(1);
  });

  it.each([
    ["a flag that the program does not have", { flags: ["runtime.nothing"] }, {}],
    ["a speed that is only half there", {}, { pace: { answer_ms: 100, at_once: 2, slower: 0 } }],
    ["no place at the model", {}, { pace: { answer_ms: 1, token_ms: 0, at_once: 0, slower: 0 } }],
  ])("refuses %s", async (_, setup, played) => {
    const here = experiments({ ...plain, arms: { baseline: setup }, played });
    const place = attempt({ "README.md": "x\n" });
    const done = await runArm({ here, arm: "baseline", prompt: ENGLISH, at: place });
    expect(done.err).toContain("arm: ERR_SETTINGS_INVALID");
    expect([done.exit, done.lines, leftBy(place)]).toEqual([1, [], []]);
  });

  it("ends its kernel, its server and the program when it is stopped halfway", async () => {
    const slow = says({ type: "text", text: "late", delay_ms: 600_000 });
    const here = experiments({ ...plain, turns: { played: [slow] } });
    const place = attempt({ "README.md": "x\n" });
    // Its model never answers in time, so whatever it does at this moment, it is not finished.
    const isAtWork = () => existsSync(join(place.env.APP_HOME ?? "", "run", "kernel.sock"));
    const began = Date.now();
    const stopWhen = () => isAtWork() && Date.now() - began > 4_000;
    const done = await runArm({ here, arm: "baseline", prompt: ENGLISH, at: place, stopWhen });
    expect([done.exit, done.lines]).toEqual([143, []]);
    expect(leftBy(place)).toEqual([]);
  });
});
