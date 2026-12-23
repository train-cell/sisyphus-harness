import { describe, expect, it } from "vitest";
import { CronError } from "../../src/errors.ts";
import { parseExpression } from "../../src/schedule/expression.ts";

const refusal = (text: string): string => {
  try {
    parseExpression(text);
  } catch (error) {
    if (error instanceof CronError) return `${error.code} ${error.message}`;
    throw error;
  }
  return "accepted";
};

describe("a five-field schedule", () => {
  it("has values, ranges, steps and lists", () => {
    const parsed = parseExpression("0,30 9-17/4 1-3,10 */6 1-5");
    expect(parsed.minutes).toEqual([0, 30]);
    expect(parsed.hours).toEqual([9, 13, 17]);
    expect(parsed.days).toEqual([1, 2, 3, 10]);
    expect(parsed.months).toEqual([1, 7]);
    expect(parsed.weekdays).toEqual([1, 2, 3, 4, 5]);
  });

  it("takes names of months and days and stores them as numbers", () => {
    expect(parseExpression("0 9 * jan,JUL Mon-Fri").text).toBe("0 9 * 1,7 1-5");
    expect(parseExpression("0 9 * * FRI-SUN").weekdays).toEqual([0, 5, 6]);
    expect(parseExpression("0 9 * * sun").text).toBe("0 9 * * 0");
  });

  it("takes 0 and 7 for Sunday", () => {
    expect(parseExpression("0 9 * * 7").weekdays).toEqual([0]);
    expect(parseExpression("0 9 * * 0,7").weekdays).toEqual([0]);
    expect(parseExpression("0 9 * * 5-7").weekdays).toEqual([0, 5, 6]);
  });

  it("does not mind extra spaces, and what it stores passes the contract", () => {
    const { text } = parseExpression("  */5\t *  * *   * ");
    expect(text).toBe("*/5 * * * *");
    expect(text).toMatch(/^[0-9*/,-]{1,64}( [0-9*/,-]{1,64}){4}$/);
  });

  it.each([
    ["", "five fields"],
    ["0 9 * *", "five fields"],
    ["0 0 9 * * *", "five fields"],
    ["@daily", "five fields"],
    ["60 * * * *", "minute"],
    ["0 24 * * *", "hour"],
    ["0 9 0 * *", "day of the month"],
    ["0 9 32 * *", "day of the month"],
    ["0 9 * 13 *", "month"],
    ["0 9 * * 8", "weekday"],
    ["0 9 * foo *", "month"],
    ["jan 9 * * *", "minute"],
    ["*/0 * * * *", "step"],
    ["*/90 * * * *", "step"],
    ["5/15 * * * *", "5-59/15"],
    ["50-10 * * * *", "50-10"],
    ["1,,2 * * * *", "minute"],
    ["1- * * * *", "minute"],
    ["-5 * * * *", "minute"],
    ["1.5 * * * *", "minute"],
    ["0 9 L * *", "day of the month"],
    ["0 9 * * 5#2", "weekday"],
    ["0 9 ? * *", "day of the month"],
    ["٣ 9 * * *", "minute"],
    ["κάθε μέρα στις 9 το πρωί", "five fields"],
  ])("refuses %j and names the place", (text, named) => {
    expect(refusal(text)).toMatch(/^ERR_CRON_EXPRESSION /);
    expect(refusal(text)).toContain(named);
  });

  it("refuses a day that no month has, because it would never run", () => {
    expect(refusal("0 9 31 2 *")).toMatch(/^ERR_CRON_NEVER /);
    expect(refusal("0 9 30,31 feb *")).toMatch(/^ERR_CRON_NEVER /);
    expect(refusal("0 9 31 4,6,9,11 *")).toMatch(/^ERR_CRON_NEVER /);
    expect(refusal("0 9 29 2 *")).toBe("accepted");
    // The weekday alone is enough here.
    expect(refusal("0 9 31 2 1")).toBe("accepted");
  });

  it("does not hang on a very long text", () => {
    expect(refusal(`${"1,".repeat(100_000)}1 * * * *`)).toMatch(/^ERR_CRON_EXPRESSION /);
  });
});
