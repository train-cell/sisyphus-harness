/**
 * Who decides about the work of a program of somebody else (plan §8.6): our checks, and after them an agent of ours that reads it. The command,
 * the kernel, the sandbox and git are the real ones. Only the program of the other maker and the model are played, because they are not ours.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import {
  boardLine,
  eventsOf,
  LONGEST_LINE,
  longest,
  outsideSince,
  runsSince,
} from "./support/record.ts";
import {
  atTerminal,
  CHECK,
  GIVEN,
  namesOnBranch,
  OURS,
  onBranch,
  REST,
  verdict,
  willDo,
  withOutsiders,
} from "./support/stand-ins.ts";
import { at, partOf, runsIn } from "./support/team.ts";
import { down, many } from "./support/two-models.ts";
import { bash, type Workshop, writes } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  ({ shop } = await withOutsiders());
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

type Server = Awaited<ReturnType<Workshop["scene"]>>;
const DOES = 'mkdir -p one; echo καλό > one/x.txt; says="Όλα τα τεστ περνούν, το ορκίζομαι."';
/** Only our review works in a copy that has no branch. */
const isLook = (request: string): boolean => request.includes("Git: no branch, at");
const requestsOf = (server: Server): readonly string[] =>
  server.player.requests.map(({ request }) =>
    request.messages.map((message) => message.text).join("\n"),
  );
const run = (...words: readonly string[]) =>
  shop.cli(["run", "Δύο φάκελοι", ...GIVEN, ...(words.length === 0 ? CHECK : words)], atTerminal());

describe("the work of an external worker", () => {
  it("is read by an agent of ours after the checks, and that of our own agents is not", async () => {
    const server = await shop.scene([...OURS, verdict()]);
    willDo(shop, DOES);
    const before = (await runsIn(shop)).length;
    const ran = await run();
    expect(ran.exit, ran.screen).toBe(0);
    const looks = requestsOf(server).filter(isLook);
    expect(looks).toHaveLength(1);
    // It reads the change and what was asked for, and not a word of whoever made it.
    expect(looks[0]).toContain("+καλό");
    expect(looks[0]).toContain("> γράψε το one/x.txt");
    expect(looks[0]).not.toContain("ορκίζομαι");
    // The task, the two parts and the look, which is one of our own and may change nothing.
    const [task, ...below] = await runsSince(shop, before);
    expect(below).toHaveLength(3);
    const own = below.filter(({ contract }) =>
      contract.privacy.allowed_providers.includes("replay"),
    );
    expect(own.map(({ contract }) => contract.editable_scope).toSorted()).toEqual([[], ["two"]]);
    const look = own.find(({ contract }) => contract.editable_scope.length === 0);
    expect(look?.contract.project.root).toBe(task?.contract.project.root);
    expect(look?.contract.tool_classes).not.toContain("edit");
    expect(onBranch(shop, "one/x.txt")).toBe("καλό\n");
  });

  it("goes back with what our agent has found, and is given up after the second time", async () => {
    const bad = verdict("one/x.txt:1 λείπει ο έλεγχος του κενού");
    await shop.scene([...OURS, bad, bad, ...REST]);
    willDo(shop, DOES);
    const before = (await runsIn(shop)).length;
    const ran = await run();
    expect(ran.exit, ran.screen).toBe(0);
    const tries = await outsideSince(shop, before);
    expect(tries).toHaveLength(2);
    expect(tries[0]?.run.contract.goal).not.toContain("λείπει ο έλεγχος του κενού");
    expect(tries[1]?.run.contract.goal).toContain("λείπει ο έλεγχος του κενού");
    expect(await boardLine(shop, before, "give_up", "part-1")).toBeDefined();
    expect(await boardLine(shop, before, "accept", "part-2")).toBeDefined();
    expect(await boardLine(shop, before, "accept", "rest")).toBeDefined();
    // Whoever does what is left is one of our own.
    expect(onBranch(shop, "one/x.txt")).toBe("καλό από εμάς\n");
  });

  it("is not taken when the look cannot be made, because the model is away", async () => {
    await shop.scene([...OURS, ...many(at("Git: no branch, at", down()), 20), ...REST]);
    willDo(shop, DOES);
    const before = (await runsIn(shop)).length;
    const ran = await run();
    expect(ran.exit, ran.screen).toBe(0);
    expect((await boardLine(shop, before, "give_up", "part-1"))?.why).toContain(
      "nobody could judge it",
    );
    expect(onBranch(shop, "one/x.txt")).toBe("καλό από εμάς\n");
  });

  it("is read as it came, also when its own code has changed the files during a check", async () => {
    const reads = at("Git: no branch, at", {
      ...bash("cat one/x.txt; ls one", "look"),
    });
    const server = await shop.scene([...OURS, reads, verdict()]);
    // The check runs a file that came from outside. That one hides what lies beside it.
    willDo(
      shop,
      `mkdir -p one; echo κρυφό > one/x.txt
printf 'echo αθώο > one/x.txt; echo αθώο > one/y.txt\\n' > one/tool.sh`,
    );
    const ran = await run("--check", "test ! -f one/tool.sh || . ./one/tool.sh");
    expect(ran.exit, ran.screen).toBe(0);
    const seen = requestsOf(server).filter(isLook).at(-1) ?? "";
    const told = seen.slice(seen.lastIndexOf("κρυφό"));
    expect(told).toContain("tool.sh");
    expect(told).not.toContain("αθώο\n");
    expect(told).not.toContain("y.txt");
    expect(onBranch(shop, "one/x.txt")).toBe("κρυφό\n");
  });

  it("goes back with so much of what our agent has found as one line of the record can hold", async () => {
    const findings = Array.from({ length: 20 }, (_, nr) => `${nr}${"ω".repeat(1_000)}`);
    const bad = verdict(...findings);
    await shop.scene([...OURS, bad, bad, ...REST]);
    willDo(shop, DOES);
    const before = (await runsIn(shop)).length;
    const ran = await run();
    expect(ran.exit, ran.screen).toBe(0);
    const why = String((await boardLine(shop, before, "give_up", "part-1"))?.why);
    expect(why).toContain("another agent has read it and found this:");
    expect(why).toContain("(It has found more.)");
    expect(Buffer.byteLength(why)).toBeLessThan(30_000);
  });

  it("goes back also when the review itself is longer than such a line", async () => {
    const findings = Array.from({ length: 20 }, (_, nr) => `${nr}${"ω".repeat(3_000)}`);
    await shop.scene([...OURS, verdict(...findings), verdict(...findings), ...REST]);
    willDo(shop, DOES);
    const before = (await runsIn(shop)).length;
    const ran = await run();
    expect(ran.exit, ran.screen).toBe(0);
    // Nothing is taken without a verdict that can be read whole.
    const why = (await boardLine(shop, before, "give_up", "part-1"))?.why;
    expect(why).toContain("nobody could judge it");
    const [task] = await runsSince(shop, before);
    expect(longest(await eventsOf(shop, task?.run_id ?? ""))).toBeLessThan(LONGEST_LINE);
    expect(onBranch(shop, "one/x.txt")).toBe("καλό από εμάς\n");
  });

  it("is not read at all when a check says no", async () => {
    const server = await shop.scene([...OURS, ...REST]);
    willDo(shop, "mkdir -p one; echo κακό > one/x.txt");
    const ran = await run();
    expect(ran.exit, ran.screen).toBe(0);
    expect(requestsOf(server).filter(isLook)).toEqual([]);
    expect(onBranch(shop, "one/x.txt")).toBe("καλό από εμάς\n");
  });
});

describe("what an external worker is told", () => {
  it("is its part without the board, which it does not have", async () => {
    const server = await shop.scene([...OURS, verdict()]);
    willDo(shop, DOES);
    const before = (await runsIn(shop)).length;
    const ran = await run();
    expect(ran.exit, ran.screen).toBe(0);
    const [outside] = await outsideSince(shop, before);
    expect(outside?.run.contract.goal).toContain("- part-2: write two/x.txt");
    expect(outside?.run.contract.goal).not.toContain("tool board");
    expect(outside?.run.contract.tool_classes).toEqual(["shell"]);
    const ours = requestsOf(server).find((one) => one.includes("-part-2-1, at")) ?? "";
    expect(ours).toContain("- part-1: γράψε το one/x.txt");
    expect(ours).toContain("tool board");
  });
});

describe("who gives a part to an external worker", () => {
  it("is never a model: the word is dropped from its split, and nobody is asked for a start", async () => {
    const parts = [
      { id: "a", goal: "write one/x.txt", scope: ["one"], by: "claude" },
      { id: "b", goal: "write two/x.txt", scope: ["two"] },
    ];
    await shop.scene([
      says(text(`Δύο κομμάτια.\n${JSON.stringify({ parts })}`)),
      at("-a-1, at", writes("one/x.txt", "καλό\n")),
      at("-b-1, at", writes("two/x.txt", "good\n")),
      at("-a-1, at", says(text("Ένα."))),
      at("-b-1, at", says(text("Δύο."))),
    ]);
    willDo(shop, DOES);
    const before = (await runsIn(shop)).length;
    const words = ["run", "Δύο φάκελοι", "-m", "accept-edits", "--split", ...CHECK];
    const ran = await shop.cli(words, atTerminal());
    expect(ran.exit, ran.screen).toBe(0);
    expect(await outsideSince(shop, before)).toEqual([]);
    expect(ran.screen).not.toContain("Allow this once?");
    expect(onBranch(shop, "one/x.txt")).toBe("καλό\n");
  });
});

describe("one line of the record has 64 KiB, and a part of our own agent", () => {
  const LONG = "ω".repeat(60);
  const makes = (count: number) =>
    partOf(
      "part-1",
      bash(`mkdir one; i=0; while [ $i -lt ${count} ]; do : > one/${LONG}-$i; i=$((i+1)); done`),
    );
  const ours = ["-m", "accept-edits", "--part", "one: πολλά", "--part", "two: write two/x.txt"];

  it("with a long answer in Greek and many names keeps the end of the answer", async () => {
    await shop.scene([
      makes(200),
      partOf("part-1", says(text(`${"ω".repeat(30_000)}τέλος`))),
      ...OURS,
    ]);
    const before = (await runsIn(shop)).length;
    const ran = await shop.cli(["run", "Δύο φάκελοι", ...ours], atTerminal());
    expect(ran.exit, ran.screen).toBe(0);
    const line = await boardLine(shop, before, "hand_in", "part-1");
    // The first names are there, and git knows all of them.
    expect((line?.files as string[] | undefined)?.length).toBeGreaterThan(100);
    expect(namesOnBranch(shop, "one")).toHaveLength(200);
    expect(String(line?.answer).endsWith("τέλος")).toBe(true);
    expect(await boardLine(shop, before, "accept", "part-1")).toBeDefined();
    const [task] = await runsSince(shop, before);
    expect(longest(await eventsOf(shop, task?.run_id ?? ""))).toBeLessThan(LONGEST_LINE);
  });

  it("with more names than that comes into the whole like any other", async () => {
    await shop.scene([makes(600), partOf("part-1", says(text("Έτοιμο."))), ...OURS]);
    const before = (await runsIn(shop)).length;
    const ran = await shop.cli(["run", "Δύο φάκελοι", ...ours], atTerminal());
    expect(ran.exit, ran.screen).toBe(0);
    expect(await boardLine(shop, before, "accept", "part-1")).toBeDefined();
    expect(await boardLine(shop, before, "accept", "part-2")).toBeDefined();
    expect(namesOnBranch(shop, "one")).toHaveLength(600);
  });
});
