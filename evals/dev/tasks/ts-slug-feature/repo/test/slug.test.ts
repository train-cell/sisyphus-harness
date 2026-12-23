import { test } from "node:test";
import assert from "node:assert/strict";
import { slugify } from "../src/slug.ts";

test("words are joined with dashes", () => {
  assert.equal(slugify("Hello World"), "hello-world");
});
