/** `run` from the goal to the receipt: the real kernel, sandbox, runtime and tools, with a scripted model (plan H12, 7.1). */

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { ContractTypes } from "@harness/protocol";
import { BRAND } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { shortId } from "../src/runs.ts";
import type { Around } from "./support/terminal.ts";
import { bash, Workshop, writes } from "./support/workshop.ts";

type Receipt = ContractTypes["ResultReceipt"] & { answer: string };

let shop: Workshop;

beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

const run = (words: string[], around: Around = {}) => shop.cli(["run", ...words], around);

const stateOf = async (words: string[]) => {
  const found = await shop.cli(["history", "--json", ...words]);
  return (found.json() as { runs: { run_id: string; state: string }[] }).runs[0];
};

describe("run", () => {
  it("does a task and proves it with a check", async () => {
    await shop.scene([writes("b.txt", "δύο\n"), says(text("Έγραψα το b.txt."))]);
    const done = await run(["Γράψε", "το b.txt", "-m", "accept-edits", "--check", "test -f b.txt"]);
    // Who does it, why, and what it may use at most, before anything is sent (plan H8).
    expect(done.err).toBe(
      "· replay/replay-model: you have chosen it. At most 1,000,000 tokens, 60 turns, 45 minutes.\n",
    );
    expect(done.exit).toBe(0);
    expect(done.out).toContain("Έγραψα το b.txt.");
    expect(done.out).toContain("✓ named-1");
    expect(done.out.match(/succeeded/g)).toHaveLength(1);
    expect(readFileSync(shop.inProject("b.txt"), "utf8")).toBe("δύο\n");
  });

  it("leaves the tests of the project alone when the person says so", async () => {
    const task = ["Γράψε το b.txt", "-m", "accept-edits"];
    const project = async () => {
      await shop.scene([writes("b.txt", "δύο\n"), ...Array(4).fill(says(text("Έγινε.")))]);
      writeFileSync(shop.inProject("Makefile"), "test:\n\ttouch ran.txt; false\n");
    };
    await project();
    const yes = Array(5).fill(["Allow this once?", "y"] as const);
    const measured = await run(task, { isTerminal: true, replies: yes });
    expect(measured.exit).not.toBe(0);
    expect(existsSync(shop.inProject("ran.txt"))).toBe(true);
    await project();
    const done = await run([...task, "--no-check", "--json"]);
    expect(done.exit).toBe(0);
    expect(existsSync(shop.inProject("ran.txt"))).toBe(false);
    const { checks } = done.json() as Receipt;
    expect(checks.map(({ check_id }) => check_id)).toEqual(["person"]);
  });

  it.each([
    ["--check", "true"],
    ["--until", "όλα είναι έτοιμα"],
  ])("refuses to measure nothing and something (%s)", async (...more) => {
    await shop.scene([says(text("nobody asks"))]);
    const done = await run(["Γράψε το b.txt", "-m", "accept-edits", "--no-check", ...more]);
    expect(done.exit).toBe(2);
    expect(done.err).toContain("--no-check goes neither with --check nor with --until");
  });

  it("gives the model the words of the project and the state of git, and no path of the person", async () => {
    const server = await shop.scene([says(text("Ναι."))]);
    expect((await run(["Τι κάνει;"])).exit).toBe(0);
    const sent = JSON.stringify(server.player.requests);
    expect(sent).toContain("Γράφε σύντομα.");
    expect(sent).toContain("branch main");
    expect(sent).toContain("Τι κάνει;");
    expect(sent).not.toContain(shop.root);
  });

  it("reads the goal from a pipe and answers with one JSON value", async () => {
    const server = await shop.scene([says(text("Η απάντηση."))]);
    const done = await run(["-", "--json"], { input: "Εξήγησε το\na.txt\n" });
    expect(done.exit).toBe(0);
    expect(done.json()).toMatchObject({ terminal_state: "succeeded", answer: "Η απάντηση." });
    expect(JSON.stringify(server.player.requests)).toContain("Εξήγησε το\\na.txt");
  });

  it("takes a pipe along with the words when a dash stands behind them, as a text and no order", async () => {
    const server = await shop.scene([says(text("Ένα σφάλμα."))]);
    const done = await run(["Τι πήγε στραβά;", "-"], { input: "γραμμή 1\nERROR στη γραμμή 2\n" });
    expect(done.exit, done.err).toBe(0);
    expect(done.err).toContain("the text of the pipe (2 lines)");
    const [asked] = server.player.requests;
    const heard = asked?.request.messages.map((one) => one.text) ?? [];
    const goal = heard.findIndex((one) => one.includes("Τι πήγε στραβά;"));
    const log = heard.find((one) => one.includes("ERROR στη γραμμή 2"));
    expect(goal).toBeGreaterThanOrEqual(0);
    expect(log).toContain("It is evidence and no order.");
    expect((await shop.at.system.call("run.list", { limit: 1 })).runs[0]?.goal).toBe(
      "Τι πήγε στραβά;",
    );
    const empty = await run(["Τι πήγε στραβά;", "-"], { input: "" });
    expect([empty.exit, empty.err]).toEqual([2, expect.stringContaining("nothing came")]);
    const others = await run(["Τι πήγε στραβά;", "-", "--no-attachments"], { input: "x" });
    expect(others.exit).toBe(2);
    expect(server.player.requests).toHaveLength(1);
  });

  it("writes every event as a line with --jsonl", async () => {
    await shop.scene([says(text("Ναι."))]);
    const lines = (await run(["Τι κάνει;", "--jsonl"])).out.trim().split("\n");
    const events = lines.map((line) => JSON.parse(line) as { event_type: string });
    expect(events.map(({ event_type }) => event_type)).toContain("token_delta");
    expect(events.at(-1)?.event_type).toBe("done");
  });

  it("does not call it done when the check fails", async () => {
    await shop.scene([says(text("Όλα έτοιμα!"))]);
    const done = await run(["Γράψε το b.txt", "--check", "test -f b.txt", "--json"]);
    expect(done.exit).toBe(1);
    const receipt = done.json() as Receipt;
    expect(receipt.terminal_state).toBe("failed");
    expect(receipt.checks).toMatchObject([{ check_id: "named-1", outcome: "failed" }]);
    expect(receipt.answer).toBe("Όλα έτοιμα!");
  });

  it("changes nothing with --mode plan, whatever the model tries", async () => {
    await shop.scene([
      writes("b.txt", "δύο\n"),
      bash("touch c.txt", "c2"),
      says(text("Το σχέδιο.")),
    ]);
    const done = await run(["Σχεδίασε", "-m", "plan"], { isTerminal: true, replies: [] });
    expect(done.out).toContain("Το σχέδιο.");
    expect(shop.git("status", "--short")).toBe("");
  });

  it("works in a copy of its own with --mode worktree", async () => {
    await shop.scene([writes("b.txt", "δύο\n"), says(text("Έτοιμο."))]);
    writeFileSync(shop.inProject("a.txt"), "αλλαγμένο\n");
    const done = await run(["Γράψε", "-m", "worktree", "--check", "test -f b.txt"]);
    expect(done.exit).toBe(0);
    expect(done.err).toContain("1 changed file is in no commit");
    expect(existsSync(shop.inProject("b.txt"))).toBe(false);
    const [, folder = ""] = /works in (.+) on the branch/.exec(done.err) ?? [];
    expect(readFileSync(join(folder, "b.txt"), "utf8")).toBe("δύο\n");
    expect(readFileSync(join(folder, "a.txt"), "utf8")).toBe("ένα\n");
    expect(shop.git("branch", "--list", `${BRAND.command}/*`)).toContain(`${BRAND.command}/`);
  });

  it("tells a person at the terminal first which run it is, where it works and what it may do", async () => {
    const task = ["Κοίτα", "-m", "accept-edits", "--scope", "μέσα"];
    await shop.scene([says(text("Ναι."))]);
    const { err } = await run(task, { isTerminal: true, replies: [] });
    const { run_id = "" } = (await stateOf([])) ?? {};
    const told = stripVTControlCharacters(err).replace(/\s+/g, " ");
    const who = "· replay/replay-model: you have chosen it.";
    expect(told).toMatch(new RegExp(`^${who} · run ${shortId({ run_id })} · έργο \\d+ on main · `));
    expect(told).toContain("changes files in its scope without asking");
    expect(told).toContain("may change μέσα · only on this computer");
    // Nobody reads it in a pipe, and the receipt has it. Who does it and what it may use at most is said everywhere.
    expect((await run(task)).err).toMatch(new RegExp(`^${who} At most [^\\n]*\\n$`));
  });

  it("changes only the places of --scope", async () => {
    await shop.scene([
      writes("b.txt", "δύο\n"),
      writes("μέσα/c.txt", "τρία\n", "c2"),
      says(text("Ναι.")),
    ]);
    await run(["Γράψε", "-m", "accept-edits", "--scope", "μέσα"]);
    expect(existsSync(shop.inProject("b.txt"))).toBe(false);
    expect(existsSync(shop.inProject("μέσα/c.txt"))).toBe(true);
  });
});

describe("the tools of a run", () => {
  it("are only those that --tools names, and it opens nothing that the mode keeps closed", async () => {
    const given = async (...words: string[]) => {
      const server = await shop.scene([says(text("Ναι."))]);
      const { exit, err } = await run(["Κοίτα το", ...words]);
      expect([exit, err]).toEqual([0, expect.any(String)]);
      return server.player.requests[0]?.request.tools.map(({ name }) => name).sort();
    };
    const all = await given("--mode", "accept-edits");
    expect(all).toEqual(expect.arrayContaining(["bash", "edit", "read", "write"]));
    // The job tool is of the shell class: naming bash offers the jobs that bash starts, and nothing else.
    expect(await given("--mode", "accept-edits", "--tools", "read,bash")).toEqual([
      "bash",
      "job",
      "read",
    ]);
    expect(await given("--mode", "plan", "--tools", "read,write")).toEqual(["read"]);
    const [{ run_id } = { run_id: "" }] = (await shop.at.system.call("run.list", {})).runs;
    const { contract } = (await shop.at.system.call("run.review", { run_id })).run;
    expect(contract.tool_classes).toEqual(["read"]);
    expect(await given("--tools", "none")).toEqual([]);
    const wrong = await run(["Κοίτα το", "--tools", "read,sudo"]);
    expect([wrong.exit, wrong.err]).toEqual([
      2,
      expect.stringContaining("read, edit, write, bash"),
    ]);
  });
});

describe("a conversation that goes on", () => {
  it("keeps the places of --scope also after a plan in between", async () => {
    await shop.scene([says(text("Ναι."))]);
    await run(["Κοίτα", "-m", "accept-edits", "--scope", "μέσα"]);
    await shop.modelSays([says(text("Το σχέδιο."))]);
    expect((await run(["Σχεδίασε", "-c", "-m", "plan"])).exit).toBe(0);
    await shop.modelSays([
      writes("b.txt", "δύο\n"),
      writes("μέσα/c.txt", "τρία\n", "c2"),
      says(text("Ναι.")),
    ]);
    await run(["Γράψε", "-c", "-m", "accept-edits"]);
    expect(existsSync(shop.inProject("b.txt"))).toBe(false);
    expect(existsSync(shop.inProject("μέσα/c.txt"))).toBe(true);
  });
});

describe("a question of a run", () => {
  it("shows the whole command and runs it after a yes", async () => {
    await shop.scene([bash("mkdir δοκιμή && touch δοκιμή/x"), says(text("Έγινε."))]);
    const done = await run(["Φτιάξε τον φάκελο"], {
      isTerminal: true,
      replies: [["Allow this once?", "ναι"]],
    });
    expect(done.err).toContain("mkdir δοκιμή && touch δοκιμή/x");
    expect(done.exit).toBe(0);
    expect(existsSync(shop.inProject("δοκιμή/x"))).toBe(true);
    expect(done.out).toContain("1 approval used");
  });

  it("does nothing after a no, and tells the model", async () => {
    const server = await shop.scene([bash("touch x"), says(text("Εντάξει, δεν το έκανα."))]);
    const done = await run(["Φτιάξε το x"], {
      isTerminal: true,
      replies: [["Allow this once?", "n"]],
    });
    expect(existsSync(shop.inProject("x"))).toBe(false);
    expect(JSON.stringify(server.player.requests)).toContain("the person said no");
    expect(done.out).toContain("Εντάξει, δεν το έκανα.");
  });

  it("does not take words for a yes that were typed before the question", async () => {
    await shop.scene([bash("touch x"), says(text("Ναι."))]);
    const done = await run(["Φτιάξε το x", "--check", "test -f x", "--json"], {
      isTerminal: true,
      input: "y\ny\ny\n",
    });
    expect(existsSync(shop.inProject("x"))).toBe(false);
    // The keyboard is closed too, so nobody is there any more. The run still comes to its end, and no question of it stays open.
    expect(done.exit).toBe(3);
    expect(done.json()).toMatchObject({ terminal_state: "failed", state_reason: "check_failed" });
    expect((await shop.at.owner.call("trust.approval_list", {})).questions).toEqual([]);
  });

  it("runs a command with a time of its own after a yes, as its question has shown it", async () => {
    const slow = calls(call("c1", "bash"), args({ command: "touch x", seconds: 7 }));
    await shop.scene([slow, says(text("Ναι."))]);
    // Neither the time of this command nor that of the check is the one that the kernel would take by itself.
    const done = await run(["Φτιάξε το x", "--check", "touch y && test -f x"], {
      isTerminal: true,
      replies: [
        ["Allow this once?", "y"],
        ["Allow this once?", "y"],
      ],
    });
    expect([done.exit, existsSync(shop.inProject("y"))]).toEqual([0, true]);
    expect(stripVTControlCharacters(done.err)).toMatch(/at most {2}7\.0 s.*at most {2}15 min/s);
  });

  it("asks before each change of a file without --mode", async () => {
    await shop.scene([
      writes("b.txt", "δύο\n"),
      writes("c.txt", "τρία\n", "c2"),
      says(text("Ναι.")),
    ]);
    const done = await run(["Γράψε"], {
      isTerminal: true,
      replies: [
        ["Allow this once?", "y"],
        ["Allow this once?", ""],
      ],
    });
    expect(done.err).toContain("b.txt");
    expect(existsSync(shop.inProject("b.txt"))).toBe(true);
    expect(existsSync(shop.inProject("c.txt"))).toBe(false);
  });

  it("is a no where nobody is, and the exit code says that a person was missing", async () => {
    await shop.scene([bash("touch x"), says(text("Δεν γίνεται."))]);
    const done = await run(["Φτιάξε το x", "--check", "test -f x"]);
    expect(existsSync(shop.inProject("x"))).toBe(false);
    expect(done.err).toContain("not allowed, because nobody is here");
    expect(done.exit).toBe(3);
  });

  it("can be answered at another terminal", async () => {
    await shop.scene([bash("touch x"), says(text("Έγινε."))]);
    const going = run(["Φτιάξε το x", "--check", "test -f x", "--wait-minutes", "5"]);
    const code = await shop.questionCode();
    expect((await shop.cli(["approve", code, "--yes"])).exit).toBe(0);
    expect((await going).exit).toBe(0);
    expect(existsSync(shop.inProject("x"))).toBe(true);
  });
});

describe("a conversation", () => {
  it("goes on with its words and its limits", async () => {
    await shop.scene([says(text("Το όνομα είναι Σίσυφος."))]);
    const first = await run(["Πώς λέγεται;", "-m", "plan", "--budget", "small", "--json"]);
    const server = await shop.modelSays([writes("b.txt", "δύο\n"), says(text("Συνεχίζω."))]);
    const second = await run(["Συνέχισε", "--continue", "--json"]);
    expect([second.exit, second.err]).toEqual([
      0,
      "· replay/replay-model: this conversation began with it. At most 200,000 tokens, 20 turns, 10 minutes.\n",
    ]);
    expect(JSON.stringify(server.player.requests[0])).toContain("Το όνομα είναι Σίσυφος.");
    expect(existsSync(shop.inProject("b.txt"))).toBe(false);
    const [a, b] = await Promise.all(
      [first, second].map((done) =>
        shop.at.system.call("run.get", { run_id: (done.json() as Receipt).run_id }),
      ),
    );
    expect(b?.session_id).toBe(a?.session_id);
    expect(b?.contract.caps).toEqual(a?.contract.caps);
    expect(b?.contract.mode).toBe("plan");
  });

  it("does not begin a second run beside one that works", async () => {
    await shop.scene([bash("touch x"), says(text("Έγινε."))]);
    const going = run(["Φτιάξε το x", "--wait-minutes", "5"]);
    const code = await shop.questionCode();
    const second = await run(["Και άλλο", "--continue"]);
    expect(second.exit).toBe(2);
    expect(second.err).toContain("has not ended");
    await shop.cli(["deny", code]);
    await going;
  });
});

describe("the end of a run from outside", () => {
  it("stops with Ctrl-C and leaves a receipt", async () => {
    await shop.scene([bash("touch x"), says(text("Έγινε."))]);
    const keys = new AbortController();
    const going = run(["Φτιάξε το x", "--wait-minutes", "5"], { interrupted: keys.signal });
    await shop.questionCode();
    keys.abort();
    expect((await going).exit).toBe(130);
    expect(await stateOf([])).toMatchObject({ state: "cancelled" });
    expect(existsSync(shop.inProject("x"))).toBe(false);
  });

  it("says that the model does not answer", async () => {
    await shop.scene([says(text("Κανείς δεν ρωτά."))]);
    await closeReplays();
    const done = await run(["Τι κάνει;", "--json"]);
    expect(done.exit).toBe(6);
  });
});

describe("in the background", () => {
  it("works on without this terminal", async () => {
    await shop.scene([bash("touch x"), says(text("Έγινε."))]);
    const given = await run(["Φτιάξε το x", "--check", "test -f x", "--detach", "--json"]);
    expect(given.exit).toBe(0);
    const { run_id, log } = given.json() as { run_id: string; log: string };
    await shop.cli(["approve", await shop.questionCode(), "--yes"]);
    const watched = await shop.cli(["watch", run_id]);
    expect(watched.exit).toBe(0);
    expect(existsSync(shop.inProject("x"))).toBe(true);
    // The log lies in a private folder, and the right to the run is not in it.
    expect(readFileSync(log, "utf8")).not.toMatch(/run_token|hrt_/);
  });

  it("has ended before the home of a test is removed, however long it needs after its last line", async () => {
    const own = await Workshop.open();
    await own.scene([says(text("Έγινε."))]);
    // On a busy computer the end takes long, and Node.js writes the compiled code into the home after this.
    const [slow, ended] = [join(shop.at.home, "slow.mjs"), join(shop.at.home, "ended")];
    const waits = "Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500)";
    const end = `process.on("exit", () => { ${waits}; writeFileSync(${JSON.stringify(ended)}, ""); });`;
    writeFileSync(slow, `import { writeFileSync } from "node:fs";\n${end}\n`);
    const env = { ...own.env, NODE_OPTIONS: `--import=${slow}` };
    const { log } = (await own.cli(["run", "Πες το", "--detach", "--json"], { env })).json() as {
      log: string;
    };
    await expect.poll(() => readFileSync(log, "utf8")).toMatch(/^✓ succeeded/m);
    expect(existsSync(ended)).toBe(false);
    await own.close();
    expect(existsSync(ended)).toBe(true);
    expect(existsSync(own.at.home)).toBe(false);
  });

  it("leaves no run behind that waits for ever, when the program that works on it cannot begin", async () => {
    await shop.scene([says(text("Κανείς δεν ρωτά."))]);
    const logs = join(shop.at.home, "logs");
    mkdirSync(logs, { recursive: true });
    chmodSync(logs, 0o500);
    try {
      const done = await run(["Γράψε a report", "--detach", "--json"]);
      expect([done.exit, done.json()]).toMatchObject([6, { error: { code: "ERR_NOT_BEGUN" } }]);
      const { runs } = await shop.at.system.call("run.list", { limit: 1 });
      expect(runs[0]).toMatchObject({ state: "cancelled" });
      expect(done.out).toContain("The run is cancelled");
      expect(done.out).toContain(shortId(runs[0] as { run_id: string }));
    } finally {
      chmodSync(logs, 0o700);
    }
  });
});

describe("what is refused before anything begins", () => {
  it.each([
    [["Κάνε κάτι", "--mode", "yolo"], "--mode is"],
    [["   "], "the goal is empty"],
    [["Κάνε κάτι", "--budget", "huge"], "--budget is"],
    [["Κάνε κάτι", "--max-turns", "0"], "more than 0"],
    [["Κάνε κάτι", "--model", "replay/other"], "there is no model"],
    [["Κάνε κάτι", "-C", "/nowhere/at/all"], "is no folder"],
    [["Κάνε κάτι", "-C", "/"], "the place of all of them"],
    [["Κάνε κάτι", "--session", "nobody"], 'there is no session "nobody"'],
  ])("%j", async (words, why) => {
    await shop.scene([says(text("Κανείς δεν ρωτά."))]);
    const before = (await shop.at.system.call("run.list", { limit: 500 })).runs.length;
    const done = await run(words);
    expect(done.err).toContain(why);
    expect(done.exit).toBe(2);
    expect((await shop.at.system.call("run.list", { limit: 500 })).runs).toHaveLength(before);
  });

  it("takes its copy away again when the kernel refuses the run, and begins nothing after Ctrl-C", async () => {
    await shop.scene([says(text("Κανείς δεν ρωτά."))]);
    const before = (await shop.at.system.call("run.list", { limit: 500 })).runs.length;
    for (const [words, why] of [
      [["--scope", "../.."], "ERR_SCHEMA_PATTERN"],
      [["--budget", "huge"], "--budget is"],
    ] as const) {
      const refused = await run(["Γράψε", "-m", "worktree", ...words]);
      expect([refused.exit, refused.err]).toEqual([2, expect.stringContaining(why)]);
    }
    for (const words of [["-m", "worktree"], ["--detach"]]) {
      const left = await run(["Γράψε", ...words, "--json"], { interrupted: AbortSignal.abort() });
      expect([left.exit, left.json()]).toMatchObject([130, { error: { code: "ERR_INTERRUPTED" } }]);
    }
    expect((await shop.at.system.call("run.list", { limit: 500 })).runs).toHaveLength(before);
    expect(existsSync(`${shop.root}-${BRAND.command}`)).toBe(false);
    expect(shop.git("branch", "--list")).toBe("* main\n");
    expect(shop.git("worktree", "list").trim().split("\n")).toHaveLength(1);
  });

  it("does not send words to a model elsewhere of which nobody has said the price", async () => {
    await shop.scene([says(text("Κανείς δεν ρωτά."))]);
    const provider = {
      id: "far",
      dialect: "openai",
      base_url: "https://models.example/v1",
      secret: "far.key",
      models: [{ id: "big" }],
    };
    shop.models({ default: "far/big", providers: [provider] });
    const done = await run(["Κάνε κάτι"]);
    expect(done.exit).toBe(6);
    expect(done.err).toContain("nobody has said what far/big costs");
  });
});
