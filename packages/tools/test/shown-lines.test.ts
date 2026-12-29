import { describe, expect, it } from "vitest";
import { ShownLines } from "../src/core/shown-lines.ts";

describe("what the model was shown of a version", () => {
  it("is not whole before any line of it was shown, and unknown versions are never whole", () => {
    const seen = new ShownLines();
    expect(seen.whole("v1")).toBe(false);
    seen.add("v1", 10, 1, 4);
    expect(seen.whole("v1")).toBe(false);
  });

  it("is a part as soon as one line was shown and another one was not, and an unknown version is no part", () => {
    const seen = new ShownLines();
    expect(seen.partly("v1")).toBe(false);
    seen.add("v1", 3, 1, 2);
    expect(seen.partly("v1")).toBe(true);
    seen.add("v1", 3, 3, 3);
    expect(seen.partly("v1")).toBe(false);
  });

  it("is whole when pages that came in any order and overlap cover every line", () => {
    const seen = new ShownLines();
    seen.add("v1", 10, 6, 10);
    seen.add("v1", 10, 3, 5);
    expect(seen.whole("v1")).toBe(false);
    seen.add("v1", 10, 2, 3);
    expect(seen.whole("v1")).toBe(false);
    seen.add("v1", 10, 1, 1);
    expect(seen.whole("v1")).toBe(true);
  });

  it("notes an empty range without showing a line, and a version of no lines is whole once noted", () => {
    const seen = new ShownLines();
    seen.add("v1", 3, 1, 0);
    expect(seen.whole("v1")).toBe(false);
    seen.add("v2", 0, 1, 0);
    expect(seen.whole("v2")).toBe(true);
  });

  it("keeps the versions apart", () => {
    const seen = new ShownLines();
    seen.add("old", 2, 1, 2);
    expect(seen.whole("old")).toBe(true);
    expect(seen.whole("new")).toBe(false);
  });
});
