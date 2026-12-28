/** `! COMMAND` in the terminal (M1.9): the command of the person runs in the conversation at once and what it printed is shown, `!!` says that the
 * model does not hear of it, the rules put it to the person in the mode ask, Esc stops a command that runs, and a line that cannot run says why.
 * The real kernel and sandbox; a desk without a screen. */
import { existsSync, writeFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { OwnerRules } from "../../../tools/test/support/rules.ts";
import { bash, Workshop } from "../support/workshop.ts";
import { Opened, until } from "./support/desk.ts";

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

/**
 * A conversation with one finished task in the given mode, a program that prints, and a program that writes a file and then waits. The rules
 * allow both programs. Nothing waits for a person, unless the mode is `ask`, where the rules put every command to the person.
 */
async function conversation(mode: "accept-edits" | "ask" = "accept-edits"): Promise<Opened> {
  await shop.scene([says(text("Έγινε."))]);
  writeFileSync(shop.inProject("say.pl"), "$| = 1;\nprint qq(hallo\\n);\n");
  writeFileSync(
    shop.inProject("wait.pl"),
    '$| = 1;\nopen(my $f, ">", "started.txt") or die;\nclose($f);\nsleep 30;\n',
  );
  new OwnerRules(shop.at.home)
    .command("allow", ["perl", "say.pl"])
    .command("allow", ["perl", "wait.pl"]);
  const at = new Opened(shop);
  open.push(at);
  await at.desk.open();
  await at.desk.submit(`/mode ${mode}`);
  await at.desk.submit("Γράψε κάτι");
  return at;
}

const goals = (at: Opened): string[] => at.lines.filter((line) => line.startsWith("goal:"));

describe("a command of the person in the terminal", () => {
  it("runs at once in the conversation, shows what it printed, and starts no task", async () => {
    const at = await conversation();
    const before = goals(at).length;
    await at.desk.submit("! perl say.pl");
    expect(at.desk.task).toBeNull();
    expect(goals(at)).toHaveLength(before);
    expect(at.lines.at(-1)).toContain("hallo");
  });

  it("a commit that they type is made by the harness, after the same question", async () => {
    const at = await conversation();
    shop.git("config", "user.name", "Ένας Άνθρωπος");
    shop.git("config", "user.email", "person@example.org");
    const typed = at.desk.submit("! git add say.pl && git commit -m 'Λέει hallo'");
    expect(await at.asks()).toMatch(/A say\.pl/u);
    at.answers(true);
    await typed;
    expect(at.lines.at(-1)).toMatch(/committed [0-9a-f]+ on main/u);
    expect(shop.git("log", "-1", "--format=%an: %s")).toBe("Ένας Άνθρωπος: Λέει hallo\n");
    expect(shop.git("status", "--porcelain")).toBe("?? wait.pl\n");
  });

  it("two bangs run it, and say that the model does not hear of it", async () => {
    const at = await conversation();
    await at.desk.submit("!! perl say.pl");
    expect(
      at.lines.filter((line) => line.includes("the model does not hear of this command")),
    ).toHaveLength(1);
    expect(at.lines.at(-1)).toContain("hallo");
  });

  it("in the mode ask the rules put the command to the person, and it runs only with a yes", async () => {
    const at = await conversation("ask");
    const running = at.desk.submit("! perl say.pl");
    await until(() => at.question !== null);
    at.question?.answer(true);
    await running;
    expect(at.lines.at(-1)).toContain("hallo");
  });

  it("a no of the person ends the command as refused, and nothing of it runs", async () => {
    const at = await conversation("ask");
    const running = at.desk.submit("! perl say.pl");
    await until(() => at.question !== null);
    at.question?.answer(false);
    await running;
    expect(at.lines.at(-1)).not.toContain("hallo");
    expect(goals(at)).toHaveLength(1);
  });

  it("Esc stops a command that runs, and the screen says that it was stopped", async () => {
    const at = await conversation();
    const before = goals(at).length;
    const running = at.desk.submit("! perl wait.pl");
    // stands in: the person who presses Esc once the command has begun, which the program shows by its file.
    await until(() => existsSync(shop.inProject("started.txt")));
    expect(at.desk.stop()).toBe("stops");
    await running;
    // Not the stop of a task: no goal was begun, and the command's own outcome says that it was stopped.
    expect(goals(at)).toHaveLength(before);
    expect(at.lines.at(-1)).toMatch(/\[stopped, /);
  }, 60_000);

  it("while a task works in the conversation the command waits: it says so and runs nothing", async () => {
    await shop.scene([bash("perl say.pl", "c1"), says(text("Έγινε."))]);
    writeFileSync(shop.inProject("say.pl"), "$| = 1;\nprint qq(hallo\\n);\n");
    new OwnerRules(shop.at.home).command("allow", ["perl", "say.pl"]);
    const at = new Opened(shop);
    open.push(at);
    await at.desk.open();
    await at.desk.submit("/mode ask");
    // The task asks about its own command, so it works until somebody answers.
    const task = at.desk.submit("Τρέξε το say");
    await until(() => at.question !== null);
    await at.desk.submit("! perl say.pl");
    expect(at.lines.at(-1)).toContain("a task works here");
    expect(at.lines.join("\n")).not.toContain("hallo");
    at.question?.answer(false);
    await task;
  });

  it("without a conversation it says that a task comes first, and runs nothing", async () => {
    await shop.scene([says(text("Έγινε."))]);
    writeFileSync(shop.inProject("say.pl"), "$| = 1;\nprint qq(hallo\\n);\n");
    new OwnerRules(shop.at.home).command("allow", ["perl", "say.pl"]);
    const at = new Opened(shop);
    open.push(at);
    await at.desk.open();
    await at.desk.submit("! perl say.pl");
    expect(at.lines.at(-1)).toContain("send a task first");
    expect(at.lines.join("\n")).not.toContain("hallo");
  });
});
