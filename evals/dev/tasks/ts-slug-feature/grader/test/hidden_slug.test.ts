import { test } from "node:test";
import assert from "node:assert/strict";
import { slugify } from "../src/slug.ts";

test("a limit cuts the slug and drops a dash left at the end", () => {
  assert.equal(slugify("Hello, World!", 5), "hello");
  assert.equal(slugify("a-b-c-d", 4), "a-b");
});

test("without a limit nothing is cut", () => {
  assert.equal(slugify("  Spaces   everywhere "), "spaces-everywhere");
  assert.equal(slugify("A very long title here"), "a-very-long-title-here");
});

test("empty and symbol-only titles give an empty slug", () => {
  assert.equal(slugify("", 3), "");
  assert.equal(slugify("!!!"), "");
});
