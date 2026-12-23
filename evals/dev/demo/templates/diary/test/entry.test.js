import { test } from "node:test";
import assert from "node:assert/strict";
import { entry } from "../src/entry.js";

test("keeps Greek text and removes spaces around it", () => {
  assert.equal(entry("Δευτέρα", "  Ήσυχη μέρα "), "Δευτέρα: Ήσυχη μέρα");
});
