/** `run` from the goal to the receipt: the real kernel, sandbox, runtime and tools, with a scripted model (plan H12, 7.1). */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ContractTypes } from "@harness/protocol";
import type { ReplayServer } from "@harness/testkit";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  kernelBinary,
  removeHomes,
  stopKernelAt,
} from "../../protocol/test/client/support/real-kernel.ts";
import { type KernelHome, kernelHome } from "../../runtime/test/support/kernel-run.ts";
import {
  args,
  call,
  calls,
  closeReplays,
  replay,
  says,
  text,
} from "../../runtime/test/support/replay.ts";
import { type Around, cli } from "./support/terminal.ts";

type Receipt = ContractTypes["ResultReceipt"] & { answer: string };

let at: KernelHome;
let root: string;
let env: Record<string, string>;
let count = 0;

beforeAll(async () => {
  at = await kernelHome();
  mkdirSync(join(at.home, "config"), { recursive: true, mode: 0o700 });
  env = {
    APP_HOME: at.home,
    HARNESS_KERNEL_BIN: kernelBinary(),
    HOME: join(at.home, ".."),
  };
});

afterEach(closeReplays);

afterAll(async () => {
  at.system.close();
  at.owner.close();
  await stopKernelAt(at.home);
  await at.kernel.exited;
  await removeHomes();
});

const git = (...words: string[]) =>
  execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t", ...words], {
    encoding: "utf8",
  });

/** A project with one commit, and a model that says exactly this. */
async function scene(turns: unknown[]): Promise<ReplayServer> {
  count += 1;
  const folder = join(at.home, "..", `έργο ${count}`);
  mkdirSync(folder);
  root = realpathSync(folder);
  writeFileSync(join(root, "a.txt"), "ένα\n");
  writeFileSync(join(root, "AGENTS.md"), "Γράφε σύντομα.\n");
  git("init", "--quiet", "-b", "main");
  git("add", ".");
  git("commit", "--quiet", "-m", "first");
  return modelSays(turns);
}

async function modelSays(turns: unknown[]): Promise<ReplayServer> {
  const { server } = await replay("openai", turns);
  const model = { id: "replay-model", context_window: 128_000, max_output_tokens: 4_096 };
  const provider = {
    id: "replay",
    dialect: "openai",
    base_url: `${server.url}/v1`,
    models: [model],
  };
  writeFileSync(
    join(at.home, "config", "models.json"),
    JSON.stringify({ default: "replay/replay-model", providers: [provider] }),
  );
  return server;
}

const run = (words: string[], around: Around = {}) =>
  cli(["run", ...words], { env, cwd: root, ...around });

const writes = (path: string, content: string, id = "c1") =>
  calls(call(id, "write"), args({ path, text: content }));
const bash = (command: string, id = "c1") => calls(call(id, "bash"), args({ command }));

const inProject = (name: string) => join(root, name);
const stateOf = async (words: string[]) => {
  const found = await cli(["history", "--json", ...words], { env });
  return (found.json() as { runs: { run_id: string; state: string }[] }).runs[0];
};

describe("run", () => {
  it("does a task and proves it with a check", async () => {
    await scene([writes("b.txt", "δύο\n"), says(text("Έγραψα το b.txt."))]);
    const done = await run(["Γράψε", "το b.txt", "-m", "accept-edits", "--check", "test -f b.txt"]);
    expect(done.err).toBe("");
    expect(done.exit).toBe(0);
    expect(done.out).toContain("Έγραψα το b.txt.");
    expect(done.out).toContain("✓ named-1");
    expect(done.out.match(/succeeded/g)).toHaveLength(1);
    expect(readFileSync(inProject("b.txt"), "utf8")).toBe("δύο\n");
  });

  it("gives the model the words of the project and the state of git, and no path of the person", async () => {
    const server = await scene([says(text("Ναι."))]);
    expect((await run(["Τι κάνει;"])).exit).toBe(0);
    const sent = JSON.stringify(server.player.requests);
    expect(sent).toContain("Γράφε σύντομα.");
    expect(sent).toContain("branch main");
    expect(sent).toContain("Τι κάνει;");
    expect(sent).not.toContain(root);
  });

  it("reads the goal from a pipe and answers with one JSON value", async () => {
    const server = await scene([says(text("Η απάντηση."))]);
    const done = await run(["-", "--json"], { input: "Εξήγησε το\na.txt\n" });
    expect(done.exit).toBe(0);
    expect(done.json()).toMatchObject({ terminal_state: "succeeded", answer: "Η απάντηση." });
    expect(JSON.stringify(server.player.requests)).toContain("Εξήγησε το\\na.txt");
  });

  it("writes every event as a line with --jsonl", async () => {
    await scene([says(text("Ναι."))]);
    const lines = (await run(["Τι κάνει;", "--jsonl"])).out.trim().split("\n");
    const events = lines.map((line) => JSON.parse(line) as { event_type: string });
    expect(events.map(({ event_type }) => event_type)).toContain("token_delta");
    expect(events.at(-1)?.event_type).toBe("done");
  });

  it("does not call it done when the check fails", async () => {
    await scene([says(text("Όλα έτοιμα!"))]);
    const done = await run(["Γράψε το b.txt", "--check", "test -f b.txt", "--json"]);
    expect(done.exit).toBe(1);
    const receipt = done.json() as Receipt;
    expect(receipt.terminal_state).toBe("failed");
    expect(receipt.checks).toMatchObject([{ check_id: "named-1", outcome: "failed" }]);
    expect(receipt.answer).toBe("Όλα έτοιμα!");
  });

  it("changes nothing with --mode plan, whatever the model tries", async () => {
    await scene([writes("b.txt", "δύο\n"), bash("touch c.txt", "c2"), says(text("Το σχέδιο."))]);
    const done = await run(["Σχεδίασε", "-m", "plan"], { isTerminal: true, replies: [] });
    expect(done.out).toContain("Το σχέδιο.");
    expect(git("status", "--short")).toBe("");
  });

  it("works in a copy of its own with --mode worktree", async () => {
    await scene([writes("b.txt", "δύο\n"), says(text("Έτοιμο."))]);
    writeFileSync(inProject("a.txt"), "αλλαγμένο\n");
    const done = await run(["Γράψε", "-m", "worktree", "--check", "test -f b.txt"]);
    expect(done.exit).toBe(0);
    expect(done.err).toContain("1 changed files are in no commit");
    expect(existsSync(inProject("b.txt"))).toBe(false);
    const [, folder = ""] = /works in (.+) on the branch/.exec(done.err) ?? [];
    expect(readFileSync(join(folder, "b.txt"), "utf8")).toBe("δύο\n");
    expect(readFileSync(join(folder, "a.txt"), "utf8")).toBe("ένα\n");
    expect(git("branch", "--list", "sisyphus/*")).toContain("sisyphus/");
  });

  it("changes only the places of --scope", async () => {
    await scene([
      writes("b.txt", "δύο\n"),
      writes("μέσα/c.txt", "τρία\n", "c2"),
      says(text("Ναι.")),
    ]);
    await run(["Γράψε", "-m", "accept-edits", "--scope", "μέσα"]);
    expect(existsSync(inProject("b.txt"))).toBe(false);
    expect(existsSync(inProject("μέσα/c.txt"))).toBe(true);
  });
});

describe("a question of a run", () => {
  it("shows the whole command and runs it after a yes", async () => {
    await scene([bash("mkdir δοκιμή && touch δοκιμή/x"), says(text("Έγινε."))]);
    const done = await run(["Φτιάξε τον φάκελο"], {
      isTerminal: true,
      replies: [["Allow this once?", "ναι"]],
    });
    expect(done.err).toContain("mkdir δοκιμή && touch δοκιμή/x");
    expect(done.exit).toBe(0);
    expect(existsSync(inProject("δοκιμή/x"))).toBe(true);
    expect(done.out).toContain("1 approval used");
  });

  it("does nothing after a no, and tells the model", async () => {
    const server = await scene([bash("touch x"), says(text("Εντάξει, δεν το έκανα."))]);
    const done = await run(["Φτιάξε το x"], {
      isTerminal: true,
      replies: [["Allow this once?", "n"]],
    });
    expect(existsSync(inProject("x"))).toBe(false);
    expect(JSON.stringify(server.player.requests)).toContain("the person said no");
    expect(done.out).toContain("Εντάξει, δεν το έκανα.");
  });

  it("does not take words for a yes that were typed before the question", async () => {
    await scene([bash("touch x"), says(text("Ναι."))]);
    const done = await run(["Φτιάξε το x", "--check", "test -f x", "--json"], {
      isTerminal: true,
      input: "y\ny\ny\n",
    });
    expect(existsSync(inProject("x"))).toBe(false);
    // The keyboard is closed too, so nobody is there any more. The run still comes to its end, and no question of it stays open.
    expect(done.exit).toBe(3);
    expect(done.json()).toMatchObject({ terminal_state: "failed", state_reason: "check_failed" });
    expect((await at.owner.call("trust.approval_list", {})).questions).toEqual([]);
  });

  it("asks before each change of a file without --mode", async () => {
    await scene([writes("b.txt", "δύο\n"), writes("c.txt", "τρία\n", "c2"), says(text("Ναι."))]);
    const done = await run(["Γράψε"], {
      isTerminal: true,
      replies: [
        ["Allow this once?", "y"],
        ["Allow this once?", ""],
      ],
    });
    expect(done.err).toContain("b.txt");
    expect(existsSync(inProject("b.txt"))).toBe(true);
    expect(existsSync(inProject("c.txt"))).toBe(false);
  });

  it("is a no where nobody is, and the exit code says that a person was missing", async () => {
    await scene([bash("touch x"), says(text("Δεν γίνεται."))]);
    const done = await run(["Φτιάξε το x", "--check", "test -f x"]);
    expect(existsSync(inProject("x"))).toBe(false);
    expect(done.err).toContain("not allowed, because nobody is here");
    expect(done.exit).toBe(3);
  });

  it("can be answered at another terminal", async () => {
    await scene([bash("touch x"), says(text("Έγινε."))]);
    const going = run(["Φτιάξε το x", "--check", "test -f x", "--wait-minutes", "5"]);
    const code = await questionCode();
    expect((await cli(["approve", code, "--yes"], { env })).exit).toBe(0);
    expect((await going).exit).toBe(0);
    expect(existsSync(inProject("x"))).toBe(true);
  });
});

/** Waits until a question is open and gives its short code. */
async function questionCode(): Promise<string> {
  for (;;) {
    const { questions } = await at.owner.call("trust.approval_list", {});
    if (questions[0] !== undefined) return questions[0].short_code;
    await new Promise((done) => setTimeout(done, 50));
  }
}

describe("a conversation", () => {
  it("goes on with its words and its limits", async () => {
    await scene([says(text("Το όνομα είναι Σίσυφος."))]);
    const first = await run(["Πώς λέγεται;", "-m", "plan", "--budget", "small", "--json"]);
    const server = await modelSays([writes("b.txt", "δύο\n"), says(text("Συνεχίζω."))]);
    const second = await run(["Συνέχισε", "--continue", "--json"]);
    expect(second.exit).toBe(0);
    expect(JSON.stringify(server.player.requests[0])).toContain("Το όνομα είναι Σίσυφος.");
    expect(existsSync(inProject("b.txt"))).toBe(false);
    const [a, b] = await Promise.all(
      [first, second].map((done) =>
        at.system.call("run.get", { run_id: (done.json() as Receipt).run_id }),
      ),
    );
    expect(b?.session_id).toBe(a?.session_id);
    expect(b?.contract.caps).toEqual(a?.contract.caps);
    expect(b?.contract.mode).toBe("plan");
  });

  it("does not begin a second run beside one that works", async () => {
    await scene([bash("touch x"), says(text("Έγινε."))]);
    const going = run(["Φτιάξε το x", "--wait-minutes", "5"]);
    const code = await questionCode();
    const second = await run(["Και άλλο", "--continue"]);
    expect(second.exit).toBe(2);
    expect(second.err).toContain("has not ended");
    await cli(["deny", code], { env });
    await going;
  });
});

describe("the end of a run from outside", () => {
  it("stops with Ctrl-C and leaves a receipt", async () => {
    await scene([bash("touch x"), says(text("Έγινε."))]);
    const keys = new AbortController();
    const going = run(["Φτιάξε το x", "--wait-minutes", "5"], { interrupted: keys.signal });
    await questionCode();
    keys.abort();
    expect((await going).exit).toBe(130);
    expect(await stateOf([])).toMatchObject({ state: "cancelled" });
    expect(existsSync(inProject("x"))).toBe(false);
  });

  it("says that the model does not answer", async () => {
    await scene([says(text("Κανείς δεν ρωτά."))]);
    await closeReplays();
    const done = await run(["Τι κάνει;", "--json"]);
    expect(done.exit).toBe(6);
  });
});

describe("in the background", () => {
  it("works on without this terminal", async () => {
    await scene([bash("touch x"), says(text("Έγινε."))]);
    const given = await run(["Φτιάξε το x", "--check", "test -f x", "--detach", "--json"]);
    expect(given.exit).toBe(0);
    const { run_id, log } = given.json() as { run_id: string; log: string };
    await cli(["approve", await questionCode(), "--yes"], { env });
    const watched = await cli(["watch", run_id], { env });
    expect(watched.exit).toBe(0);
    expect(existsSync(inProject("x"))).toBe(true);
    // The log lies in a private folder, and the right to the run is not in it.
    expect(readFileSync(log, "utf8")).not.toMatch(/run_token|hrt_/);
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
    await scene([says(text("Κανείς δεν ρωτά."))]);
    const before = (await at.system.call("run.list", { limit: 500 })).runs.length;
    const done = await run(words);
    expect(done.err).toContain(why);
    expect(done.exit).toBe(2);
    expect((await at.system.call("run.list", { limit: 500 })).runs).toHaveLength(before);
  });

  it("does not send words to a model whose key it cannot use", async () => {
    await scene([says(text("Κανείς δεν ρωτά."))]);
    const provider = {
      id: "far",
      dialect: "openai",
      base_url: "https://models.example/v1",
      secret: "far.key",
      models: [{ id: "big" }],
    };
    writeFileSync(
      join(at.home, "config", "models.json"),
      JSON.stringify({ default: "far/big", providers: [provider] }),
    );
    const done = await run(["Κάνε κάτι"]);
    expect(done.exit).toBe(6);
    expect(done.err).toContain('needs the key "far.key"');
  });
});
