/**
 * The guard of a whole test run (plan §13). vitest.config.cts loads this file before each test file of
 * every package. A connection that leaves the machine is stopped, and it fails the test that tried it,
 * also when the test hid the error. Loopback stays open, because tests start their own servers.
 *
 * Node programs that inherit the environment of the test are guarded too, and report here. The home of the person is guarded beside it.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach } from "vitest";
import { guardHome } from "../home-guard.ts";
import { egressChildEnv, installEgressGuard, recordedError } from "./guard.ts";

const folder = mkdtempSync(join(tmpdir(), "egress-suite-"));
const options = {
  allowLoopbackPorts: "all",
  reportFile: join(folder, "attempts.jsonl"),
  allowInner: true,
} as const;
const guard = installEgressGuard(options);
Object.assign(process.env, egressChildEnv(options));
guardHome();

function failOnAttempts(): void {
  const found = guard.takeAttempts();
  if (found.length > 0) throw recordedError(found);
}

// Vitest runs these after the hooks of the test file itself, so a clean-up that connects is seen as well.
afterEach(failOnAttempts);
afterAll(() => {
  try {
    failOnAttempts();
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
