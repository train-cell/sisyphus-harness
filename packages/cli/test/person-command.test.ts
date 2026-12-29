/** `! COMMAND` and `!! COMMAND` (M1.9): a command that the person runs in the project by themselves. It is a run of its own with no model, with the
 * same tool bash, sandbox and rules as the model's calls. The real kernel and sandbox; a program of the project stands in for the command. */
import { writeFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import { SessionTrees, type TaskContract } from "@harness/runtime";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { OwnerRules } from "../../tools/test/support/rules.ts";
import { applying } from "../src/commands/rewind.ts";
import type { Io } from "../src/io.ts";
import { findRun } from "../src/runs.ts";
import { lookOf } from "../src/show/look.ts";
import { typedBefore } from "../src/tui/earlier.ts";
import { bangOf, type PersonCommandGiven, personCommand } from "../src/work/person-command.ts";
import { atTerminal } from "./support/stand-ins.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;

beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

const PROGRAM = "$| = 1;\nprint qq(hallo\\n);\n";
const LOOK = lookOf(
  {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    env: { NO_COLOR: "1" },
    cwd: "/",
    interrupted: new AbortController().signal,
  } as unknown as Io,
  true,
);

/** A conversation with one finished task, a program in its project, and a rule that allows the program to run. */
async function conversation(): Promise<{
  session_id: string;
  project: TaskContract["project"];
}> {
  await shop.scene([says(text("Έγινε."))]);
  writeFileSync(shop.inProject("say.pl"), PROGRAM);
  const made = await shop.cli(["run", "Γράψε κάτι", "-m", "accept-edits", "--json"], atTerminal());
  expect(made.exit).toBe(0);
  const { run_id } = made.json() as { run_id: string };
  const { contract } = await shop.at.system.call("run.get", { run_id });
  new OwnerRules(shop.at.home).command("allow", ["perl", "say.pl"]);
  return { session_id: contract.session_id, project: contract.project };
}

/** The command of the person in the conversation of the test: `given` names the conversation and the project of it. */
const command = (
  words: string,
  given: Pick<PersonCommandGiven, "sessionId" | "project" | "privacy"> & { tell?: boolean },
) =>
  personCommand({
    system: shop.at.system,
    owner: async () => shop.at.owner,
    appHome: shop.at.home,
    mode: "accept_edits",
    scope: ["."],
    command: words,
    tell: true,
    sitting: null,
    look: LOOK,
    note: () => undefined,
    patienceMs: 0,
    signal: new AbortController().signal,
    ...given,
  });

/** The words of the program that the conversation holds after its last entry, as the model reads them. */
async function programWords(session_id: string): Promise<string[]> {
  const tree = await new SessionTrees(shop.at.system).read(session_id);
  if (tree.last === null) return [];
  const said = await new SessionTrees(shop.at.system).said(tree, tree.last.entry.entry_id);
  return said
    .filter(({ message }) => message.role === "user" && "by" in message && message.by === "program")
    .map(({ message }) => (typeof message.content === "string" ? message.content : ""));
}

describe("the bang words of a line", () => {
  it("one bang tells the model, two bangs keep the command from it, and nothing else is a command of the person", () => {
    expect(bangOf("! ls -la")).toEqual({ command: "ls -la", tell: true });
    expect(bangOf("!! ls")).toEqual({ command: "ls", tell: false });
    expect(bangOf("!  perl say.pl  ")).toEqual({ command: "perl say.pl", tell: true });
    expect(bangOf("ls !")).toBeNull();
    expect(bangOf("/help")).toBeNull();
  });
});

describe("a command of the person", () => {
  it("is a run of its own with its goal and its receipt, and what it printed goes into the conversation as words of the program", async () => {
    const { session_id, project } = await conversation();
    const before = (await programWords(session_id)).length;
    const done = await command("perl say.pl", { sessionId: session_id, project });
    expect({ ok: done.ok, state: done.receipt.terminal_state }).toEqual({
      ok: true,
      state: "succeeded",
    });
    const run = await shop.at.system.call("run.get", { run_id: done.runId });
    expect(run.contract.goal).toBe("! perl say.pl");
    expect(run.contract.tool_classes).toEqual(["shell"]);
    const words = (await programWords(session_id)).slice(before);
    expect(words).toHaveLength(1);
    expect(words[0]).toContain("perl say.pl");
    expect(words[0]).toContain("hallo");
    expect(words[0]).toMatch(/not an order/);
  });

  it("two bangs are recorded as a run, and the conversation gets nothing of it", async () => {
    const { session_id, project } = await conversation();
    const before = (await programWords(session_id)).length;
    const done = await command("perl say.pl", { sessionId: session_id, project, tell: false });
    expect(done.receipt.terminal_state).toBe("succeeded");
    expect(await programWords(session_id)).toHaveLength(before);
  });

  it("is no task: the next task of the conversation goes on from the task before it, with the scope of that task", async () => {
    const { session_id, project } = await conversation();
    const { runs } = await shop.at.system.call("run.list", { session_id, limit: 50 });
    const task = await shop.at.system.call("run.get", { run_id: runs.at(-1)?.run_id ?? "" });
    expect(task.contract.editable_scope.length).toBeGreaterThan(0);
    await command("perl say.pl", { sessionId: session_id, project });
    await shop.modelSays([says(text("Ξανά, έγινε."))]);
    const next = await shop.cli(
      ["run", "Ξανά", "--continue", "-m", "accept-edits", "--json"],
      atTerminal(),
    );
    expect(next.exit).toBe(0);
    const { run_id } = next.json() as { run_id: string };
    const went = await shop.at.system.call("run.get", { run_id });
    expect(went.contract.editable_scope).toEqual(task.contract.editable_scope);
  });

  it("leaves the conversation as free to leave this computer as it was, and so does a rewind", async () => {
    const { session_id, project } = await conversation();
    const { system, owner, home } = shop.at;
    const privacy = { local_only: false, allowed_providers: ["elsewhere"] };
    const { runId: run } = await command("perl say.pl", {
      sessionId: session_id,
      project,
      privacy,
    });
    const where = { run, session: session_id, root: project.root, project, part: false };
    const plan = { target: { session: session_id, run }, actions: [], kept: [], unknown: [] };
    await applying(where, owner, system, home, plan);
    const [back] = (await system.call("run.list", { session_id, limit: 1 })).runs;
    expect(back?.goal).toMatch(/^Rewind of run /);
    for (const run_id of [run, back?.run_id ?? ""])
      expect((await system.call("run.get", { run_id })).contract.privacy).toEqual(privacy);
  });

  it("is told apart from a task whose words begin like one, and so is a rewind", async () => {
    await shop.scene([says(text("Ναι.")), says(text("Ναι."))]);
    for (const goal of ["! σημαντικό: κοίτα το", "Rewind of run 123 went wrong, why?"]) {
      const made = await shop.cli(["run", goal, "--json", "--no-check"]);
      const { run_id } = made.json() as { run_id: string };
      const { contract } = await shop.at.system.call("run.get", { run_id });
      // The space is another one, and it looks the same.
      expect(contract.goal.replace("\u00a0", " ")).toBe(goal);
      expect({ goal, last: await findRun(shop.at.system, "last") }).toEqual({ goal, last: run_id });
      const typed = await typedBefore(shop.at.system, contract.project.project_id ?? "");
      // In the line of the interface the first one would be a command.
      expect(typed.includes(contract.goal)).toBe(!goal.startsWith("!"));
    }
  });

  it("a command that the rules refuse ends as failed, and the refusal is what the person saw", async () => {
    const { session_id, project } = await conversation();
    new OwnerRules(shop.at.home).command("deny", ["perl", "say.pl"]);
    const done = await command("perl say.pl", { sessionId: session_id, project });
    expect(done.receipt.terminal_state).toBe("failed");
    const words = await programWords(session_id);
    expect(words.at(-1)).toContain("ERR_DENIED");
    expect(words.at(-1)).not.toContain("hallo");
  });
});
