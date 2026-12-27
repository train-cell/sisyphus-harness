/**
 * `/again EVERY WORDS`: the same goal again, each time after a pause, while the person looks on (extras §4). The pauses are moved by
 * the test, not waited for: the desk takes its pauses from the timers that are passed in, and `Pauses` fires them one at a time.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { down, many } from "../support/two-models.ts";
import { Workshop } from "../support/workshop.ts";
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
    expect(pauses.pending).toBe(1);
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

  it("ends after three failures in a row, and says so", async () => {
    // A run that the provider refuses takes three answers of it: one request and its two repeats.
    const { one, pauses } = await opened(many(down(), 9));
    await one.desk.submit("/again 1m Πες κάτι");
    for (let round = 0; round < 2; round += 1) {
      pauses.fire();
      await until(() => receipts(one.lines).length === round + 2);
    }
    expect(receipts(one.lines)).toEqual(["receipt: failed", "receipt: failed", "receipt: failed"]);
    expect(pauses.pending).toBe(0);
    expect(one.lines.join("\n")).toContain("three times in a row");
  });
});
