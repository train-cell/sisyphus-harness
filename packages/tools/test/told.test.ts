/** What the kernel hears of a change: the bytes from the first to the last one that is another one, in whole signs (D240). */
import { describe, expect, it } from "vitest";
import { sha256Of } from "../src/files/text-file.ts";
import { editBetween, toldOf } from "../src/files/told.ts";

const applied = (before: string, after: string): string => {
  const { at, gone, text } = editBetween(Buffer.from(before), Buffer.from(after));
  const bytes = Buffer.from(before);
  // Whoever puts it in decodes both ends by themselves, so no sign may be cut in two.
  const decode = (part: Buffer) => new TextDecoder("utf-8", { fatal: true }).decode(part);
  return decode(bytes.subarray(0, at)) + text + decode(bytes.subarray(at + gone));
};

describe("the edit between two versions", () => {
  it("leads from the one to the other, whatever stands there", () => {
    const texts = [
      "",
      "a",
      "aa",
      "α",
      "ñ",
      "xα",
      "xñ",
      "αβ",
      "αγ",
      "βα",
      "😀",
      "😁",
      "x😀y",
      "x😁y",
      "δεύτερη\n",
      "δεύτερι\n",
    ];
    for (const before of texts)
      for (const after of texts)
        expect(applied(before, after), `${before} to ${after}`).toBe(after);
  });

  it("names only what is another one", () => {
    const edit = editBetween(Buffer.from("one\ntwo\nthree\n"), Buffer.from("one\n2\nthree\n"));
    expect(edit).toEqual({ at: 4, gone: 3, text: "2" });
    // These two letters begin with the same byte.
    expect(editBetween(Buffer.from("α"), Buffer.from("β"))).toEqual({ at: 0, gone: 2, text: "β" });
  });
});

it("leaves a text away that has no room, and says so", () => {
  const version = (path: string, text: string) => {
    const bytes = Buffer.from(text);
    return { path, before: null, after: { bytes, sha256: sha256Of(bytes) } };
  };
  const told = toldOf(
    [version("/a", "x".repeat(50)), version("/b", "y".repeat(90)), version("/c", "z")],
    100,
  );
  expect(told.get("/a")?.edit?.text).toHaveLength(50);
  const { after } = version("/b", "y".repeat(90));
  expect(told.get("/b")).toEqual({
    before_sha256: null,
    after_sha256: after.sha256,
    why: "too_large",
  });
  expect(told.get("/c")?.edit?.text).toBe("z");
});
