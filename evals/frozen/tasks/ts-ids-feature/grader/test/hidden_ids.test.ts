import { test } from "node:test";
import assert from "node:assert/strict";
import { isPrefix, makeId } from "../src/ids.ts";

test("makeId joins the prefix and eight hex digits", () => {
  assert.match(makeId("inv"), /^inv-[0-9a-f]{8}$/);
});

test("a prefix of eight letters is kept whole", () => {
  assert.match(makeId("abcdefgh"), /^abcdefgh-[0-9a-f]{8}$/);
});

test("two ids from the same prefix differ", () => {
  assert.notEqual(makeId("inv"), makeId("inv"));
});

test("two hundred ids from one prefix are all different", () => {
  const seen = new Set();
  for (let i = 0; i < 200; i++) seen.add(makeId("inv"));
  assert.equal(seen.size, 200);
});

test("the eight digits are not a counter", () => {
  const firsts = new Set();
  for (let i = 0; i < 200; i++) firsts.add(makeId("inv").slice(4, 5));
  assert.ok(firsts.size >= 8, `only ${firsts.size} different first digits`);
});

test("a bad prefix is rejected", () => {
  assert.throws(() => makeId("BAD"), Error);
  assert.throws(() => makeId(""), Error);
  assert.equal(isPrefix("ab"), true);
});

test("digits, spaces, dashes, nine letters and Greek letters are rejected", () => {
  for (const bad of ["abcdefghi", "a1", "in-v", "in v", "ιν", "Inv", " inv"]) {
    assert.throws(() => makeId(bad), Error, bad);
  }
});

test("makeId accepts exactly the prefixes that isPrefix accepts", () => {
  const candidates = ["a", "ab", "abcdefgh", "abcdefghi", "", "A", "a1", "a-b", "ιν", "inv "];
  for (const text of candidates) {
    if (isPrefix(text)) {
      assert.match(makeId(text), /^[a-z]{1,8}-[0-9a-f]{8}$/);
    } else {
      assert.throws(() => makeId(text), Error, JSON.stringify(text));
    }
  }
});

test("every one of a thousand ids has exactly the format", () => {
  for (let i = 0; i < 1000; i++) {
    assert.match(makeId("inv"), /^inv-[0-9a-f]{8}$/);
  }
});

test("every hex digit appears in every one of the eight positions", () => {
  const positions = Array.from({ length: 8 }, () => new Set());
  for (let i = 0; i < 1000; i++) {
    makeId("inv").slice(4).split("").forEach((ch, index) => positions[index].add(ch));
  }
  positions.forEach((seen, index) => assert.equal(seen.size, 16, `position ${index}`));
});

test("the eight digits use letters as well as digits", () => {
  let letters = 0;
  for (let i = 0; i < 1000; i++) {
    letters += makeId("inv").slice(4).replace(/[0-9]/g, "").length;
  }
  assert.ok(letters > 0, "no letter in 8000 digits");
});
