import { test } from "node:test";
import assert from "node:assert/strict";
import { joinPath, trimSlashes } from "../src/paths.ts";

test("trimSlashes removes slashes at both ends of one part", () => {
  assert.equal(trimSlashes("/a/"), "a");
  assert.equal(trimSlashes("//x"), "x");
});

test("joinPath trims every part and drops empty ones", () => {
  assert.equal(joinPath(["/a/", "b"]), "a/b");
  assert.equal(joinPath(["", "x"]), "x");
});

test("trimSlashes removes every slash at the end, not only one", () => {
  assert.equal(trimSlashes("a//"), "a");
  assert.equal(joinPath(["a//", "b"]), "a/b");
});

test("trimSlashes keeps the slashes inside a part", () => {
  assert.equal(trimSlashes("a//b/"), "a//b");
  assert.equal(joinPath(["a//b", "c"]), "a//b/c");
});

test("a part with nothing but slashes or nothing at all is empty", () => {
  assert.equal(trimSlashes("/"), "");
  assert.equal(trimSlashes("///"), "");
  assert.equal(trimSlashes(""), "");
  assert.equal(trimSlashes("a"), "a");
});

test("a leading slash on the first part is removed too", () => {
  assert.equal(joinPath(["/"]), "");
  assert.equal(joinPath(["/x"]), "x");
});

test("a table of path parts gives exact answers", () => {
  const cases = [
    [[], ""],
    [[""], ""],
    [["a", "/b"], "a/b"],
    [["/a/", "/b/"], "a/b"],
    [["a", "", "b"], "a/b"],
    [["//a//", "b//"], "a/b"],
    [["a//b", "c"], "a//b/c"],
    [["/", "x"], "x"],
    [["x", "///"], "x"],
    [["one", "two", "three"], "one/two/three"],
    [["  a ", "b"], "  a /b"],
    [["/x", ""], "x"],
    [["/x/", "/y/", "/z/"], "x/y/z"],
    [[" /a", "b"], " /a/b"],
    [["é/", "ü"], "é/ü"],
  ];
  for (const [parts, want] of cases) {
    assert.equal(joinPath(parts), want, `parts ${JSON.stringify(parts)}`);
  }
});

test("trimSlashes is a named export of its own", () => {
  assert.equal(typeof trimSlashes, "function");
  assert.equal(trimSlashes("/q/"), "q");
});

test("a part of only spaces is kept as it is", () => {
  assert.equal(joinPath([" ", "b"]), " /b");
});
