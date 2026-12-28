/**
 * `steps`: a model keeps the list of the steps of its task, and the person sees it (plan §7.2, H13). The command line, the kernel, the record and the
 * surfaces are the real ones. stands in: the replay server, for a real model, which would cost money.
 */
import type { ReplayServer } from "@harness/testkit";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { eventsOf } from "../src/runs.ts";
import { STEPS, stepsIn } from "../src/show/steps.ts";
import { startRun, untilNobodyAsks } from "./support/cut-off.ts";
import { flat, runsIn } from "./support/team.ts";
import { Workshop } from "./support/workshop.ts";
import { Opened } from "./tui/support/desk.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Έτοιμο."))]);
  await switched("tools.steps", "on");
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});
const switched = async (flag: string, value: "on" | "off") =>
  expect((await shop.cli(["flags", "set", flag, value])).exit).toBe(0);

type State = "open" | "now" | "done" | "dropped";
const list = (...states: readonly State[]) =>
  ["Διάβασε τον κώδικα", "Γράψε τη δοκιμή", "Τρέξε τα όλα"].map((words, at) => ({
    ...{ text: words, state: states[at] ?? "open" },
  }));
const keeps = (id: string, ...states: readonly State[]) =>
  calls(call(id, "steps"), args({ steps: list(...states) }));
const DONE = says(text("Εντάξει."));
const toolsOf = (server: ReplayServer, at: number): string[] =>
  (server.player.requests[at]?.request.tools ?? []).map(({ name }) => name);
const heard = (server: ReplayServer, at: number): string =>
  server.player.requests[at]?.request.messages.at(-1)?.text ?? "";
const newest = async () => (await runsIn(shop)).findLast((run) => run.parent_run_id === null);
const TIMELINE = "../../../apps/web/src/run/timeline.ts";

describe("steps", () => {
  it("is not there without its switch, and with deferral only one line of it is", async () => {
    await switched("tools.steps", "off");
    const off = await shop.scene([DONE]);
    expect((await shop.cli(["run", "Κάτι"])).exit).toBe(0);
    expect(toolsOf(off, 0)).not.toContain("steps");
    await switched("tools.steps", "on");
    const on = await shop.scene([DONE]);
    expect((await shop.cli(["run", "Κάτι"])).exit).toBe(0);
    expect(toolsOf(on, 0)).toContain("steps");
    await switched("tools.deferral", "on");
    try {
      const short = await shop.scene([DONE]);
      expect((await shop.cli(["run", "Κάτι"])).exit).toBe(0);
      expect(toolsOf(short, 0)).not.toContain("steps");
    } finally {
      await switched("tools.deferral", "off");
    }
  });

  it("shows the person the list, then only what is different, and inspect has it as it stands", async () => {
    const server = await shop.scene([keeps("s1", "now"), keeps("s2", "done", "now"), DONE]);
    const ran = await shop.cli(["run", "Μεγάλη δουλειά", "-m", "plan"], { columns: 60 });
    expect(ran.exit, flat(ran)).toBe(0);
    const lines = ran.out.split("\n").filter((line) => /^ {2}[→✓·–] /u.test(line));
    expect(lines, JSON.stringify([ran.out, ran.err])).toEqual([
      "  → Διάβασε τον κώδικα",
      "  · Γράψε τη δοκιμή",
      "  · Τρέξε τα όλα",
      "  ✓ Διάβασε τον κώδικα",
      "  → Γράψε τη δοκιμή",
    ]);
    expect(heard(server, 2)).toContain("Kept: 1 of 3 done.");

    const told = await shop.cli(["inspect", "last"]);
    expect(told.out).toContain("Steps · 1 of 3 done\n  ✓ Διάβασε τον κώδικα\n  → Γράψε τη δοκιμή");
    const { steps } = (await shop.cli(["inspect", "last", "--json"])).json() as { steps: unknown };
    expect(steps).toEqual(list("done", "now"));
  });

  it("stands in the record, so whoever goes on with the run finds it", async () => {
    const server = await shop.scene(
      [
        keeps("s1", "done", "now"),
        says(text("Ποτέ.", 60_000)),
        calls(call("s2", "steps"), args({})),
        DONE,
      ],
      { sleep: untilNobodyAsks },
    );
    const { child, gone } = startRun(shop, "Μεγάλη δουλειά", ["-m", "plan"]);
    const thinks = () => expect(server.player.requests).toHaveLength(2);
    await vi.waitFor(thinks, { timeout: 30_000, interval: 20 });
    child.kill("SIGKILL");
    await gone;
    const goesOn = async () => {
      const again = await shop.cli(["resume", "last"]);
      expect(again.exit, flat(again)).toBe(0);
    };
    await vi.waitFor(goesOn, { timeout: 30_000, interval: 500 });
    expect(heard(server, server.player.requests.length - 1)).toContain(
      "[x] Διάβασε τον κώδικα\n[>] Γράψε τη δοκιμή\n[ ] Τρέξε τα όλα",
    );
  });

  it("is the same list in the interface and on the page, out of the same event", async () => {
    await shop.scene([keeps("s1", "now"), keeps("s2", "dropped", "done"), DONE]);
    const at = new Opened(shop);
    try {
      await at.desk.open(undefined);
      await at.desk.submit("Μεγάλη δουλειά");
      expect(at.view.steps).toEqual(list("dropped", "done"));
      const notes = at.lines.filter((line) => /^note: [→✓·–] /u.test(line));
      expect(notes).toHaveLength(5);
      expect(notes.at(-1)).toBe("note: ✓ Γράψε τη δοκιμή");
      // The next task begins without a list.
      await shop.modelSays([DONE]);
      await at.desk.submit("Κάτι άλλο");
      expect(at.view.steps).toEqual([]);
    } finally {
      await at.desk.close(5_000);
      await at.kernel.close();
    }
    const runs = (await runsIn(shop)).filter((run) => run.parent_run_id === null);
    const batch: object[] = [];
    for await (const event of eventsOf(shop.at.system, runs.at(-2)?.run_id ?? ""))
      batch.push({ type: "event", event });
    // Loaded by a path in a variable: the web's files need the browser's types, which this package's check does not have.
    const { NOTHING, reduce } = (await import(TIMELINE)) as {
      NOTHING: { readonly steps: unknown };
      reduce(before: object, batch: readonly object[]): { readonly steps: unknown };
    };
    expect(NOTHING.steps).toEqual([]);
    expect(reduce(NOTHING, batch).steps).toEqual(list("dropped", "done"));
  });

  it("takes only steps out of a record that somebody else has written", async () => {
    const strange = [null, 3, { text: 4, state: "done" }, { text: "α\nβ", state: "done" }];
    const more = [...strange, { text: "γ", state: "perhaps" }, { text: " ", state: "open" }];
    expect(stepsIn({ phase: STEPS, steps: more })).toEqual([{ text: "α β", state: "done" }]);
    expect(stepsIn({ phase: STEPS, steps: "none" })).toBeNull();
    expect(stepsIn({ phase: "asks", steps: [] })).toBeNull();
    const { NOTHING, reduce } = (await import(TIMELINE)) as {
      NOTHING: object;
      reduce(before: object, batch: readonly object[]): { readonly steps: { text: string }[] };
    };
    const event = {
      ...{ run_seq: 1, event_type: "status", ts_utc: "2026-12-28T10:00:00.000Z" },
      payload: { phase: STEPS, steps: more },
    };
    expect(reduce(NOTHING, [{ type: "event", event }]).steps).toHaveLength(1);
  });

  it("is not for a helper, whose work is one question", async () => {
    await switched("tools.helper", "on");
    try {
      const server = await shop.scene([
        calls(call("h1", "helper"), args({ question: "Τι γράφει;" })),
        says(text("Ένα.")),
        DONE,
      ]);
      expect((await shop.cli(["run", "Ρώτα", "-m", "plan"])).exit).toBe(0);
      expect(toolsOf(server, 0)).toContain("steps");
      expect(toolsOf(server, 1)).not.toContain("steps");
      expect((await newest())?.state).toBe("succeeded");
    } finally {
      await switched("tools.helper", "off");
    }
  });
});
