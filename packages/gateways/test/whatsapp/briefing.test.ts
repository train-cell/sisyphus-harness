/**
 * The daily briefing of the assistant (plan §13 function 5, R5): what the owner asks for, and what the briefing says. Only the kernel and the
 * store are read, so the test gives a kernel that answers the calls the briefing makes, and nothing else.
 */

import type { KernelClient } from "@harness/protocol";
import { describe, expect, it } from "vitest";
import {
  BRIEFING_TEXT,
  briefingAskOf,
  briefingLines,
  MAX_BRIEFING_LINES,
} from "../../src/whatsapp/briefing.ts";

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

/** A kernel that answers the calls of the briefing with the given questions, and nothing more. */
function kernelWith(questions: number): KernelClient {
  const call = async (method: string): Promise<unknown> => {
    if (method === "trust.approval_list")
      return {
        questions: Array.from({ length: questions }, (_, index) => ({
          approval: { kind: `kind_${index}` },
        })),
      };
    if (method === "run.list") return { runs: [] };
    if (method === "cron.list") return { items: [], unreadable: [], next_cursor: null };
    throw new Error(`the briefing called ${method}`);
  };
  return { call } as unknown as KernelClient;
}

const clockAt = (iso: string) => ({ now: () => new Date(iso), monotonicMs: () => 0 });

describe("what the briefing says", () => {
  it("is at most twenty lines, and says how many more there are", async () => {
    const lines = await briefingLines({
      kernel: kernelWith(25),
      clock: clockAt("2026-12-26T06:00:00Z"),
      zone: "Europe/Athens",
      savedReminders: [],
      language: "en",
    });
    expect(lines).toHaveLength(MAX_BRIEFING_LINES + 1);
    expect(lines.at(-1)).toBe("and 8 more");
  });

  it("says a quiet day in words, without any line of a private text", async () => {
    const lines = await briefingLines({
      kernel: kernelWith(0),
      clock: clockAt("2026-12-26T06:00:00Z"),
      zone: "Europe/Athens",
      savedReminders: [],
      language: "en",
    });
    expect(lines).toContain("Nothing waits for your answer.");
    expect(lines).toContain("No run has ended since yesterday.");
    expect(lines.join("\n")).not.toContain("kind_");
    expect(BRIEFING_TEXT).toBe("assistant briefing");
  });
});
