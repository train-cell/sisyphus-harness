/** `sessions` says which conversation needs the person (extras §2). The program, the kernel and the runs are real, and the model is played. */

import { BRAND, ensureKernel, type RunSummary } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  kernelBinary,
  makeHome,
  removeHomes,
  stopKernelAt,
} from "../../protocol/test/client/support/real-kernel.ts";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { shortId } from "../src/runs.ts";
import { type Conversations, conversations } from "../src/show/standing.ts";
import { ACCOUNT_SESSION, openAccount } from "./support/account.ts";
import { killedAtWork, killedInCommand } from "./support/cut-off.ts";
import { cli } from "./support/terminal.ts";
import { down, many, Thinking, twoModels } from "./support/two-models.ts";
import { bash, Workshop } from "./support/workshop.ts";
import { until } from "./tui/support/desk.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(async () => {
  await shop.close();
  await removeHomes();
});

/** Up by so many lines, and away with everything below. */
const ESC = "\u001b";
const UP = new RegExp([ESC, "\\[(\\d+)A", ESC, "\\[J"].join(""), "g");

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
const listed = async () => (await shop.cli(["sessions", "--json"])).json() as Conversations;
/** The words of the newest task of each conversation, with how it stands. */
const stand = ({ sessions }: Conversations) =>
  sessions.map(({ now }) => [now.run?.goal, now.state, now.questions.length]);
/** A run that waits for an answer to its first call. */
const waits = (goal: string) => shop.cli(["run", goal, "--wait-minutes", "5"]);

describe("sessions", () => {
  it("puts the conversation that waits for the person first, with its question, although another one was used later", async () => {
    await shop.scene([bash("touch x"), says(text("Έγινε.")), says(text("Τέλος."))]);
    const going = waits("Φτιάξε το x");
    const code = await shop.questionCode();
    const { sessions } = await listed();
    expect(sessions[0]?.now).toMatchObject({
      ...{ state: "waits", run: { goal: "Φτιάξε το x" } },
      questions: [{ code, summary: expect.stringContaining("touch x") }],
    });
    // One that comes later and ends at once.
    const project = shop.root;
    await shop.scene([says(text("Ένα."))]);
    expect((await shop.cli(["run", "Πες κάτι"])).exit).toBe(0);
    expect(stand(await listed())).toEqual([
      ["Φτιάξε το x", "waits", 1],
      ["Πες κάτι", "ended", 0],
    ]);
    const { out } = await shop.cli(["sessions"]);
    const lines = out.trimEnd().split("\n");
    expect(lines[0]).toMatch(/\? waits for you .*Φτιάξε το x$/);
    expect(lines[1]).toMatch(new RegExp(`^    ${code} .*touch x`));
    expect(lines[2]).toMatch(/✓ succeeded .*Πες κάτι$/);
    const last = await listed();
    const { project_id } = last.sessions[1] ?? {};
    // Whoever asks for one project hears nothing of the question of the other one.
    const only = (await shop.cli(["sessions", "--json", "--project", `${project_id}`])).json();
    expect(stand(only as Conversations)).toEqual([["Πες κάτι", "ended", 0]]);
    expect((only as Conversations).questions).toEqual([]);
    expect(project).not.toBe(shop.root);
    expect((await shop.cli(["deny", code])).exit).toBe(0);
    await going;
    expect(stand(await listed()).every(([, state]) => state === "ended")).toBe(true);
  });

  it("fits into forty columns, and cuts none of the codes", async () => {
    await shop.scene([bash(`touch ${"μακρύ-όνομα-".repeat(8)}`), says(text("Έγινε."))]);
    const going = waits("Φτιάξε ένα αρχείο με πολύ μακρύ όνομα, και πες μου μετά πώς το λένε");
    const code = await shop.questionCode();
    const { out } = await shop.cli(["sessions"], { columns: 40, isTerminal: true });
    const lines = out.trimEnd().split("\n");
    expect(Math.max(...lines.map((line) => line.length))).toBeLessThanOrEqual(40);
    expect(lines[1]).toMatch(/^ {4}Φτιάξε ένα αρχείο/);
    expect(lines[2]).toMatch(new RegExp(`^    ${code} `));
    expect((await shop.cli(["deny", code])).exit).toBe(0);
    await going;
  });

  it("gives the question of a helper to the conversation that it helps, and lists none of its own", async () => {
    expect((await shop.cli(["flags", "set", "tools.helper", "on"])).exit).toBe(0);
    await shop.scene([
      calls(call("h1", "helper"), args({ question: "Τι έχει ο φάκελος;" })),
      calls(call("r1", "read"), args({ path: "../elsewhere.txt" })),
      says(text("Δεν μπορώ.")),
      says(text("Εντάξει.")),
    ]);
    const before = (await listed()).sessions.length;
    expect((await shop.cli(["run", "Ρώτα κάποιον"])).exit).toBe(0);
    const after = await listed();
    const { runs } = await shop.at.system.call("run.list", { limit: 500 });
    const helper = runs.find(({ parent_run_id }) => parent_run_id !== null);
    expect(helper).toBeDefined();
    expect(after.sessions).toHaveLength(before + 1);
    expect(after.sessions.map((one) => one.session_id)).not.toContain(helper?.session_id);
    expect((await shop.cli(["flags", "set", "tools.helper", "off"])).exit).toBe(0);
  });

  it("says that a conversation works when another model has taken its task over", async () => {
    const thinking = new Thinking();
    const { large } = await twoModels(shop, many(down(), 3), [says(text("Εγώ.", 1_000))], {
      takesTime: thinking,
    });
    const going = shop.cli(["run", "Πες κάτι άλλο"]);
    await until(() => large.player.requests.length === 1);
    const [first] = (await listed()).sessions;
    expect([first?.now.run?.goal, first?.now.state]).toEqual(["Πες κάτι άλλο", "works"]);
    thinking.goOn();
    expect((await going).exit).toBe(0);
    const { sessions } = await listed();
    const one = sessions.find(({ now }) => now.run?.goal === "Πες κάτι άλλο");
    expect(one?.now).toMatchObject({ state: "ended", run: { state: "succeeded" } });
  });

  it("calls a run quiet when nothing was heard of it for minutes, and never says that it works", async () => {
    await shop.scene([says(text("Ένα."))]);
    expect((await shop.cli(["run", "Πες κάτι"])).exit).toBe(0);
    const { system } = shop.at;
    // stands in: the kernel an hour later. The lists are the real ones, and only the state of the newest run is that of one at work.
    const later: typeof system.call = async (method, params) => {
      const result = await system.call(method, params);
      if (method !== "run.list") return result;
      const { runs } = result as { runs: { state: string }[] };
      if (runs[0] !== undefined) runs[0].state = "running";
      return result;
    };
    const of = (ms: number) => conversations({ call: later }, undefined, Date.now() + ms);
    expect((await of(0)).sessions[0]?.now.state).toBe("works");
    expect((await of(3_600_000)).sessions[0]?.now.state).toBe("quiet");
  });

  it("says of a run whose program was killed that it is gone, in every command, with the way on", async () => {
    const goal = "Σκέψου πολύ";
    const word = async (...words: readonly string[]) => (await shop.cli(words)).out;
    await shop.scene([says(text("Κανείς δεν ρώτησε."))]);
    const id = await killedAtWork(shop, goal, async (runId) => {
      expect(stand(await listed())[0]).toEqual([goal, "works", 0]);
      expect(await word("history", "--limit", "1")).toContain("· running");
      expect(await word("inspect", runId)).toContain("State: running");
    });
    const [first] = (await listed()).sessions;
    expect(first?.now).toMatchObject({ state: "gone", run: { run_id: id, is_lost: true } });
    const wayOn = `${BRAND.command} resume ${shortId({ run_id: id })}`;
    const told = `State: its program has ended without a word. To go on with it: ${wayOn}`;
    expect(await word("sessions", "--limit", "1")).toMatch(
      new RegExp(`\\? program gone.*\\n {4}to go on with it: ${wayOn}`),
    );
    expect(await word("history", "--limit", "1")).toContain("? program gone");
    expect(await word("inspect", id)).toContain(told);
    expect(await word("review", id)).toContain(told);
    expect((await shop.cli(["inspect", id, "--json"])).json()).toMatchObject({
      ...{ state: "running", is_lost: true },
    });
    // The way that they name is a way: another program goes on with the run and ends it.
    await shop.modelSays([says(text("Το σκέφτηκα."))]);
    const on = await shop.cli(["resume", id]);
    expect(on.exit, on.screen).toBe(0);
    expect((await listed()).sessions[0]?.now).toMatchObject({
      ...{ state: "ended", run: { state: "succeeded", is_lost: false } },
    });
    expect(await word("inspect", id)).not.toContain("its program has ended");
  });

  it("says of a run with an action whose end nobody knows just that, also when nobody works on it", async () => {
    await shop.scene([says(text("Κανείς δεν ρώτησε."))]);
    const id = await killedInCommand(shop, "Τρέξε κάτι μεγάλο");
    expect((await shop.at.system.call("run.review", { run_id: id })).is_lost).toBe(true);
    const word = async (...words: readonly string[]) => (await shop.cli(words)).out;
    expect(await word("history", "--limit", "1")).toContain("? reconciling");
    expect(await word("sessions", "--limit", "1")).toContain("nobody knows how one of its actions");
    const wayOn = `To go on with it: ${BRAND.command} resume ${shortId({ run_id: id })}`;
    for (const command of ["inspect", "review"])
      expect(await word(command, id)).toContain(
        `State: nobody knows how one of its actions has ended. ${wayOn}`,
      );
    expect((await shop.cli(["cancel", id])).exit).toBe(0);
  });

  it("says of the account of a part of the harness, in which nobody speaks, nowhere that its program is gone", async () => {
    const run_id = "evolve-one-0";
    await openAccount(shop.at.system, run_id, "Try one change.");
    const word = async (...words: readonly string[]) => (await shop.cli(words)).out;
    expect((await listed()).sessions.map((one) => one.session_id)).not.toContain(ACCOUNT_SESSION);
    expect(await word("history", "--all", "--limit", "1")).toMatch(/· accepted +Try one change\./);
    const { runs } = (await shop.cli(["history", "--all", "--json"])).json() as {
      runs: RunSummary[];
    };
    expect(runs.find((run) => run.run_id === run_id)).toMatchObject({ is_lost: false });
    for (const command of ["inspect", "review"]) {
      const said = await word(command, run_id);
      expect(said).toContain("State: accepted");
      expect(said).not.toContain(`${BRAND.command} resume`);
    }
    expect((await shop.cli(["cancel", run_id])).exit).toBe(0);
  });

  it("keeps the list new with --watch, one line for each change, until Ctrl-C", async () => {
    await shop.scene([bash("touch x"), says(text("Έγινε."))]);
    const stop = new AbortController();
    const watching = shop.cli(["sessions", "--watch", "--jsonl", "--limit", "1"], {
      interrupted: stop.signal,
    });
    await pause(1_000);
    const going = waits("Φτιάξε το x");
    const code = await shop.questionCode();
    await pause(5_000);
    expect((await shop.cli(["deny", code])).exit).toBe(0);
    await going;
    await pause(5_000);
    stop.abort();
    const { exit, out } = await watching;
    expect(exit).toBe(0);
    const told = out
      .trimEnd()
      .split("\n")
      .map((line) => stand(JSON.parse(line) as Conversations)[0]);
    expect(told.at(-1)).toEqual(["Φτιάξε το x", "ended", 0]);
    expect(told.filter((one) => one?.[1] === "waits")).toEqual([["Φτιάξε το x", "waits", 1]]);
    // Five seconds without a change are no line.
    expect(told.length).toBeLessThanOrEqual(5);
    expect((await shop.cli(["sessions", "--watch", "--json"])).exit).toBe(2);
  }, 60_000);

  it("draws the list in its place on a terminal, and writes no such signs with --plain", async () => {
    await shop.scene([bash("touch x"), says(text("Έγινε."))]);
    for (const more of [[], ["--plain"]]) {
      const stop = new AbortController();
      const words = ["sessions", "--watch", "--limit", "1", ...more];
      const watching = shop.cli(words, { interrupted: stop.signal, isTerminal: true });
      await pause(1_000);
      const going = waits(`Φτιάξε το x ${more.length}`);
      const code = await shop.questionCode();
      await pause(4_000);
      stop.abort();
      const { out } = await watching;
      expect(out).toContain(code);
      const ups = [...out.matchAll(UP)].map(([, height]) => Number(height));
      if (more.length > 0) expect(out).not.toContain("\u001b");
      else {
        // It goes up by exactly as many lines as it had written.
        const lists = out.replace(UP, "|again|").split("|again|");
        expect(ups.length).toBeGreaterThan(0);
        expect(ups).toEqual(lists.slice(0, -1).map((list) => list.split("\n").length - 1));
      }
      expect((await shop.cli(["deny", code])).exit).toBe(0);
      await going;
      await shop.modelSays([bash("touch x"), says(text("Έγινε."))]);
    }
  }, 60_000);

  it("says that the kernel does not answer, wakes it, and goes on", async () => {
    const home = await makeHome();
    await ensureKernel({ appHome: home, binary: kernelBinary() });
    const stop = new AbortController();
    const env = { APP_HOME: home, HARNESS_KERNEL_BIN: kernelBinary() };
    const watching = cli(["sessions", "--watch", "--jsonl"], { env, interrupted: stop.signal });
    await pause(1_500);
    await stopKernelAt(home);
    await pause(6_000);
    stop.abort();
    const { exit, out, err } = await watching;
    expect(exit).toBe(0);
    expect(out.trimEnd().split("\n").length).toBeLessThanOrEqual(2);
    if (err !== "")
      expect(err).toMatch(/the kernel does not answer .*\n.*the kernel answers again/);
    await stopKernelAt(home);
  }, 60_000);
});
