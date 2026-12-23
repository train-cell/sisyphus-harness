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

test("the limit counts the characters of the slug, not of the title", () => {
  // The slug is "a-bc"; the title's first three characters are "a ,".
  assert.equal(slugify("a ,,,, bc", 3), "a-b");
});

test("a limit equal to or above the slug length changes nothing", () => {
  assert.equal(slugify("hello world", 11), "hello-world");
  assert.equal(slugify("hello world", 12), "hello-world");
  assert.equal(slugify("short title", 1000000), "short-title");
});

test("a limit one below the slug length cuts inside the last word", () => {
  assert.equal(slugify("hello world", 10), "hello-worl");
});

test("a limit of zero gives an empty slug", () => {
  assert.equal(slugify("Hello World", 0), "");
});

test("each limit from 1 to 11 cuts the slug by its own length", () => {
  const expected = [
    "h",
    "he",
    "hel",
    "hell",
    "hello",
    "hello",
    "hello-w",
    "hello-wo",
    "hello-wor",
    "hello-worl",
    "hello-world",
  ];
  expected.forEach((want, index) => {
    assert.equal(slugify("Hello, World!", index + 1), want);
  });
});

test("a limit does not stay for the next call", () => {
  assert.equal(slugify("Hello World", 3), "hel");
  assert.equal(slugify("Hello World"), "hello-world");
});

test("Greek letters are dropped before the limit is counted", () => {
  // The slug is "abc-def"; the first five characters of the title are Greek.
  assert.equal(slugify("Ελληνικά abc def", 5), "abc-d");
});

test("a limit that lands on a dash drops the dash", () => {
  assert.equal(slugify("ab cd", 3), "ab");
});

test("digits 0 to 9 are kept, each one of them", () => {
  assert.equal(slugify("0123456789"), "0123456789");
  assert.equal(slugify("Room 9 b2"), "room-9-b2");
  assert.equal(slugify("1 2 3 4 5 6 7 8 9", 17), "1-2-3-4-5-6-7-8-9");
});
