import { report } from "./case_report.ts";
import { slugify } from "./src/slug.ts";

const LIMITS = Array.from({ length: 14 }, (_, limit) => limit);

await report("two words, limit 5", () => slugify("Hello, World!", 5));
await report("the limit falls on a dash", () => slugify("a-b-c-d", 4));
await report("the limit falls behind the dash", () => slugify("ab cd", 3));
await report("two words, every limit from 0 to 13", () =>
  LIMITS.map((limit) => slugify("Hello, World!", limit)),
);
await report("no limit, many spaces", () => slugify("  Spaces   everywhere "));
await report("no limit, long title", () => slugify("A very long title here"));
await report("no limit, thirty words of four letters", () => slugify("word ".repeat(30)));
await report("no limit, two words", () => slugify("Hello World"));
await report("undefined as the limit", () => slugify("Hello World", undefined));
await report("empty title, limit 3", () => slugify("", 3));
await report("empty title, no limit", () => slugify(""));
await report("symbols only, no limit", () => slugify("!!!"));
await report("symbols only, limit 2", () => slugify("!!!", 2));
await report("symbols at both ends", () => slugify("--Hello!--", 5));
await report("many symbols between words", () => slugify("a ,,,, bc", 3));
await report("a very high limit", () => slugify("short title", 1000000));
await report("Greek and Latin letters", () => slugify("Ελληνικά abc def", 5));
await report("a call without a limit after one with a limit", () => [
  slugify("Hello World", 3),
  slugify("Hello World"),
]);
await report("all digits", () => slugify("0123456789"));
await report("digits and letters", () => slugify("Room 9 b2"));
await report("single digits, limit 17", () => slugify("1 2 3 4 5 6 7 8 9", 17));
