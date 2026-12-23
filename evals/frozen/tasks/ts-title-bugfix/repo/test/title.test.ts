import { test } from "node:test";
import assert from "node:assert/strict";
import { titleCase } from "../src/title.ts";

test("two words", () => {
  assert.equal(titleCase("hello world"), "Hello World");
});
