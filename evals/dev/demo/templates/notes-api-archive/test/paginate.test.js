import { test } from "node:test";
import assert from "node:assert/strict";
import { paginate } from "../src/paginate.js";

const notes = ["α", "β", "γ", "δ", "ε", "ζ", "η"];

test("a full first page keeps all three notes", () => {
  assert.deepEqual(paginate(notes, 1, 3), ["α", "β", "γ"]);
});

test("the second page starts after the first", () => {
  assert.deepEqual(paginate(notes, 2, 3), ["δ", "ε", "ζ"]);
});

test("a short last page keeps what is left", () => {
  assert.deepEqual(paginate(notes, 3, 3), ["η"]);
});
