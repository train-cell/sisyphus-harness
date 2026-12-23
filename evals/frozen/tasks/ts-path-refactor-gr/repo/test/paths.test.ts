import { test } from "node:test";
import assert from "node:assert/strict";
import { joinPath } from "../src/paths.ts";

test("joins with one slash", () => {
  assert.equal(joinPath(["a", "/b"]), "a/b");
});
