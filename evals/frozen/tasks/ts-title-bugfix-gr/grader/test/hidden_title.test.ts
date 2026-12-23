import { test } from "node:test";
import assert from "node:assert/strict";
import { titleCase } from "../src/title.ts";

test("the rest of each word is lower case", () => {
  assert.equal(titleCase("hELLO wORLD"), "Hello World");
});

test("spaces are kept, including doubled and leading ones", () => {
  assert.equal(titleCase("a  b"), "A  B");
  assert.equal(titleCase(" a "), " A ");
  assert.equal(titleCase("   "), "   ");
  assert.equal(titleCase(""), "");
});

test("long words are also lower cased after the first letter", () => {
  assert.equal(titleCase("sTRAWBERRY jAM"), "Strawberry Jam");
});

test("a hyphen or an apostrophe does not start a new word", () => {
  assert.equal(titleCase("well-known twenty-one"), "Well-known Twenty-one");
  assert.equal(titleCase("it's JACK'S-BOX"), "It's Jack's-box");
});

test("a single letter is a capital", () => {
  assert.equal(titleCase("a"), "A");
  assert.equal(titleCase("A"), "A");
  assert.equal(titleCase("x y z"), "X Y Z");
});

test("digits stay and the first letter after them is lower case", () => {
  assert.equal(titleCase("2ND PLACE"), "2nd Place");
  assert.equal(titleCase("3D-PRINT"), "3d-print");
});

test("Greek words get a capital and keep their accents", () => {
  assert.equal(titleCase("ΕΛΛΆΔΑ"), "Ελλάδα");
  assert.equal(titleCase("άλλος κόσμος"), "Άλλος Κόσμος");
  assert.equal(titleCase("ΚΌΣΜΟΣ"), "Κόσμος");
});

test("Greek and Latin words in one text", () => {
  assert.equal(titleCase("it's ΑΛΦΑ beta"), "It's Αλφα Beta");
});

test("Latin letters with accents get their capital", () => {
  assert.equal(titleCase("élan VITAL"), "Élan Vital");
  assert.equal(titleCase("ÉCOLE de MUSIQUE"), "École De Musique");
});

test("a letter outside the basic plane gets its capital too", () => {
  assert.equal(titleCase("𐐨bc"), "𐐀bc");
  assert.equal(titleCase("𐐀BC"), "𐐀bc");
});

test("many words are each handled on their own", () => {
  const cases: Array<[string, string]> = [
    ["one two three", "One Two Three"],
    ["tHE end", "The End"],
    ["a-b c", "A-b C"],
  ];
  for (const [text, want] of cases) {
    assert.equal(titleCase(text), want);
  }
});

test("the answer does not depend on earlier calls", () => {
  assert.equal(titleCase("hELLO"), "Hello");
  assert.equal(titleCase("a b"), "A B");
  assert.equal(titleCase("hELLO"), "Hello");
});
