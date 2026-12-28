/** What the screen says is what the kernel has, and a task that begins from the line for words gets no more than on the command line. */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { BRAND } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { readArguments } from "../../src/arguments.ts";
import type { Invocation } from "../../src/command.ts";
import { KernelDoor } from "../../src/kernel.ts";
import { Output } from "../../src/output.ts";
import { shortId } from "../../src/runs.ts";
import { Choices } from "../../src/tui/choices.ts";
import { tui } from "../../src/tui/command.ts";
import { answersOf } from "../../src/tui/first.ts";
import { Outlook } from "../../src/tui/outlook.ts";
import { openInterface } from "../../src/tui/session.ts";
import { themeOf } from "../../src/tui/theme.ts";
import { cutOff } from "../support/cut-off.ts";
import { bash, Workshop, writes } from "../support/workshop.ts";
import { Opened, until } from "./support/desk.ts";

/** A stream that keeps what is written. */
class Said extends Writable {
  text = "";
  override _write(piece: Buffer, _encoding: string, done: () => void): void {
    this.text += piece.toString();
    done();
  }
}
const neverStops = new AbortController().signal;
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

function fresh(): Opened {
  const one = new Opened(shop);
  open.push(one);
  return one;
}
async function again(sessionId?: string): Promise<Opened> {
  const one = fresh();
  await one.desk.open(sessionId);
  return one;
}
const runs = async (session_id: string | null) =>
  (await shop.at.system.call("run.list", { session_id: session_id ?? "", limit: 9 })).runs;
const contractOf = async (run_id = "") =>
  (await shop.at.system.call("run.get", { run_id })).contract;

/** Brings a run in the background to its end, with its program: one that lost its kernel after the test would start another one. */
async function ends(run_id = ""): Promise<void> {
  await shop.cli(["deny", await shop.questionCode()]);
  const log = join(shop.at.home, "logs", `${run_id}.log`);
  await until(() => /^✓ succeeded/m.test(readFileSync(log, "utf8")));
}

/** A conversation that may change only `src`, made on the command line. */
async function inSrc(): Promise<string> {
  mkdirSync(shop.inProject("src"));
  const words = ["run", "Πρώτο", "-m", "accept-edits", "--scope", "src", "--json"];
  const { run_id } = (await shop.cli(words)).json() as { run_id: string };
  return (await shop.at.system.call("run.get", { run_id })).session_id;
}

describe("a task that waited", () => {
  it("may change only the places of the conversation, also after a plan in between", async () => {
    await shop.scene(["Ένα.", "Σχέδιο.", "Τρία."].map((words) => says(text(words))));
    const session = await inSrc();
    const at = await again(session);
    await at.desk.submit("/mode plan");
    await at.desk.submit("Κάνε σχέδιο");
    await at.desk.submit("/mode accept-edits");
    await at.desk.queue("Κάνε το");
    const [last] = await runs(session);
    expect(await contractOf(last?.run_id)).toMatchObject({
      mode: "accept_edits",
      editable_scope: ["src"],
    });
  });

  it("works in a copy of its own when the person has chosen one, and not in the project", async () => {
    await shop.scene([says(text("Ένα.")), writes("b.txt", "δύο\n"), says(text("Δύο."))]);
    const at = await again();
    await at.desk.submit("Πρώτο");
    // Git knows nothing of it, and the owner has named it for each copy.
    mkdirSync(shop.inProject("node_modules"));
    writeFileSync(join(shop.root, ".git", "info", "exclude"), "node_modules\n");
    expect((await shop.cli(["copies", "node_modules"])).exit).toBe(0);
    await at.desk.submit("/mode worktree");
    await at.desk.queue("Γράψε το b.txt");
    await until(() => at.desk.task === null && at.of("receipt").length === 2);
    expect(existsSync(shop.inProject("b.txt"))).toBe(false);
    const [last] = await runs(at.desk.sessionId);
    const { mode, project } = await contractOf(last?.run_id);
    expect(mode).toBe("worktree");
    expect(existsSync(join(project.root, "b.txt"))).toBe(true);
    expect(existsSync(join(project.root, "node_modules"))).toBe(true);
  });

  it("does not begin when the person stops while a large folder goes into its copy, and waits on", async () => {
    await shop.scene([says(text("Ένα."))]);
    const at = await again();
    await at.desk.submit("Πρώτο");
    for (let one = 0; one < 2_000; one += 1) {
      const folder = shop.inProject(`node_modules/p${one % 100}`);
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, `f${one}.js`), "1\n");
    }
    writeFileSync(join(shop.root, ".git", "info", "exclude"), "node_modules\n");
    expect((await shop.cli(["copies", "node_modules"])).exit).toBe(0);
    const copies = () => shop.git("worktree", "list", "--porcelain").match(/^worktree /gmu)?.length;
    const before = copies();
    await at.desk.submit("/mode worktree");
    const queued = at.desk.queue("Γράψε το b.txt").catch(String);
    await until(() => at.lines.some((line) => line.includes("bringing node_modules")));
    expect(at.desk.stop()).toBe("stops");
    expect(await queued).toContain("nothing was begun");
    expect(at.view.waiting.map(({ text }) => text)).toEqual(["Γράψε το b.txt"]);
    expect(await runs(at.desk.sessionId)).toHaveLength(1);
    expect(copies()).toBe(before);
  });
});

describe("the screen", () => {
  it("says which places a conversation may change", async () => {
    await shop.scene([says(text("Ένα."))]);
    const at = await again(await inSrc());
    const { facts } = at.desk;
    if (facts === null) throw new Error("nothing is known");
    const may = answersOf(facts, Date.now()).find(({ name }) => name === "may")?.text;
    expect(may).toContain("src");
    expect(may).not.toContain("the whole project");
  });

  it("names the branch on which the task works, not the one of the person", async () => {
    await shop.scene([bash("touch x"), says(text("Έγινε."))]);
    const at = await again();
    expect(at.desk.place?.branch).toBe("main");
    await at.desk.submit("/mode worktree");
    const task = at.desk.submit("Φτιάξε το x");
    await at.asks();
    await until(() => at.desk.place?.branch !== "main", 2_000);
    expect(at.desk.place?.branch?.startsWith(`${BRAND.command}/`)).toBe(true);
    at.answers(true);
    await task;
  });

  it("counts what a run has used before it was cut off", async () => {
    await shop.scene([bash("touch x"), says(text("Τέλος."))]);
    const run_id = await cutOff(shop, "Φτιάξε το x");
    const at = await again();
    await at.desk.submit(`/resume ${run_id}`);
    expect(at.view.spent.turns).toBe(2);
    const { events } = await shop.at.system.call("run.events", {
      run_id,
      after_seq: 0,
      limit: 500,
    });
    const used = events.map(
      ({ payload }) => (payload as { use?: { tokens?: number } }).use?.tokens,
    );
    expect(used.filter(Boolean)).toHaveLength(2);
    expect(at.view.spent.tokens).toBe(used.reduce<number>((sum, one) => sum + (one ?? 0), 0));
  });

  it("knows the mode and the places of a conversation that was forked", async () => {
    await shop.scene([says(text("Ένα.")), says(text("Δύο."))]);
    const at = await again(await inSrc());
    await at.desk.submit("/fork");
    expect(at.desk.place?.mode).toBe("accept_edits");
    await at.desk.submit("/mode plan");
    await at.desk.queue("Κάνε σχέδιο");
    expect(at.lines).toContain("text: Δύο.");
  });

  it("takes a question away that has got its answer elsewhere, also when it is about another run", async () => {
    await shop.scene([bash("touch x"), says(text("Έγινε."))]);
    const at = await again();
    const going = shop.cli(["run", "Φτιάξε το x", "--wait-minutes", "5"]);
    const code = await shop.questionCode();
    const answering = at.desk.submit(`/approve ${code}`);
    await at.asks();
    await shop.cli(["deny", code]);
    await going;
    await until(() => at.question === null, 4_000);
    await answering;
    expect(at.lines.join("\n")).not.toContain("allowed");
  });
});

describe("words that come before the conversation is open", () => {
  it("go to that conversation, with its limits", async () => {
    await shop.scene([says(text("Ένα.")), says(text("Δύο."))]);
    const session = await inSrc();
    const at = fresh();
    const opening = at.desk.open(session);
    await at.desk.submit("Δεύτερο");
    await opening;
    expect(at.desk.sessionId).toBe(session);
    const [last, first] = await runs(session);
    expect(first).toBeDefined();
    expect((await contractOf(last?.run_id)).editable_scope).toEqual(["src"]);
  });
});

describe("a kernel that does not answer one question", () => {
  it("keeps its connection as long as a task works with it", async () => {
    const closed: string[] = [];
    // stands in: a kernel that is there and too busy to answer, which a test cannot cause in time.
    const busy = () => Promise.reject(new Error("busy"));
    const door = {
      system: busy,
      owner: busy,
      close: async () => void closed.push("closed"),
      appHome: shop.at.home,
    } as unknown as KernelDoor;
    await shop.scene([says(text("Ένα."))]);
    let isBusy = true;
    const io = { env: shop.env, cwd: shop.root };
    const choices = new Choices({ folder: undefined, model: undefined });
    const given = { io, kernel: door, choices, onChange: () => undefined, isBusy: () => isBusy };
    const outlook = new Outlook(given);
    await outlook.look();
    await outlook.askKernel();
    expect(closed).toEqual([]);
    isBusy = false;
    await outlook.askKernel();
    expect(closed).toEqual(["closed"]);
  });
});

describe("an error", () => {
  it("does not say how the home folder of the person is called", async () => {
    await shop.scene([says(text("Ένα."))]);
    const at = await again();
    at.desk.tell(new Error(`cannot read ${shop.env.HOME}/σημειώσεις.txt`));
    expect(at.lines.at(-1)).toContain("cannot read ~/σημειώσεις.txt");
  });
});

describe("a stop before the beginning", () => {
  it("is no error, and gives the words back", async () => {
    await shop.scene([says(text("Ένα."))]);
    const at = await again();
    const task = at.desk.submit("Κάνε το");
    await until(() => at.desk.task !== null);
    expect(at.desk.stop()).toBe("stops");
    await task;
    expect(at.lines).toEqual(["note: stopped: nothing was begun"]);
    expect(at.givenBack).toEqual(["Κάνε το"]);
    expect(at.desk.sessionId).toBeNull();
  });
});

describe("a plan", () => {
  it("has its estimate and what is missing on the screen, also when it waited", async () => {
    await shop.scene([says(text("Ένα.")), says(text("Δύο."))]);
    const at = await again();
    await at.desk.submit("/mode plan");
    await at.desk.submit("Σχεδίασε το src/νέο.ts");
    expect(at.lines.join("\n")).toContain("no estimate: no plan has succeeded in this project yet");
    expect(at.lines.join("\n")).toContain(
      "missing: the goal names what is not in the project: src/νέο.ts",
    );
    await at.desk.queue("Και το επόμενο");
    expect(at.lines.join("\n")).toContain("as in the only plan that succeeded in this project");
  });
});

describe("a stop while a task is given to the background", () => {
  it("takes it back before anybody works on it", async () => {
    await shop.scene([says(text("Δεν το ακούει κανείς."))]);
    const at = await again();
    await at.desk.submit("/background");
    await at.desk.submit("/mode worktree");
    // The run is there when this is said, and nobody has it yet.
    at.view.onChange = () => {
      if (at.lines.at(-1)?.includes("on the branch")) at.desk.stop();
    };
    await at.desk.submit("Κάνε το");
    const [run] = (await shop.at.system.call("run.list", { limit: 1 })).runs;
    expect(run).toMatchObject({ goal: "Κάνε το", state: "cancelled" });
    expect(at.lines.join("\n")).toContain("is cancelled, and nobody works on it");
    expect(existsSync(join(shop.at.home, "logs", `${run?.run_id}.log`))).toBe(false);
  });
});

describe("whoever leaves", () => {
  it("hears in the last lines how to come back to a task that has only just begun", async () => {
    await shop.scene([bash("touch x"), says(text("Έγινε."))]);
    const stdin = new PassThrough();
    const [out, err] = [new Said(), new Said()];
    const env = shop.env;
    const kernel = new KernelDoor(env);
    const invocation = {
      given: readArguments(tui, ["--plain"]),
      kernel,
      look: themeOf({ width: 80, colors: "none" }),
      output: new Output("human", out, err),
      io: { stdin, stdout: out, stderr: err, env, cwd: shop.root, interrupted: neverStops },
    } as unknown as Invocation;
    const ended = openInterface(invocation);
    await until(() => out.text.includes("Type what you want"));
    stdin.write("/background\n");
    await until(() => out.text.includes("work in the background"));
    stdin.end("Φτιάξε το x\n");
    expect(await ended).toBe(0);
    await kernel.close();
    const [run] = (await shop.at.system.call("run.list", { limit: 1 })).runs;
    expect(run?.goal).toBe("Φτιάξε το x");
    expect(err.text).toContain(
      `goes on without this screen: ${BRAND.command} watch ${shortId({ run_id: run?.run_id ?? "" })}`,
    );
    await ends(run?.run_id);
  });

  it("before a task has ended leaves no copy of a changed file behind", async () => {
    await shop.scene([bash("touch x"), says(text("Έγινε."))]);
    // The folder for temporary files belongs to everybody, so the words belong to this test alone.
    const words = `του ανθρώπου ${randomUUID()}\n`;
    writeFileSync(shop.inProject("a.txt"), words);
    // Others have folders there, also with this name.
    mkdirSync(join(shop.at.home, "..", "0"));
    const copies = () =>
      readdirSync(tmpdir()).filter((name) => {
        const place = join(tmpdir(), name, "0");
        const isFile = statSync(place, { throwIfNoEntry: false })?.isFile() === true;
        return isFile && readFileSync(place, "utf8") === words;
      });
    const at = await again();
    void at.desk.submit("Φτιάξε το x");
    await at.asks();
    expect(copies()).toHaveLength(1);
    // The program ends now, and nothing that takes time happens any more.
    at.desk.task?.dropCopies();
    expect(copies()).toEqual([]);
  });

  it("while a task in the background begins learns which run goes on", async () => {
    await shop.scene([bash("touch x"), says(text("Έγινε."))]);
    const at = await again();
    await at.desk.submit("/background");
    void at.desk.submit("Φτιάξε το x");
    await until(() => at.desk.task !== null);
    const { task } = at.desk;
    expect(task?.known).toBeNull();
    expect(await at.desk.close(10_000)).toBe(true);
    expect(task?.known?.runId).toMatch(/^run-/);
    await ends(task?.known?.runId);
  });
});
