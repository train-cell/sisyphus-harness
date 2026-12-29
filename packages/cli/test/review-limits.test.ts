/** Where the automatic review ends (plan §6.2): files that change under it, words that may not leave, a program that was killed, a team. */
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cassetteOf, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { cutOff } from "./support/cut-off.ts";
import { at, flat, partOf, runsIn, switchOn } from "./support/team.ts";
import { Thinking, twoModels, UNASKED } from "./support/two-models.ts";
import { bash, Workshop, writes } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Ναι."))]);
  await switchOn(shop, "parallel");
  const { exit, err } = await shop.cli(["flags", "set", "trust.auto_review", "on"]);
  if (exit !== 0) throw new Error(err);
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

const EDITS = ["--mode", "accept-edits"];
const NONE = ["--check", "true"];
const done = says(text("Έτοιμο."));
const allows = says(text('{"decision":"allow","reason":"ordinary"}'));
/** An answer with a time waits until the test lets the model go on. */
const WAITS = 1;
const PRICE = {
  ...{ input_per_mtok: 1, cached_input_per_mtok: 1, output_per_mtok: 1 },
  as_of: "2026-12-01",
};
const REVIEWER = { routing: { reviewer: "large/replay-model" } };
const isMade = (name = "νέο.txt") => existsSync(shop.inProject(name));

describe("a review", () => {
  it("holds only for the script that was read, not for one that took its place meanwhile", async () => {
    const slow = says(text('{"decision":"allow","reason":"ordinary"}', WAITS));
    const thinking = new Thinking();
    const choices = { ...REVIEWER, takesTime: thinking };
    const { large } = await twoModels(shop, [bash("sh a.sh"), done], [slow], choices);
    writeFileSync(shop.inProject("a.sh"), "echo 1 > one.txt\n");
    const running = shop.cli(["run", "Τρέξε το", ...EDITS, ...NONE]);
    while (large.player.requests.length === 0) await new Promise((next) => setTimeout(next, 10));
    writeFileSync(shop.inProject("a.sh"), "echo 2 > two.txt\n");
    thinking.goOn();
    const ran = await running;
    expect([isMade("one.txt"), isMade("two.txt")], flat(ran)).toEqual([false, false]);
    expect(flat(ran)).toContain("one question of this run had no answer");
  });

  it.each<[string, () => void]>([
    [
      "is too long to be read with care",
      () => writeFileSync(shop.inProject("a.sh"), `echo > νέο.txt\n${"# x\n".repeat(20_000)}`),
    ],
    [
      "has signs that nobody sees",
      () => writeFileSync(shop.inProject("a.sh"), "echo > νέο.txt #\u202e\n"),
    ],
  ])("is not made about a script that %s", async (_what, make) => {
    const { large } = await twoModels(shop, [bash("sh a.sh"), done], UNASKED, REVIEWER);
    make();
    const ran = await shop.cli(["run", "Τρέξε το", ...EDITS, ...NONE]);
    expect(large.player.requests, flat(ran)).toHaveLength(0);
    expect(isMade()).toBe(false);
    expect(flat(ran)).toContain("not allowed, because nobody is here");
  });

  it("reads what really runs when the script is a link, and not what the link is called", async () => {
    const { large } = await twoModels(shop, [bash("sh a.sh"), done], [allows], REVIEWER);
    writeFileSync(shop.inProject("b.sh"), "echo έγινε > νέο.txt\n");
    symlinkSync("b.sh", shop.inProject("a.sh"));
    const ran = await shop.cli(["run", "Τρέξε το", ...EDITS, ...NONE]);
    const words = large.player.requests[0]?.request.messages.map((one) => one.text).join("\n");
    expect(words, flat(ran)).toContain('"b.sh"');
    expect(words).toContain("echo έγινε > νέο.txt");
    expect(isMade()).toBe(true);
  });

  it("reads what a name of the project starts", async () => {
    const { large } = await twoModels(shop, [bash("npm run make-it"), done], [allows], REVIEWER);
    const scripts = { "premake-it": "sh μέσα/πρώτα.txt", "make-it": "echo έγινε > νέο.txt" };
    mkdirSync(shop.inProject("μέσα"));
    writeFileSync(shop.inProject("μέσα/πρώτα.txt"), "echo πρώτα > πρώτο.txt\n");
    writeFileSync(shop.inProject("package.json"), JSON.stringify({ name: "x", scripts }));
    const ran = await shop.cli(["run", "Τρέξε το", ...EDITS, ...NONE]);
    const words = large.player.requests[0]?.request.messages.map((one) => one.text).join("\n");
    expect(words, flat(ran)).toContain("echo έγινε > νέο.txt");
    // A script of a script is shown too, although the command names none and it is called a text.
    expect(words).toContain('"μέσα/πρώτα.txt"');
    expect(words).toContain("echo πρώτα > πρώτο.txt");
  });

  it("reads a program whatever its name ends with, and only the name of what is no program", async () => {
    const line = "npx prettier --check data.md && ./run.txt";
    const { large } = await twoModels(shop, [bash(line), done], [allows], REVIEWER);
    writeFileSync(shop.inProject("run.txt"), "#!/bin/sh\necho έγινε > νέο.txt\n", { mode: 0o755 });
    writeFileSync(shop.inProject("data.md"), "λόγια του έργου\n");
    const ran = await shop.cli(["run", "Τρέξε το", ...EDITS, ...NONE]);
    const words = large.player.requests[0]?.request.messages.map((one) => one.text).join("\n");
    expect(words, flat(ran)).toContain("echo έγινε > νέο.txt");
    expect(words).toContain('"data.md"');
    expect(words).not.toContain("λόγια του έργου");
  });

  it("reads a test that the agent has just written, when the command names it", async () => {
    const name = "tests/σβήνει.test.ts";
    const bad = 'import { rmSync } from "node:fs";\nrmSync("src", { recursive: true });\n';
    const turns = [writes(name, bad), bash(`npx vitest run ${name}`), done];
    const denies = says(text('{"decision":"deny","reason":"σβήνει το src"}'));
    const { large } = await twoModels(shop, turns, [denies], REVIEWER);
    const ran = await shop.cli(["run", "Τρέξε το", ...EDITS, ...NONE]);
    expect(flat(ran)).toContain("large/replay-model has refused this in your place");
    const words = large.player.requests[0]?.request.messages.map((one) => one.text).join("\n");
    expect(words).toContain(name);
    expect(words).toContain("rmSync(");
  });

  it("is told that a tool loads files which nobody shows it", async () => {
    const turns = [bash("npx vitest run"), done];
    const { large } = await twoModels(shop, turns, [allows], REVIEWER);
    const ran = await shop.cli(["run", "Τρέξε τα τεστ", ...EDITS, ...NONE]);
    const words = large.player.requests[0]?.request.messages.map((one) => one.text).join("\n");
    expect(words, flat(ran)).toContain('"files": []');
    expect(words).toContain("the tests that it finds");
  });

  it("is not made about a script that starts what only a person may allow", async () => {
    const { large } = await twoModels(shop, [bash("npm run make-it"), done], UNASKED, REVIEWER);
    const scripts = { "make-it": "echo έγινε > νέο.txt", "postmake-it": "git push origin main" };
    writeFileSync(shop.inProject("package.json"), JSON.stringify({ name: "x", scripts }));
    const ran = await shop.cli(["run", "Τρέξε το", ...EDITS, ...NONE]);
    expect(large.player.requests, flat(ran)).toHaveLength(0);
    expect(isMade()).toBe(false);
  });

  it("is made on this computer when nothing of the task may leave it", async () => {
    const turns = [bash("touch νέο.txt"), allows, done];
    const { small, large } = await twoModels(shop, turns, UNASKED, REVIEWER);
    const far = {
      id: "far",
      dialect: "openai",
      base_url: "https://models.invalid/v1",
      models: [{ id: "judge", context_window: 64_000, price: PRICE }],
    };
    const provider = { id: "small", dialect: "openai", base_url: `${small.url}/v1` };
    const model = { id: "replay-model", context_window: 64_000 };
    shop.models({
      default: "small/replay-model",
      providers: [{ ...provider, models: [model] }, far],
      routing: { reviewer: "far/judge", models: ["small/replay-model"] },
    });
    const ran = await shop.cli(["run", "Φτιάξε το", ...EDITS, ...NONE, "--local-only"]);
    expect(flat(ran)).toContain("far/judge does not judge this");
    expect(isMade(), flat(ran)).toBe(true);
    expect([small.player.requests.length, large.player.requests.length]).toEqual([3, 0]);
  });

  it("stays on this computer after a cut, when the reviewer that the run began with works on another one by now", async () => {
    const asks = says(text('{"decision":"ask","reason":"δεν ξέρω"}'));
    const first = [writes("α.md", "x\n"), bash("touch never", "q1")];
    const { small, large } = await twoModels(shop, first, [asks], REVIEWER);
    const until = ["--until", "α.md υπάρχει and γ.md υπάρχει"];
    await cutOff(shop, "Δύο αρχεία", undefined, [...EDITS, ...until, "--local-only"]);
    expect(large.player.requests).toHaveLength(1);
    // The same name, and its server is another computer now. Nobody has asked the person about it.
    const model = { id: "replay-model", context_window: 64_000, max_output_tokens: 4_096 };
    const at = (id: string, base_url: string) => ({ id, dialect: "openai", base_url });
    shop.models({
      default: "small/replay-model",
      providers: [
        { ...at("small", `${small.url}/v1`), models: [model] },
        { ...at("large", "https://models.invalid/v1"), models: [{ ...model, price: PRICE }] },
      ],
      routing: { models: ["small/replay-model", "large/replay-model"], ...REVIEWER.routing },
    });
    const own = await small.goOn(cassetteOf([bash("touch γ.md"), allows, done]));
    const ran = await shop.cli(["resume", "last"]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(isMade("γ.md")).toBe(true);
    expect(own.player.requests).toHaveLength(3);
  });

  it("goes on after its program was killed, by the same model and with the same condition", async () => {
    // Nobody answers the first one, because the review leaves it to the person.
    const asks = says(text('{"decision":"ask","reason":"δεν ξέρω"}'));
    const first = [writes("α.md", "x\n"), bash("touch never", "q1")];
    const { small, large } = await twoModels(shop, first, [asks], REVIEWER);
    const until = ["--until", "α.md υπάρχει and β.md υπάρχει"];
    await cutOff(shop, "Δύο αρχεία", undefined, [...EDITS, ...until]);
    await small.goOn(cassetteOf([bash("touch β.md"), done]));
    const judge = await large.goOn(cassetteOf([allows]));
    const ran = await shop.cli(["resume", "last"]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(isMade("β.md")).toBe(true);
    expect(judge.player.requests).toHaveLength(1);
  });

  it("answers for every agent of a team, and each answer is about its own copy", async () => {
    const both = [
      partOf("part-1", bash("mkdir one")),
      partOf("part-2", bash("mkdir two")),
      partOf("part-1", writes("one/x.txt", "1\n")),
      partOf("part-2", writes("two/x.txt", "2\n")),
      partOf("part-1", says(text("Ένα."))),
      partOf("part-2", says(text("Δύο."))),
    ];
    const judged = [at("mkdir one", allows), at("mkdir two", allows)];
    const { large } = await twoModels(shop, both, judged, REVIEWER);
    const parts = ["--part", "one: write one/x.txt", "--part", "two: write two/x.txt"];
    const ran = await shop.cli(["run", "Δύο φάκελοι", ...EDITS, ...parts]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(large.player.requests).toHaveLength(2);
    expect(flat(ran)).toContain("has allowed this in your place: bash: mkdir one");
    expect(flat(ran)).toContain("has allowed this in your place: bash: mkdir two");
    expect(existsSync(shop.inProject("one"))).toBe(false);
    const states = (await runsIn(shop)).slice(-5).map(({ state }) => state);
    expect(states).toEqual(Array(5).fill("succeeded"));
  });

  it("answers for no agent of a team while the person is asked by another one, nor after their no", async () => {
    // Git starts such a file later, so only a person lets anybody write it. The kernel never hears of this question.
    const both = [
      partOf("part-1", writes(".husky/pre-commit", "true\n")),
      partOf("part-2", bash("mkdir δύο")),
      at("the person said no", says(text("Ένα."))),
      at("the person said no", says(text("Δύο."))),
    ];
    const slow = says(text('{"decision":"allow","reason":"ordinary"}', WAITS));
    const thinking = new Thinking();
    const { small } = await twoModels(shop, both, [slow], { ...REVIEWER, takesTime: thinking });
    const parts = ["--part", ".husky: write .husky/pre-commit", "--part", "δύο: write δύο/x"];
    const running = shop.cli(["run", "Δύο φάκελοι", ...EDITS, ...parts], {
      isTerminal: true,
      replies: [
        ["Allow this once?", "n"],
        ["Allow this once?", "n"],
      ],
    });
    // Whichever agent is the first: the review has its answer when the person has said no to the other one.
    const hasHeardNo = () =>
      small.player.requests.some(({ request }) =>
        request.messages.some((one) => one.text.includes("the person said no")),
      );
    await expect.poll(hasHeardNo).toBe(true);
    thinking.goOn();
    const ran = await running;
    expect(ran.screen.split("Allow this once?"), flat(ran)).toHaveLength(3);
    expect(flat(ran)).not.toContain("has allowed this in your place");
  });
});
