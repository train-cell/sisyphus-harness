import { report } from "./case_report.ts";
import { isPrefix, makeId } from "./src/ids.ts";

// The id, or what was thrown. Whether an id has the right form is decided in check.py.
function outcome(text: string): string {
  try {
    return makeId(text);
  } catch (error) {
    return error instanceof Error ? "Error" : "not an Error";
  }
}

await report("the start of an id from inv", () => makeId("inv").slice(0, 4));
await report("the length of an id from inv", () => makeId("inv").length);
await report("isPrefix on twenty-six inputs", () =>
  [
    "a", "ab", "inv", "abcdefgh", "abcdefg", "xyz", "q", "hello", "zzzzzzzz", "mno", "pq", "invoice",
    "", "abcdefghi", "BAD", "Inv", "a1", "in-v", "in v", "ιν", " inv", "inv ", "a-b", "in_v", "1", "ab!",
  ].map((text) => isPrefix(text)),
);
await report("makeId on eleven inputs", () =>
  ["a", "ab", "inv", "abcdefgh", "abcdefghi", "", "A", "a1", "a-b", "ιν", "inv "].map(outcome),
);
await report("makeId with BAD", () => makeId("BAD"));
await report("two hundred ids from one prefix", () => {
  const ids: string[] = [];
  for (let i = 0; i < 200; i++) ids.push(makeId("inv"));
  return ids;
});
await report("a thousand ids from one prefix", () => {
  const ids: string[] = [];
  for (let i = 0; i < 1000; i++) ids.push(makeId("inv"));
  return ids;
});
