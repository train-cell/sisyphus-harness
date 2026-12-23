import { test } from "node:test";
import assert from "node:assert/strict";
import { titleCase } from "../src/title.ts";

test("the rest of each word is lower case", () => {
  assert.equal(titleCase("hELLO wORLD"), "Hello World");
});

test("spaces are kept, including doubled ones", () => {
  assert.equal(titleCase("a  b"), "A  B");
  assert.equal(titleCase(""), "");
});

test("long words are also lower cased after the first letter", () => {
  assert.equal(titleCase("sTRAWBERRY jAM"), "Strawberry Jam");
});
