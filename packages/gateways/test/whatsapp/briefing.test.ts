/**
 * The daily briefing of the assistant (plan §13 function 5, R5): what the owner asks for, and what the briefing says of the real kernel.
 */

import { SimClock } from "@harness/cron";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  BRIEFING_TEXT,
  briefingAskOf,
  briefingLines,
  MAX_BRIEFING_LINES,
} from "../../src/whatsapp/briefing.ts";
import { openHome, type TestHome } from "../support/kernel.ts";
import { makeCard } from "./cards.ts";

describe("what the owner asks about the briefing", () => {
  it("reads a time in English or Greek, with or without the words for every day", () => {
    expect(briefingAskOf("/briefing 08:00")).toEqual({ kind: "on", hour: 8, minute: 0 });
    expect(briefingAskOf("briefing every day at 8:30")).toEqual({
      kind: "on",
      hour: 8,
      minute: 30,
    });
    expect(briefingAskOf("/ενημέρωση 08:00")).toEqual({ kind: "on", hour: 8, minute: 0 });
    expect(briefingAskOf("ενημέρωση κάθε μέρα στις 07:15")).toEqual({
      kind: "on",
      hour: 7,
      minute: 15,
    });
  });

  it("reads off in both languages, and asks again for a request without a readable time", () => {
    expect(briefingAskOf("/briefing off")).toEqual({ kind: "off" });
    expect(briefingAskOf("/ενημέρωση όχι")).toEqual({ kind: "off" });
    expect(briefingAskOf("/briefing soon")).toBe("unclear");
    expect(briefingAskOf("/briefing 25:00")).toBe("unclear");
  });

  it("leaves free text alone: a sentence that begins with the word is the core's", () => {
    expect(briefingAskOf("briefing is due tomorrow")).toBeUndefined();
    expect(briefingAskOf("ενημέρωση για το έργο")).toBeUndefined();
    expect(briefingAskOf("yes")).toBeUndefined();
  });
});

const NOW = "2026-12-26T06:00:00Z";
let home: TestHome;
beforeEach(async () => {
  home = await openHome();
});
afterEach(() => home.close());

const said = (language: "en" | "el") =>
  briefingLines({
    kernel: home.system,
    clock: new SimClock(NOW),
    zone: "Europe/Athens",
    savedReminders: [],
    language,
  });

describe("what the briefing says", () => {
  it("says a quiet day in words", async () => {
    const lines = await said("en");
    expect(lines).toContain("Nothing waits for your answer.");
    expect(lines).toContain("No run has ended since yesterday.");
    expect(BRIEFING_TEXT).toBe("assistant briefing");
  });

  it("says what a question is about in the words of a person, and nothing that stands in it", async () => {
    await makeCard(home, "cp a b");
    expect(await said("en")).toContain("Waiting for your answer: a step of a task.");
    const greek = await said("el");
    expect(greek).toContain("Περιμένει την απάντησή σου: ένα βήμα μιας εργασίας.");
    expect(greek.join()).not.toMatch(/cp a b|tool_exec/);
  });

  it("is at most twenty lines, and says how many more there are", async () => {
    for (let made = 0; made < 22; made += 1) await makeCard(home);
    const lines = await said("en");
    expect(lines).toHaveLength(MAX_BRIEFING_LINES + 1);
    expect(lines.at(-1)).toBe("and 5 more");
  });
});
