/** The text of a run reaches the caller whole and in order, or the caller hears that it is not whole (plan H9, C). */
import { spawnSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { count, Lab } from "../../../bff/test/support/lab.ts";
import { type Told, tell } from "../../src/openai/follow.ts";

const SAYS = new URL("../support/says-main.ts", import.meta.url).pathname;
let lab: Lab;
beforeAll(async () => {
  lab = await Lab.open();
});
afterAll(() => lab.close());

const textOf = (all: readonly Told[]): string =>
  all.map((one) => (one.kind === "text" ? one.text : "")).join("");
const numbers = (first: number, last: number): string =>
  Array.from({ length: last - first + 1 }, (_, at) => `${first + at} `).join("");

/** Reads until the text has these words, and leaves the reader open. */
async function readTo(told: AsyncIterator<Told, void>, words: string): Promise<Told[]> {
  const seen: Told[] = [];
  while (!textOf(seen).includes(words)) {
    const step = await told.next();
    if (step.done === true) throw new Error(`it ended after "${textOf(seen)}"`);
    seen.push(step.value);
  }
  return seen;
}

describe("the text of a run", () => {
  it("has no hole when the caller was so slow that the kernel left events out", async () => {
    const worker = await lab.run("run-slow");
    await worker.says("0 ");
    const stop = new AbortController();
    const told = tell(lab.at.system, "run-slow", stop.signal);
    await readTo(told, "0 ");
    const { status, stderr } = spawnSync(process.execPath, [SAYS], {
      encoding: "utf8",
      env: {
        ...process.env,
        ...{ GW_APP_HOME: lab.at.home, GW_RUN: "run-slow", GW_FROM: "1", GW_TO: "6000" },
      },
    });
    expect([status, stderr]).toEqual([0, ""]);
    expect(textOf(await readTo(told, " 6000 "))).toBe(numbers(1, 6_000));
    await worker.says("μετά");
    expect(textOf(await readTo(told, "μετά"))).toBe("μετά");
    stop.abort();
    expect(await told.next()).toEqual({ done: true, value: undefined });
  });

  it("goes on without a hole and without a repetition after the kernel was killed", async () => {
    const worker = await lab.run("run-killed");
    await worker.says(...count(5, "πριν"));
    const told = tell(lab.at.system, "run-killed", new AbortController().signal);
    const before = await readTo(told, "πριν 5 ");
    const next = told.next();
    await lab.crash();
    await lab.start();
    await worker.says(...count(5, "μετά"));
    const first = await next;
    const after = [...(first.done ? [] : [first.value]), ...(await readTo(told, "μετά 5 "))];
    expect(textOf([...before, ...after])).toBe([...count(5, "πριν"), ...count(5, "μετά")].join(""));
    await worker.ends();
    expect((await told.next()).value).toMatchObject({ kind: "end", run: { state: "cancelled" } });
  });

  it("is no answer when a part of it is not in the record any more", async () => {
    const worker = await lab.run("run-gone");
    await worker.says(...count(30));
    lab.ledger("DELETE FROM stream_events WHERE run_id = ? AND run_seq <= 20", "run-gone");
    const told = tell(lab.at.system, "run-gone", new AbortController().signal);
    await expect(told.next()).rejects.toMatchObject({ code: "ERR_TEXT_GONE" });
  });
});
