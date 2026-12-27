/**
 * One answer for whoever asks within a time (plan §15: the server keeps the last answer for two seconds, and one question is shared while
 * it is on its way). The clock is passed in, so the test waits for nothing.
 */
import { describe, expect, it } from "vitest";
import { briefly } from "../src/briefly.ts";

describe("one answer for whoever asks within two seconds", () => {
  it("shares a question that is on its way, and asks again only after the time", async () => {
    let clock = 0;
    let asked = 0;
    const once = briefly(
      2_000,
      async (who: number) => {
        asked += 1;
        return `${who}:${asked}`;
      },
      () => clock,
    );
    const answers = await Promise.all([once(1), once(2), once(3)]);
    expect(answers).toEqual(["1:1", "1:1", "1:1"]);
    clock = 1_999;
    expect(await once(4)).toBe("1:1");
    clock = 2_000;
    expect(await once(5)).toBe("5:2");
    expect(asked).toBe(2);
  });

  it("does not keep a question that failed, so that the next one asks again", async () => {
    let calls = 0;
    const once = briefly(
      2_000,
      async () => {
        calls += 1;
        if (calls === 1) throw new Error("the kernel did not answer");
        return calls;
      },
      () => 0,
    );
    await expect(once(undefined)).rejects.toThrow("the kernel did not answer");
    expect(await once(undefined)).toBe(2);
  });
});
