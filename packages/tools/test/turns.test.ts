import { describe, expect, it } from "vitest";
import { Turns } from "../src/run/turns.ts";

describe("the order of calls that begin together", () => {
  it("lets reads run side by side up to the width, and each change alone, as they came", async () => {
    const turns = new Turns(2);
    const log: string[] = [];
    let reading = 0;
    let widest = 0;
    let changing = false;
    const work = (name: string, change: boolean) =>
      turns.run(change, async () => {
        expect(changing).toBe(false);
        if (change) {
          expect(reading).toBe(0);
          changing = true;
        } else {
          reading += 1;
          widest = Math.max(widest, reading);
        }
        log.push(name);
        await new Promise((done) => setTimeout(done, 5));
        if (change) changing = false;
        else reading -= 1;
      });
    await Promise.all([
      work("r1", false),
      work("r2", false),
      work("r3", false),
      work("c1", true),
      work("r4", false),
      work("c2", true),
      work("r5", false),
    ]);
    expect(log).toEqual(["r1", "r2", "r3", "c1", "r4", "c2", "r5"]);
    expect(widest).toBe(2);
  });

  it("goes on after one that failed", async () => {
    const turns = new Turns(1);
    const bad = turns.run(true, async () => {
      throw new Error("λάθος");
    });
    const good = turns.run(false, async () => "after");
    await expect(bad).rejects.toThrow("λάθος");
    expect(await good).toBe("after");
  });
});
