/** Somebody else looks at a finished change where the plan asks for it (plan §8.3), with the real program and a real kernel. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { flat, runsIn, switchOff, switchOn } from "./support/team.ts";
import { down, many, twoModels, UNASKED } from "./support/two-models.ts";
import { edits, Workshop, writes } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Ναι."))]);
  await switchOn(shop, "critic");
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

const EDITS = ["--mode", "accept-edits"];
const changes = (path: string) => [writes(path, "νέο\n"), says(text("Το έγραψα."))];
const verdict = (words: object) => says(text(`Το διάβασα.\n${JSON.stringify(words)}`));

describe("a second look", () => {
  it("comes from the planner, in a conversation of its own, and the person reads what it has found", async () => {
    const { small, large } = await twoModels(shop, changes("api/x.txt"), [
      verdict({ verdict: "repair", findings: ["api/x.txt:1 λέει μόνο νέο"] }),
    ]);
    const ran = await shop.cli(["run", "Γράψε κάτι", ...EDITS, "--check", "test -f api/x.txt"]);
    // The checks have decided. A second opinion takes nothing back.
    expect(ran.exit, flat(ran)).toBe(0);
    expect(flat(ran)).toContain("because it touches what others rely on");
    expect(flat(ran)).toContain("somebody else has looked at the change and found this:");
    expect(flat(ran)).toContain("- api/x.txt:1 λέει μόνο νέο");
    expect([small.player.requests.length, large.player.requests.length]).toEqual([2, 1]);
    const asked = large.player.requests[0]?.request.messages.map(({ text: said }) => said) ?? [];
    expect(asked.join("\n")).toContain("api/x.txt");
    expect(asked.join("\n")).not.toContain("Το έγραψα.");
    const [task, look] = await runsIn(shop);
    expect(look).toMatchObject({ parent_run_id: task?.run_id, state: "succeeded" });
    expect((await shop.cli(["inspect", "last"])).out).toContain(`run ${task?.run_id}`);
  });

  it("is in the JSON of the command, and says so when nothing is wrong", async () => {
    await twoModels(shop, changes("api/x.txt"), [verdict({ verdict: "good", findings: [] })]);
    const ran = await shop.cli(["run", "Γράψε κάτι", ...EDITS, "--json"]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(ran.json()).toMatchObject({
      second_look: {
        is_good: true,
        findings: [],
        problem: null,
        reasons: ["it touches what others rely on", "no test covers it"],
      },
    });
  });

  it("that nobody can take says so, and the task stays what it is", async () => {
    for (const [answers, why] of [
      [many(down(), 8), "provider"],
      [[says(text("Μου αρέσει."))], "its answer had no verdict that can be read"],
    ] as const) {
      await twoModels(shop, changes("api/x.txt"), [...answers]);
      const ran = await shop.cli(["run", "Γράψε κάτι", ...EDITS]);
      expect(ran.exit, flat(ran)).toBe(0);
      expect(flat(ran)).toContain("nobody has judged the change:");
      expect(flat(ran)).toContain(why);
    }
  });

  it.each<[string, readonly string[], readonly unknown[]]>([
    ["a small change that a test covers", ["--check", "test -f x.txt"], changes("x.txt")],
    ["a run that has changed nothing", [], [says(text("Όλα καλά."))]],
    [
      "a task whose check has failed",
      ["--check", "false"],
      [...changes("api/x.txt"), ...many(says(text("Έτσι.")), 4)],
    ],
  ])("is not asked for after %s", async (_what, words, turns) => {
    const { large } = await twoModels(shop, [...turns], UNASKED);
    await shop.cli(["run", "Γράψε κάτι", ...EDITS, ...words]);
    expect(large.player.requests).toHaveLength(0);
  });

  it("is not asked for after a question in the same conversation, and is told only what the next task has changed itself", async () => {
    await twoModels(
      shop,
      [
        ...changes("api/x.txt"),
        says(text("Μία γραμμή.")),
        ...[edits("api/x.txt", "νέο\n", "νέο\nκι άλλο\n", "c2"), says(text("Πρόσθεσα."))],
      ],
      many(verdict({ verdict: "good", findings: [] }), 2),
    );
    const first = await shop.cli(["run", "Γράψε κάτι", ...EDITS, "--json"]);
    expect(first.json()).toMatchObject({ second_look: { is_good: true } });
    const question = await shop.cli(["run", "Τι έχει;", "--continue", "--json"]);
    expect(question.exit, flat(question)).toBe(0);
    expect(question.json()).not.toHaveProperty("second_look");
    const next = await shop.cli(["run", "Πρόσθεσε κάτι", "--continue", "--json"]);
    expect(next.json()).toMatchObject({ second_look: { is_good: true } });
    const { second_look } = next.json() as { second_look: { run_id: string } };
    const { contract } = await shop.at.system.call("run.get", { run_id: second_look.run_id });
    expect(contract.goal).toContain("+κι άλλο");
    expect(contract.goal).not.toContain("+νέο");
  });

  it("is not asked for while the flag is off", async () => {
    await switchOff(shop, "critic");
    const { large } = await twoModels(shop, changes("api/x.txt"), UNASKED);
    const ran = await shop.cli(["run", "Γράψε κάτι", ...EDITS]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(large.player.requests).toHaveLength(0);
    await switchOn(shop, "critic");
  });

  it("that could not begin leaves no open run, which would keep every rewind of the project away", async () => {
    // The person takes the model out of the file while it works, so nobody is there who could look.
    const sleep = async () => shop.models({ default: "other/model", providers: [] });
    await shop.scene([writes("api/x.txt", "νέο\n"), says(text("Το έγραψα.", 1))], { sleep });
    const ran = await shop.cli(["run", "Γράψε κάτι", ...EDITS]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(flat(ran)).toContain("nobody has judged the change:");
    const [task, look] = (await runsIn(shop)).slice(-2);
    expect(look).toMatchObject({ parent_run_id: task?.run_id, state: "cancelled" });
    const { runs } = await shop.at.system.call("run.list", { open: true });
    expect(runs).toEqual([]);
  });

  it("comes after every change of a task that has to be thorough, also without the flag", async () => {
    await switchOff(shop, "critic");
    const words = ["run", "Γράψε κάτι", ...EDITS, "--check", "test -f x.txt"];
    const good = verdict({ verdict: "good", findings: [] });
    const { large } = await twoModels(shop, changes("x.txt"), [good]);
    const ran = await shop.cli([...words, "--prefer", "thorough"]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(flat(ran)).toContain("because you want this one to be thorough");
    expect(large.player.requests).toHaveLength(1);
    const nothing = await twoModels(shop, [says(text("Όλα καλά."))], UNASKED);
    await shop.cli(["run", "Κοίτα", ...EDITS, "--prefer", "thorough"]);
    expect(nothing.large.player.requests).toHaveLength(0);
    await switchOn(shop, "critic");
  });
});
