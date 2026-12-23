/**
 * The cases of cases.json, run against the client. The Python tests run the same file (test_client_cases.py).
 * A case that names the real kernel starts the binary of this worktree in a temporary app home.
 */
import { afterAll, describe, it } from "vitest";

import { loadCases, runCase } from "./support/shared-cases.ts";
import { removeHomes } from "./support/real-kernel.ts";

const file = loadCases();

describe("kernel client: shared cases", () => {
  for (const testCase of file.cases) {
    it(testCase.id, async () => {
      await runCase(file, testCase);
    }, 60_000);
  }

  afterAll(async () => {
    await removeHomes();
  });
});
