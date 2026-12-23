import { test } from "node:test";
import assert from "node:assert/strict";
import { readFlag } from "../src/env.ts";

test("false-like values turn a flag off", () => {
  assert.equal(readFlag({ F: "false" }, "F"), false);
  assert.equal(readFlag({ F: "0" }, "F"), false);
  assert.equal(readFlag({ F: "No " }, "F"), false);
  assert.equal(readFlag({ F: "OFF" }, "F"), false);
});

test("an empty value is off and other text is on", () => {
  assert.equal(readFlag({ F: "" }, "F"), false);
  assert.equal(readFlag({ F: "yes" }, "F"), true);
});
