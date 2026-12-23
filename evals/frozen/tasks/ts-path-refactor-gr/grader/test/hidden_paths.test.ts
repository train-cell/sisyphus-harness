import { test } from "node:test";
import assert from "node:assert/strict";
import { joinPath, trimSlashes } from "../src/paths.ts";

test("trimSlashes removes slashes at both ends of one part", () => {
  assert.equal(trimSlashes("/a/"), "a");
  assert.equal(trimSlashes("//x"), "x");
});

test("joinPath trims every part and drops empty ones", () => {
  assert.equal(joinPath(["/a/", "b"]), "a/b");
  assert.equal(joinPath(["", "x"]), "x");
});
