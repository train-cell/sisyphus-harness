/**
 * A question about the change of a file, as a person meets it (findings H2 and H-5 of the audit, D240): the lines stand there for every form in which a
 * model can write an edit, in `run` and in `tui`, and another terminal can answer. The real program, kernel and files; the replay server stands in
 * for the model.
 */
import { existsSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { BRAND } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { cutOff } from "./support/cut-off.ts";
import { hookAt } from "./support/guards.ts";
import { measured } from "./support/profile.ts";
import { Workshop, writes } from "./support/workshop.ts";
import { Opened } from "./tui/support/desk.ts";

const TEXT = "ένα\nδύο\nτρία\n";
const AFTER = "ένα\n2\nτρία\n";
const edits = (values: object) => calls(call("e1", "edit"), args({ path: "c.txt", ...values }));
/** Each form that the profile of a model can name, and `write`. */
const FORMS = [
  ["anchored", edits({ edits: [{ old: "δύο", text: "2" }] })],
  ["replace", edits({ edits: [{ old: "δύο", text: "2" }] })],
  ["patch", edits({ patch: "@@ -1,3 +1,3 @@\n ένα\n-δύο\n+2\n τρία\n" })],
] as const;
const LINES = [" ένα", "-δύο", "+2", " τρία"];
const QUESTION = "Allow this once?";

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

const at = (name: string) => shop.inProject(name);
const file = (name = "c.txt") => readFileSync(at(name), "utf8");
const many = (count: number) =>
  Array.from({ length: count }, (_, at) => `γραμμή ${at + 1}\n`).join("");
const typed = (...answers: string[]) => ({
  ...{ isTerminal: true, columns: 120, env: { ...shop.env, NO_COLOR: "1" } },
  replies: answers.map((answer) => [QUESTION, answer] as const),
});

/** The model with this form of `edit`, and what it does. */
async function sceneOf(format: (typeof FORMS)[number][0], turn: unknown) {
  await shop.scene([says(text("Γεια.")), turn, says(text("Έγινε."))]);
  writeFileSync(at("c.txt"), TEXT);
  // Nobody has a profile before the model has a name.
  expect((await shop.cli(["run", "Γεια"])).exit).toBe(0);
  await measured(shop, { edit_format: format });
}

describe.each(FORMS)("an edit in the form %s", (format, turn) => {
  it("shows in `run` the line that goes and the one that comes, before the answer", async () => {
    await sceneOf(format, turn);
    const ran = await shop.cli(["run", "Κάνε το δύο αριθμό"], typed("y"));
    expect(ran.exit, ran.screen).toBe(0);
    const before = ran.screen.slice(0, ran.screen.indexOf(QUESTION));
    expect(before).toMatch(/^[0-9A-F-]+ {2}file change$/m);
    expect(before).toMatch(/^ *c\.txt {2}changed {2}\+1 −1$/m);
    expect(before).toMatch(/^ *2 - δύο$/m);
    expect(before).toMatch(/^ *2 \+ 2$/m);
    expect(file()).toBe(AFTER);
  });

  it("shows in `tui` the same lines", async () => {
    await sceneOf(format, turn);
    const at = new Opened(shop);
    open.push(at);
    await at.desk.open();
    const task = at.desk.submit("Κάνε το δύο αριθμό");
    expect(await at.asks()).toContain("what: edit c.txt");
    const { change, others } = at.asked[0] ?? {};
    expect(change).toMatchObject({ path: "c.txt", how: "changed", added: 1, removed: 1 });
    expect(change?.lines.map(({ sign, text }) => sign + text)).toEqual(LINES);
    expect(others).toEqual([]);
    at.answers(true);
    await task;
    expect(file()).toBe(AFTER);
  });
});

it("a long change shows its first lines, how many more there are, and all of them on demand", async () => {
  await shop.scene([writes("long.txt", many(60)), says(text("Εντάξει."))]);
  const ran = await shop.cli(["run", "Γράψε πολλά"], typed("l", "n"));
  const [first = "", second = ""] = ran.screen.split(QUESTION);
  expect(first).toContain("+60 −0");
  expect(first).toContain("γραμμή 40\n");
  expect(first).not.toContain("γραμμή 41\n");
  expect(first).toContain("… and 20 more lines");
  expect(first).toContain("l shows every line");
  expect(second).toContain("γραμμή 60\n");
  expect(existsSync(at("long.txt"))).toBe(false);
});

it("another terminal reads every line and allows it, and the run that waited goes on", async () => {
  await shop.scene([writes("long.txt", many(60)), says(text("Έγινε."))]);
  const going = shop.cli(["run", "Γράψε πολλά", "--wait-minutes", "5"]);
  const code = await shop.questionCode();
  const seen = await shop.cli(["approve", code], typed("y"));
  expect(seen.exit, seen.screen).toBe(0);
  expect(seen.screen).toContain('Change in "');
  expect(seen.screen).toContain("γραμμή 60\n");
  const ran = await going;
  expect(ran.exit, ran.err).toBe(0);
  expect(ran.err).toContain(`it waits for you: ${BRAND.command} approve ${code}`);
  expect(file("long.txt")).toBe(many(60));
});

it("a yes is worth nothing when the person has changed the file meanwhile", async () => {
  await shop.scene([edits({ edits: [{ old: "δύο", text: "2" }] }), says(text("Άλλαξε."))]);
  writeFileSync(at("c.txt"), TEXT);
  const going = shop.cli(["run", "Κάνε το δύο αριθμό", "--wait-minutes", "5"]);
  const code = await shop.questionCode();
  writeFileSync(at("c.txt"), "του ανθρώπου\n");
  const said = await shop.cli(["approve", code, "--yes"]);
  await going;
  expect(file()).toBe("του ανθρώπου\n");
  expect(said.screen).toContain("c.txt");
});

const change = (to: string) => edits({ edits: [{ old: "δύο", text: to }] });

it.each([
  ["a link to another file with the same words", () => symlinkSync("other.txt", at("c.txt"))],
  ["nothing at all", () => undefined],
])("a yes writes nothing when the file has become %s", async (_what, instead) => {
  await shop.scene([change("2"), says(text("Εντάξει."))]);
  for (const name of ["c.txt", "other.txt"]) writeFileSync(at(name), TEXT);
  const going = shop.cli(["run", "Κάνε το δύο αριθμό", "--wait-minutes", "5"]);
  const code = await shop.questionCode();
  rmSync(at("c.txt"));
  instead();
  const isThere = existsSync(at("c.txt"));
  expect((await shop.cli(["approve", code, "--yes"])).exit).toBe(0);
  expect((await going).screen).toContain("ERR_APPROVAL_DRIFT");
  expect([file("other.txt"), existsSync(at("c.txt"))]).toEqual([TEXT, isThere]);
});

it("of two yeses to one file the second writes nothing over the first change", async () => {
  await shop.scene([change("πρώτο"), change("δεύτερο"), ...[says(text("α")), says(text("β"))]]);
  writeFileSync(at("c.txt"), TEXT);
  const run = (goal: string) => shop.cli(["run", goal, "--wait-minutes", "5"]);
  const one = run("Κάνε το δύο πρώτο");
  const first = await shop.questionCode();
  const other = run("Κάνε το δύο δεύτερο");
  const second = async () => {
    const { questions } = await shop.at.owner.call("trust.approval_list", {});
    return questions.find(({ short_code }) => short_code !== first)?.short_code;
  };
  await expect.poll(second, { timeout: 60_000 }).toBeDefined();
  const code = (await second()) ?? "";
  expect((await shop.cli(["approve", first, "--yes"])).exit).toBe(0);
  await one;
  expect((await shop.cli(["approve", code, "--yes"])).exit).toBe(0);
  expect((await other).screen).toContain("ERR_APPROVAL_DRIFT");
  expect(file()).toBe("ένα\nπρώτο\nτρία\n");
});

it("a yes to a run whose program was killed counts when it goes on, for this change and once", async () => {
  await shop.scene([change("2"), change("2"), says(text("Έγινε."))]);
  writeFileSync(at("c.txt"), TEXT);
  let code = "";
  const id = await cutOff(shop, "Κάνε το δύο αριθμό", async () => {
    code = await shop.questionCode();
  });
  expect((await shop.cli(["approve", code, "--yes"])).exit).toBe(0);
  expect(file()).toBe(TEXT);
  const gone = await shop.cli(["resume", id]);
  expect(gone.exit, gone.screen).toBe(0);
  expect(gone.screen).toContain("1 approval used");
  expect(file()).toBe(AFTER);
  expect((await shop.cli(["approve", code, "--yes"])).exit).toBe(2);
});

it("is said in Greek to whoever reads Greek", async () => {
  await shop.scene([writes("long.txt", many(60)), says(text("Εντάξει."))]);
  const asked = typed("λ", "ν");
  const env = { ...asked.env, LANG: "el_GR.UTF-8" };
  const ran = await shop.cli(["run", "Γράψε πολλά"], { ...asked, env });
  expect(ran.screen).toContain("νέο  +60 −0");
  expect(ran.screen).toContain("… και 20 γραμμές ακόμα");
  expect(ran.screen).toContain("δείχνει όλες τις γραμμές");
  expect(ran.screen).toContain("γραμμή 60\n");
  expect(file("long.txt")).toBe(many(60));
});

it("shows no line of a file that may hold keys, and says why", async () => {
  await shop.scene([writes(".npmrc", "registry=παλιό\n"), says(text("Εντάξει."))]);
  const ran = await shop.cli(["run", "Γράψε το .npmrc"], typed("n"));
  expect(ran.screen).not.toContain("παλιό");
  expect(ran.screen).toContain("it may hold keys, so it is not shown");
});

it("a hook that asks shows the lines, too, where the mode of the run would ask nobody", async () => {
  const answer = `({ path }) => path === "c.txt" ? { action: "ask", reason: "I read each one" } : { action: "allow", reason: "" }`;
  await hookAt(shop, { id: "reads", event: "PreToolUse", security: false }, answer);
  expect((await shop.cli(["flags", "set", "hooks.enabled", "on"])).exit).toBe(0);
  try {
    await shop.scene([edits({ edits: [{ old: "δύο", text: "2" }] }), says(text("Εντάξει."))]);
    writeFileSync(at("c.txt"), TEXT);
    const ran = await shop.cli(["run", "Κάνε το", "--mode", "accept-edits"], typed("n"));
    expect(ran.screen).toContain("I read each one");
    expect(ran.screen).toMatch(/^ *2 - δύο$/m);
    expect(ran.screen).toMatch(/^ *2 \+ 2$/m);
    expect(file()).toBe(TEXT);
  } finally {
    await shop.cli(["flags", "set", "hooks.enabled", "off"]);
  }
});
