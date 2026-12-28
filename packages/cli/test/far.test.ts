/** How far a long call is (plan H13), in the output of a run without a screen, in both languages. */
import { PassThrough } from "node:stream";
import { setImmediate as nextTurn } from "node:timers/promises";
import { expect, it } from "vitest";
import { Output } from "../src/output.ts";
import { EventLines } from "../src/show/events.ts";
import { farText } from "../src/show/far.ts";
import { plainLook } from "../src/show/look.ts";
import { told } from "./tui/support/events.ts";

const far = { phase: "call_progress", turn: 1, call: "c", tool: "mcp__demo__far" };

it("is one line of the output, as wide as the screen at the most, and none when no number is in it", async () => {
  const out = new PassThrough();
  let printed = "";
  out.on("data", (piece: Buffer) => {
    printed += piece.toString("utf8");
  });
  const look = plainLook(40, "en");
  const lines = new EventLines(new Output("human", out, new PassThrough()), look, false);
  const events = told();
  lines.show(events("status", { ...far, done: 4, of: 10, text: `reads ${"x".repeat(90)}` }));
  lines.show(events("status", { ...far, done: null, text: "nothing" }));
  await nextTurn();
  expect(printed).toMatch(/^· mcp__demo__far: 40 %, reads x+…\n$/u);
  expect(printed.trimEnd().length).toBeLessThanOrEqual(40);
});

it("knows a share, a count without an end, and nothing else", () => {
  expect(farText({ ...far, done: 1, of: 3 }, "el")).toBe("33 %");
  expect(farText({ ...far, done: 17 }, "el")).toBe("17 ως τώρα");
  expect(farText({ ...far, done: 17, of: 0 }, "en")).toBe("17 so far");
  // Whatever stands in the record, no order for the terminal comes out of it.
  const hostile = farText({ ...far, done: 1, of: 2, text: "\u001b[2Jreads\nmore" }, "en") ?? "";
  expect(hostile).toMatch(/^50 %, .*reads more$/u);
  expect(hostile).not.toContain("\u001b");
  expect(farText({ phase: "job", done: 1, of: 2 }, "en")).toBeNull();
});
