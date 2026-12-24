// A fixed test for organs that hold only text. The kit runs it through the sandbox with the organ's folder as the only readable place.
// It reads a fixture (JSON) that names the text files and the phrases that must and must not be there. It runs no code of the organ.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

const fixturePath = process.argv[1];
const root = dirname(fixturePath);
const fixture = JSON.parse(readFileSync(fixturePath, "utf8"));
const text = fixture.files.map((file) => readFileSync(join(root, file), "utf8")).join("\n");
const missing = fixture.must_contain.filter((phrase) => !text.includes(phrase));
const present = fixture.must_not_contain.filter((phrase) => text.includes(phrase));
if (missing.length > 0 || present.length > 0) {
  process.stderr.write(`missing: ${missing.length}, present: ${present.length}\n`);
  process.exit(1);
}
process.stdout.write(`${JSON.stringify({ ok: true, checked: fixture.files.length })}\n`);
