/**
 * Why evolution waits now (plan §15 "automatic background evolution pause badges"): the reasons that the computer gives for background work
 * to wait, and the money of the month when it is used up. One function gives them to the monitor and to the pages of learning.
 */
import { describe, expect, it } from "vitest";
import { evolutionPausesOf } from "../src/evolution-pause.ts";

describe("why evolution waits", () => {
  it("names each reason that the computer gives, in the order that it gives them", () => {
    expect(evolutionPausesOf(["foreground", "memory"], null)).toEqual(["foreground", "memory"]);
  });

  it("names the money of the month when it is used up, and says nothing while that is not known", () => {
    expect(evolutionPausesOf([], { limit_usd: 20, left_usd: 0 })).toEqual(["money"]);
    expect(evolutionPausesOf([], { limit_usd: 20, left_usd: -1.5 })).toEqual(["money"]);
    expect(evolutionPausesOf([], { limit_usd: 20, left_usd: 3.5 })).toEqual([]);
    expect(evolutionPausesOf([], { limit_usd: 20, left_usd: null })).toEqual([]);
    // With no limit of money set, nothing can be used up.
    expect(evolutionPausesOf([], { limit_usd: null, left_usd: 0 })).toEqual([]);
  });

  it("is empty while nothing waits and the money is there, so that no mark is shown", () => {
    expect(evolutionPausesOf([], null)).toEqual([]);
    expect(evolutionPausesOf([], { limit_usd: 20, left_usd: 12 })).toEqual([]);
  });

  it("gives the money after the reasons of the computer", () => {
    expect(evolutionPausesOf(["heat"], { limit_usd: 5, left_usd: 0 })).toEqual(["heat", "money"]);
  });
});
