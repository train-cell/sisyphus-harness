/**
 * `/again EVERY WORDS`: the same goal again, each time after a pause, while the person looks on (extras §4). The pauses are moved by
 * the test, not waited for: the desk takes its pauses from the timers that are passed in, and `Pauses` fires them one at a time.
 */
import { renameSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { down, many } from "../support/two-models.ts";
import { bash, Workshop } from "../support/workshop.ts";
import { Opened, Pauses, until } from "./support/desk.ts";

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

async function opened(turns: unknown[]): Promise<{ one: Opened; pauses: Pauses }> {
  await shop.scene(turns);
  const pauses = new Pauses();
  const one = new Opened(shop, { pauses });
  open.push(one);
  await one.desk.open(undefined);
  return { one, pauses };
}

const goals = (lines: readonly string[]) => lines.filter((line) => line.startsWith("goal:"));
const receipts = (lines: readonly string[]) => lines.filter((line) => line.startsWith("receipt:"));

describe("/again EVERY WORDS", () => {
  it("runs the words now, and again after each pause, each as its own run", async () => {
    const { one, pauses } = await opened([says(text("Ένα.")), says(text("Δύο."))]);
    await one.desk.submit("/again 1m Πες κάτι");
    expect(goals(one.lines)).toEqual(["goal: Πες κάτι"]);
    // The task has ended, so the next one waits for its pause, and nothing else is waiting.
    expect(one.desk.task).toBeNull();
    expect(pauses.pending).toBe(1);
    expect(one.desk.again).toMatchObject({ every: 60_000, words: "Πες κάτι" });
    pauses.fire();
    await until(() => receipts(one.lines).length === 2);
    expect(goals(one.lines)).toEqual(["goal: Πες κάτι", "goal: Πες κάτι"]);
    await until(() => pauses.pending === 1);
  });

  it("is armed only when a task has ended: during a task there is no pause to fire", async () => {
    const { one, pauses } = await opened([says(text("Ένα."))]);
    const running = one.desk.submit("/again 1m Πες κάτι");
    expect(pauses.pending).toBe(0);
    await running;
    expect(pauses.pending).toBe(1);
  });

  it("does not take a pause shorter than one minute", async () => {
    const { one, pauses } = await opened([says(text("Ένα."))]);
    await one.desk.submit("/again 30s Πες κάτι");
    expect(goals(one.lines)).toEqual([]);
    expect(pauses.pending).toBe(0);
    expect(one.lines.join("\n")).toContain("1 minute");
  });

  it("stops with /again off, and no pause is left", async () => {
    const { one, pauses } = await opened([says(text("Ένα."))]);
    await one.desk.submit("/again 1m Πες κάτι");
    await one.desk.submit("/again off");
    expect(pauses.pending).toBe(0);
    expect(one.desk.again).toBeNull();
    pauses.fire();
    expect(goals(one.lines)).toEqual(["goal: Πες κάτι"]);
  });

  it("gives a goal of the person first, and then goes on after its own pause", async () => {
    const { one, pauses } = await opened([
      says(text("Ένα.")),
      says(text("Δύο.")),
      says(text("Τρία.")),
    ]);
    await one.desk.submit("/again 1m Πες κάτι");
    await one.desk.submit("Άλλο");
    expect(goals(one.lines)).toEqual(["goal: Πες κάτι", "goal: Άλλο"]);
    // The pause starts again after the goal of the person, not from the time of the first one.
    expect(pauses.pending).toBe(1);
    pauses.fire();
    await until(() => receipts(one.lines).length === 3);
    expect(goals(one.lines)).toEqual(["goal: Πες κάτι", "goal: Άλλο", "goal: Πες κάτι"]);
  });

  it("ends with the interface: no pause is left, and none fires afterwards", async () => {
    const { one, pauses } = await opened([says(text("Ένα."))]);
    await one.desk.submit("/again 1m Πες κάτι");
    await one.desk.close(5_000);
    expect(pauses.pending).toBe(0);
    expect(goals(one.lines)).toEqual(["goal: Πες κάτι"]);
  });

  it("ends with the task that the person stops, and with a stop between two of them", async () => {
    const { one, pauses } = await opened([says(text("Ένα.")), bash("touch x"), says(text("Δύο."))]);
    await one.desk.submit("/again 1m Πες κάτι");
    pauses.fire();
    await one.asks();
    expect(one.desk.stop()).toBe("stops");
    await until(() => one.desk.again === null);
    expect(pauses.pending).toBe(0);
    expect(one.lines.join("\n")).toContain("/again stops: the task was stopped");
    await until(() => one.desk.task === null);
    await one.desk.submit("/again 1m Πες άλλο");
    expect(pauses.pending).toBe(1);
    expect(one.desk.stop()).toBe("stops");
    expect([pauses.pending, one.desk.again]).toEqual([0, null]);
    expect(one.lines.at(-1)).toContain("/again stops: you have stopped it");
    // Nothing is left that a stop could end, so the next one leaves.
    expect(one.desk.stop()).toBe("nothing");
  });

  it("ends with a stop also when nothing else of the harness is at work between two of them", async () => {
    const { one, pauses } = await opened([says(text("Ένα."))]);
    await one.desk.submit("/again 1m Πες κάτι");
    // By then what the harness does of its own after a task has ended too.
    await setTimeout(1_500);
    expect(one.desk.stop()).toBe("stops");
    expect([pauses.pending, one.desk.again]).toEqual([0, null]);
  });

  it("ends when the money of the day is used up, and says so after the first time", async () => {
    shop.limits({ day: { max_tokens: 10 } });
    try {
      const { one, pauses } = await opened([says(text("Ένα."))]);
      await one.desk.submit("/again 1m Πες κάτι");
      expect([pauses.pending, one.desk.again]).toEqual([0, null]);
      expect(one.lines.join("\n")).toContain("/again stops: the money or the tokens");
    } finally {
      shop.limits({});
    }
  });

  it("does not count the failure of another goal of the person", async () => {
    const { one, pauses } = await opened([says(text("Ένα.")), ...many(down(), 9)]);
    await one.desk.submit("/again 1m Πες κάτι");
    for (const words of ["Άλλο", "Κι άλλο", "Και τρίτο"]) await one.desk.submit(words);
    expect(receipts(one.lines).slice(1)).toEqual(Array(3).fill("receipt: failed"));
    expect([pauses.pending, one.desk.again?.words]).toEqual([1, "Πες κάτι"]);
  });

  it("takes no pause longer than a day, which the clock of the program would not wait for", async () => {
    await shop.scene([says(text("Ένα."))]);
    // The real clock: a timer that is set too far ahead ends at once, and the next task with it.
    const one = new Opened(shop);
    open.push(one);
    await one.desk.open(undefined);
    for (const every of ["25h", "600h", "99999999999999999999999h", "86401s"]) {
      await one.desk.submit(`/again ${every} Πες κάτι`);
      expect(one.lines.at(-1)).toContain("the longest pause is 24 hours");
    }
    expect([one.desk.again, goals(one.lines)]).toEqual([null, []]);
  });

  it("does not go along to another project or another conversation", async () => {
    const { one, pauses } = await opened([says(text("Ένα.")), says(text("Δύο."))]);
    const before = shop.root;
    await one.desk.submit("/again 1m Πες κάτι");
    await one.desk.moveTo(before);
    expect([pauses.pending, one.desk.again]).toEqual([0, null]);
    expect(one.lines.at(-1)).toContain("/again stops: it belongs to the conversation before");
    await one.desk.submit("/again 1m Πες κάτι");
    await one.desk.goTo(one.desk.sessionId ?? "");
    expect([pauses.pending, one.desk.again]).toEqual([0, null]);
  });

  it("waits for another pause when something else is at work, and puts no words into the line of the person", async () => {
    const { one, pauses } = await opened([says(text("Ένα.")), says(text("Δύο."))]);
    await one.desk.submit("/again 1m Πες κάτι");
    const { promise, resolve } = Promise.withResolvers<void>();
    const working = one.desk.command(() => promise);
    pauses.fire();
    await until(() => pauses.pending === 1);
    expect(goals(one.lines)).toEqual(["goal: Πες κάτι"]);
    resolve();
    await working;
    // The project is gone when the pause ends, so nothing can begin.
    const { root } = shop;
    renameSync(root, `${root} away`);
    try {
      pauses.fire();
      await until(() => pauses.pending === 1 || one.desk.again === null);
      expect(one.givenBack).toEqual([]);
    } finally {
      renameSync(`${root} away`, root);
    }
  });

  it("says how long it is until the next one, and nothing of it while a task works", async () => {
    let now = 1_000_000;
    await shop.scene([says(text("Ένα."))]);
    const pauses = new Pauses();
    // stands in: a clock that the test moves, so that nobody waits ten minutes.
    const one = new Opened(shop, { pauses, clock: () => now });
    open.push(one);
    await one.desk.open(undefined);
    const working = one.desk.submit("/again 10m Πες κάτι");
    await until(() => one.desk.again !== null);
    expect(one.desk.again?.leftMs).toBeNull();
    await working;
    expect(one.desk.again?.leftMs).toBe(600_000);
    now += 599_500;
    expect(one.desk.again?.leftMs).toBe(500);
    now += 9_000;
    expect(one.desk.again?.leftMs).toBe(0);
  });

  it("ends after three failures in a row, and says so", async () => {
    // A run that the provider refuses takes three answers of it: one request and its two repeats.
    const { one, pauses } = await opened(many(down(), 9));
    await one.desk.submit("/again 1m Πες κάτι");
    for (let round = 0; round < 2; round += 1) {
      await until(() => pauses.pending === 1);
      pauses.fire();
      await until(() => receipts(one.lines).length === round + 2);
    }
    expect(receipts(one.lines)).toEqual(["receipt: failed", "receipt: failed", "receipt: failed"]);
    await until(() => one.desk.again === null);
    expect(pauses.pending).toBe(0);
    expect(one.lines.join("\n")).toContain("three times in a row");
  });
});
