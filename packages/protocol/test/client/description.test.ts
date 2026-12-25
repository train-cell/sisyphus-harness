import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { describeTable } from "../../src/client/describe.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
// The Python client ships this file; it must be the typed table, character for character.
const FILE = join(HERE, "../../../../python/harness_protocol/client/methods.json");

describe("the description the Python client ships", () => {
  it("is the typed table, written by scripts/describe-methods.ts", () => {
    expect(readFileSync(FILE, "utf8")).toBe(`${JSON.stringify(describeTable(), null, 2)}\n`);
  });
});
