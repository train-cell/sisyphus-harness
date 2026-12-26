/**
 * The gaps of a fork, as codes with their values (plan H13 "fork"): what a conversation does not have is named by what it is, and the
 * words are made from the code. A gap is never a 0 standing in for a thing that was not kept.
 */
import { describe, expect, it } from "vitest";
import { gapText, othersGap } from "../src/work/forking.ts";

describe("the gaps of a fork", () => {
  it("names the files that are in no commit, as a code with the paths in it", () => {
    const gaps = othersGap(["my notes.txt", "draft.md"]);
    expect(gaps).toEqual([{ code: "others_changed", paths: ["my notes.txt", "draft.md"] }]);
    expect(gapText(gaps[0] as never)).toContain("my notes.txt");
    expect(gapText(gaps[0] as never)).toContain("in no commit");
  });

  it("says nothing when nothing is missing", () => {
    expect(othersGap([])).toEqual([]);
  });

  it("names a commit that moved, with both commits short in the sentence", () => {
    const gap = {
      code: "base_moved",
      // biome-ignore lint/suspicious/noThenProperty: the gap's wire name is then (with now); a plain record of the gap, not a promise
      then: "aaaaaaaaaaaaaaaa",
      now: "bbbbbbbbbbbbbbbb",
      copied: false,
    } as const;
    expect(gapText(gap)).toContain("aaaaaaaaaaaa");
    expect(gapText(gap)).toContain("bbbbbbbbbbbb");
  });
});
