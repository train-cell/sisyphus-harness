/**
 * A conversation as a text for a person, in a file or in the clipboard. The program, the kernel and the runs are real, and the model is
 * played. Nothing here touches the clipboard of the person at this computer: a test gives the program that takes the words.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { copied, copySequence, MOST_COPIED } from "../src/tui/clipboard.ts";
import { bash, Workshop } from "./support/workshop.ts";
import { Opened, until } from "./tui/support/desk.ts";

let shop: Workshop;
const open: Opened[] = [];
beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  await shop.at.owner.call("trust.secret_set", { name: "talk-test", value: STORED });
});
afterEach(async () => {
  for (const { desk, kernel } of open.splice(0)) {
    await desk.close(5_000);
    await kernel.close();
  }
  await closeReplays();
});
afterAll(() => shop.close());

/** Has the form of a key and is none. */
const KEY = `sk-ant-api03-${"aB3dE6gH9k".repeat(9)}`;
/** Looks like a word, and only the kernel knows that it is none. */
const STORED = "μια-μυστική-λέξη-4711";
const GREEK = { LC_ALL: "el_GR.UTF-8" };
const newest = async () =>
  (await shop.at.system.call("ledger.session_list", { limit: 1 })).sessions[0]?.session_id ?? "";

async function screen(): Promise<Opened> {
  const one = new Opened(shop);
  open.push(one);
  await one.desk.open();
  return one;
}
const answers = (one: Opened) => one.of("receipt").length;

/** Two tasks in one conversation. The second one ends with a check that fails. */
async function talked(): Promise<string> {
  await shop.scene([
    bash("date -u +%Y"),
    calls(call("c1", "read"), args({ path: "a.txt" })),
    says(text(`Το αρχείο λέει «ένα».\n\n# Δικός μου τίτλος\n\nΚλειδί: ${KEY} και ${STORED}`)),
    says(text("\u001b[31mΤίποτα\u202e άλλο.")),
  ]);
  expect((await shop.cli(["run", "Τι λέει το a.txt;"])).exit).toBe(0);
  await shop.cli(["run", "--continue", "--check", "false", "Και τώρα;"]);
  return newest();
}

describe("sessions export", () => {
  it("writes what was said, the names of the calls and how each task ended, and no secret", async () => {
    const id = await talked();
    const { out, exit } = await shop.cli(["sessions", "export", id.slice(0, 12)], {
      env: { ...shop.env, ...GREEK },
    });
    expect(exit).toBe(0);
    const at = (words: string) => {
      const place = out.indexOf(words);
      expect(place, words).toBeGreaterThanOrEqual(0);
      return place;
    };
    const order = [
      "# Συνομιλία",
      "## Εσύ · ",
      "Τι λέει το a.txt;",
      // Nobody was there to allow it.
      "- ✗ `bash` date -u +%Y",
      "- `read` a.txt",
      "Το αρχείο λέει «ένα».",
      "# Δικός μου τίτλος",
      "✓ succeeded",
      "Και τώρα;",
      "άλλο.",
      "\n✗ ",
    ].map(at);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(out).not.toContain(KEY);
    expect(out).not.toContain(STORED);
    // Nothing that a terminal or an editor obeys.
    expect(out).not.toContain("\u001b");
    expect(out).not.toContain("\u202e");
    expect(out.match(/^## Εσύ/gmu)).toHaveLength(2);
  });

  it("goes into a new file that only this person can read, and never over one", async () => {
    await talked();
    const place = shop.inProject("συνομιλία.md");
    const done = await shop.cli(["sessions", "export", "last", "συνομιλία.md"]);
    expect([done.exit, done.out]).toEqual([0, expect.stringContaining(place)]);
    expect(statSync(place).mode & 0o777).toBe(0o600);
    const written = readFileSync(place, "utf8");
    expect(written).toContain("## You · ");
    const again = await shop.cli(["sessions", "export", "last", "συνομιλία.md"]);
    expect([again.exit, again.err]).toEqual([2, expect.stringContaining("is there already")]);
    expect(readFileSync(place, "utf8")).toBe(written);
    const nowhere = await shop.cli(["sessions", "export", "last", "no/such/x.md"]);
    expect([nowhere.exit, existsSync(shop.inProject("no"))]).toEqual([2, false]);
  });

  it("says as data what it says as text, and refuses what is no conversation", async () => {
    const id = await talked();
    const { tasks, session_id } = (await shop.cli(["sessions", "export", id, "--json"])).json() as {
      session_id: string;
      tasks: { said: string; steps: { kind: string; tool?: string }[]; state: string }[];
    };
    expect(session_id).toBe(id);
    expect(tasks.map(({ said }) => said)).toEqual(["Τι λέει το a.txt;", "Και τώρα;"]);
    expect(tasks[0]?.steps.map(({ kind, tool }) => tool ?? kind)).toEqual([
      "bash",
      "read",
      "answer",
    ]);
    expect(tasks[0]?.state).toBe("succeeded");
    const none = await shop.cli(["sessions", "export", "nothing-like-this"]);
    expect([none.exit, none.err]).toEqual([2, expect.stringContaining("nothing-like-this")]);
  });

  it("asks for more of the ID when two conversations begin with the same letters", async () => {
    const first = await talked();
    const { project_id } = await shop.at.system.call("ledger.session_get", { session_id: first });
    const { session_id: second } = await shop.at.system.call("ledger.session_create", {
      ...{ surface: "eval", mode: "ask", model_profile: "replay/replay-model", project_id },
      ...{ repo_root: shop.root, worktree_path: null, git_branch: null },
    });
    let shared = 0;
    while (first[shared] === second[shared]) shared += 1;
    const typed = first.slice(0, shared);
    expect(typed.length).toBeGreaterThan(0);
    const ambiguous = await shop.cli(["sessions", "export", typed]);
    expect([ambiguous.exit, ambiguous.err]).toEqual([
      2,
      expect.stringContaining("Type more of it"),
    ]);
    expect((await shop.cli(["sessions", "export", first])).exit).toBe(0);
  });

  it("holds no thinking of the model, in the text, in the data or in the clipboard", async () => {
    await shop.scene([says({ type: "thinking", text: "ΣΚΕΨΗ", delay_ms: 0 }, text("ναι"))]);
    expect((await shop.cli(["run", "Πες κάτι"])).exit).toBe(0);
    const id = await newest();
    for (const form of [[], ["--json"]]) {
      const { out, exit } = await shop.cli(["sessions", "export", id, ...form]);
      expect([exit, out]).toEqual([0, expect.stringContaining("ναι")]);
      expect(out).not.toContain("ΣΚΕΨΗ");
    }
    await shop.modelSays([says({ type: "thinking", text: "ΣΚΕΨΗ", delay_ms: 0 }, text("ναι δύο"))]);
    const one = await screen();
    await one.desk.submit("Πες κάτι πάλι");
    await until(() => one.desk.task === null && answers(one) === 1);
    await one.desk.submit("/copy");
    expect(one.copies).toEqual(["ναι δύο"]);
  });

  it("exports a conversation of several megabytes, in pieces that the kernel takes", async () => {
    // Eight messages of the person, one after the other in a chain. No model answers: a conversation of this size would not fit its window.
    const { project_id } = await shop.at.system.call("ledger.session_get", {
      session_id: await talked(),
    });
    const { session_id } = await shop.at.system.call("ledger.session_create", {
      ...{ surface: "eval", mode: "ask", model_profile: "replay/replay-model", project_id },
      ...{ repo_root: shop.root, worktree_path: null, git_branch: null },
    });
    // 66,666 times nine bytes: about 600 KB of Greek for each message.
    const body = "Αβγδ ".repeat(66_666);
    let parent_entry_id: string | null = null;
    for (let turn = 1; turn <= 8; turn += 1) {
      const entry: { readonly entry_id: string } = await shop.at.system.call(
        "ledger.append_entry",
        {
          session_id,
          parent_entry_id,
          turn_index: turn,
          role: "user",
          body: `${turn} ${body}`,
          project_id,
        },
      );
      parent_entry_id = entry.entry_id;
    }
    const { out, exit, err } = await shop.cli(["sessions", "export", session_id]);
    expect([exit, err]).toEqual([0, ""]);
    expect(out.length).toBeGreaterThan(2_000_000);
    expect(out).toContain("8 Αβγδ");
  });

  it("holds no key in a name of a call, at the cut of a long one or behind an order to a terminal", async () => {
    const [first, rest] = [STORED.slice(0, 9), STORED.slice(9)];
    await shop.scene([
      calls(call("c1", KEY.slice(0, 60)), args({ path: "a.txt" })),
      // Only the first 160 letters of a call are shown, and there the key is too short to have its form.
      bash(`echo ${"x".repeat(135)} ${KEY}`, "c2"),
      says(text(`${first}\u001b[0m${rest} τέλος`)),
    ]);
    await shop.cli(["run", "Πες"]);
    for (const form of [[], ["--json"]]) {
      const { out } = await shop.cli(["sessions", "export", await newest(), ...form]);
      expect(out).toContain("τέλος");
      expect(out).toContain("xxx");
      expect(out).not.toContain(KEY.slice(0, 16));
      expect(out).not.toContain(rest);
    }
  });

  it("holds nothing of that in how a task ended either, which has the last words of a check", async () => {
    await shop.scene([says(text("ναι"))]);
    const check = `echo ${KEY}; printf 'x\\342\\200\\256y'; false`;
    expect((await shop.cli(["run", "--check", check, "Πες"])).exit).toBe(1);
    for (const form of [[], ["--json"]]) {
      const { out } = await shop.cli(["sessions", "export", await newest(), ...form]);
      expect(out).toContain("[key removed]");
      expect(out).not.toContain(KEY);
      expect(out).not.toContain("\u202e");
    }
  });

  it("keeps the signs that belong to a text", async () => {
    const said = "⚠️ Προσοχή 👩‍💻\n\tμε εσοχή, 10\u00a0000 €";
    await shop.scene([says(text(said))]);
    await shop.cli(["run", "Πρώτη γραμμή\r\nδεύτερη"]);
    const { tasks } = (await shop.cli(["sessions", "export", "last", "--json"])).json() as {
      tasks: { said: string; steps: { text: string }[] }[];
    };
    expect(tasks[0]?.steps[0]?.text).toBe(said);
    expect(tasks[0]?.said).toBe("Πρώτη γραμμή\nδεύτερη");
  });

  it("last means the last talk of the person, and not one that the harness had with itself", async () => {
    await talked();
    const { project_id } = await shop.at.system.call("ledger.session_get", {
      session_id: await newest(),
    });
    await shop.at.system.call("ledger.session_create", {
      ...{ surface: "eval", mode: "ask", model_profile: "replay/replay-model", project_id },
      ...{ repo_root: shop.root, worktree_path: null, git_branch: null },
    });
    expect((await shop.cli(["sessions", "export", "last"])).out).toContain("Τι λέει το a.txt;");
  });

  it("knows the words that came while a task worked, and a branch that was left", async () => {
    await shop.scene([says(text("Ένα.")), says(text("Δύο.")), says(text("Άλλο δύο."))]);
    await shop.cli(["run", "Πρώτο"]);
    await shop.cli(["run", "--continue", "Δεύτερο"]);
    const id = await newest();
    const runs = (await shop.at.system.call("run.list", { session_id: id, limit: 9 })).runs;
    const forked = await shop.cli(["fork", runs.at(-1)?.run_id ?? "", "--json"]);
    expect(forked.exit, forked.err).toBe(0);
    const { session_id } = forked.json() as { session_id: string };
    expect((await shop.cli(["run", "--session", session_id, "Άλλο δεύτερο"])).exit).toBe(0);
    const { out } = await shop.cli(["sessions", "export", session_id]);
    expect(out).toContain("Πρώτο");
    expect(out).toContain("Άλλο δύο.");
    expect(out).not.toContain("\nΔεύτερο\n");
    // What a fork has taken from before it has no receipt and no state of its own, and the text says so.
    expect(out).toContain("State: not known");
  });
});

describe("the clipboard", () => {
  it("takes words through the terminal in one sequence that holds nothing of them in the open", () => {
    const sequence = copySequence("Γειά\u0007σου");
    const ESC = "\u001b";
    expect(sequence.startsWith(`${ESC}]52;c;`)).toBe(true);
    expect(sequence.endsWith("\u0007")).toBe(true);
    const inside = sequence.slice(`${ESC}]52;c;`.length, -1);
    expect(inside).toMatch(/^[A-Za-z0-9+/=]+$/u);
    expect(Buffer.from(inside, "base64").toString("utf8")).toBe("Γειά\u0007σου");
  });

  it("goes to the program of this computer at the computer itself, and to the terminal from far away", async () => {
    const folder = join(shop.at.home, "copy");
    mkdirSync(folder, { recursive: true });
    const program = join(folder, "takes");
    const place = join(folder, "taken");
    writeFileSync(program, `#!/bin/sh\ncat > '${place}'\n`);
    chmodSync(program, 0o700);
    const sent: string[] = [];
    const write = (piece: string) => sent.push(piece);
    // Under load the program may take more than the five seconds of the person's clipboard: this test waits longer for it.
    expect(await copied("Απάντηση", { program, env: {}, write, patienceMs: 60_000 })).toBe(
      "program",
    );
    expect([readFileSync(place, "utf8"), sent]).toEqual(["Απάντηση", []]);
    expect(await copied("Απάντηση", { program, env: { SSH_TTY: "/dev/x" }, write })).toBe(
      "terminal",
    );
    expect(sent).toEqual([copySequence("Απάντηση")]);
    // A program that is not there or fails leaves it to the terminal.
    expect(await copied("Α", { program: join(folder, "none"), env: {}, write })).toBe("terminal");
    expect(await copied("Α", { program: "/usr/bin/false", env: {}, write })).toBe("terminal");
    expect(await copied("x".repeat(MOST_COPIED + 1), { program: null, env: {}, write })).toBe(
      "too_long",
    );
    expect(sent).toHaveLength(3);
  });

  it("ends a program that never takes the words, and gives them to the terminal", async () => {
    const folder = join(shop.at.home, "copy-stuck");
    mkdirSync(folder, { recursive: true });
    const [program, place] = [join(folder, "waits"), join(folder, "pid")];
    const stays = `trap '' TERM\necho $$ > '${place}'\nexec /bin/sleep 600`;
    writeFileSync(program, `#!/bin/sh\n[ -e '${place}' ] || exit 0\n${stays}\n`);
    chmodSync(program, 0o700);
    // The first start of a new program can take a Mac under load many seconds, and the shell has to have written its number before the end
    // comes. So this very program starts once before, and ends at once.
    await copied("Α", { program, env: {}, write: null, patienceMs: 60_000 });
    writeFileSync(place, "");
    const sent: string[] = [];
    const write = (piece: string) => sent.push(piece);
    expect(await copied("Απάντηση", { program, env: {}, write, patienceMs: 3_000 })).toBe(
      "terminal",
    );
    expect(sent).toEqual([copySequence("Απάντηση")]);
    const pid = Number(readFileSync(place, "utf8"));
    expect(pid).toBeGreaterThan(1);
    expect(() => process.kill(pid, 0)).toThrow("ESRCH");
  });

  it("gives the copy program none of the environment of this process, but its language", async () => {
    const folder = join(shop.at.home, "copy-env");
    mkdirSync(folder, { recursive: true });
    const program = join(folder, "takes");
    const place = join(folder, "taken");
    writeFileSync(program, `#!/bin/sh\nenv > '${place}'\n`);
    chmodSync(program, 0o700);
    const name = "HARNESS_TEST_KEPT_OUT";
    process.env[name] = `marker-${"ζ".repeat(3)}`;
    try {
      const ways = { program, env: {}, write: null, patienceMs: 60_000 };
      expect(await copied("Απάντηση", ways)).toBe("program");
    } finally {
      delete process.env[name];
    }
    const seen = readFileSync(place, "utf8");
    // Booleans only: a failing text assertion would print the environment of this process in full.
    expect(seen.includes("LC_ALL=en_US.UTF-8")).toBe(true);
    expect(seen.includes(name)).toBe(false);
  });

  it("gets the last answer with /copy, and an earlier one with a number", async () => {
    await shop.scene([says(text("Πρώτη απάντηση.")), says(text(`Δεύτερη\u0007: ${STORED}`))]);
    const one = await screen();
    const { desk, copies } = one;
    await desk.submit("/copy");
    expect(one.lines.at(-1)).toContain("there is no answer yet");
    for (const [goal, count] of [
      ["Ένα", 1],
      ["Δύο", 2],
    ] as const) {
      await desk.submit(goal);
      await until(() => desk.task === null && answers(one) === count);
      await desk.submit("/copy 9");
      const all = count === 1 ? "only one answer" : "only 2 answers";
      expect(one.lines.at(-1)).toContain(`this conversation has ${all}`);
    }
    await desk.submit("/copy");
    await desk.submit("/copy 2");
    expect(copies).toEqual(["Δεύτερη␇: ***", "Πρώτη απάντηση."]);
    expect(one.lines.at(-1)).toContain("the answer is in the clipboard");
    await desk.submit("/copy 3");
    expect(one.lines.at(-1)).toContain("this conversation has only 2 answers");
    await desk.submit("/copy x");
    expect(one.lines.at(-1)).toContain("/copy 2");
    expect(copies).toHaveLength(2);
  });

  it("copies the last words of a task, also when a call came between two of them", async () => {
    await shop.scene([
      calls(text("Πρώτο κείμενο."), call("c1", "read"), args({ path: "a.txt" })),
      says(text("Τελευταίο κείμενο.")),
    ]);
    const one = await screen();
    await one.desk.submit("Διάβασε το a.txt");
    await until(() => one.desk.task === null && answers(one) === 1);
    await one.desk.submit("/copy");
    expect(one.copies).toEqual(["Τελευταίο κείμενο."]);
  });

  it("and /export writes the conversation on the screen", async () => {
    await shop.scene([says(text("Απάντηση."))]);
    const one = await screen();
    await one.desk.submit("Ερώτηση");
    await until(() => one.desk.task === null && answers(one) === 1);
    await one.desk.submit("/export η συνομιλία μου.md");
    const place = shop.inProject("η συνομιλία μου.md");
    await until(() => existsSync(place));
    expect(readFileSync(place, "utf8")).toContain("Ερώτηση");
    await one.desk.submit("/export");
    expect(one.of("page").at(-1)?.text).toContain("Απάντηση.");
    // No shell stands between the person and the name here, so nobody else writes the home in its place.
    await one.desk.submit("/export ~/από-το-σπίτι.md");
    await until(() => existsSync(join(shop.env.HOME ?? "", "από-το-σπίτι.md")));
  });
});
