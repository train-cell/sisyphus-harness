/**
 * Preload for child Node processes: `NODE_OPTIONS=--import=<this file>`. It reads the allowed loopback
 * ports and the report file from the environment, then installs the same guard as the parent process.
 */
import { installEgressGuard } from "./guard.ts";

const allowed = (process.env.HARNESS_EGRESS_ALLOW ?? "")
  .split(",")
  .filter((part) => part.length > 0)
  .map((part) => Number(part));
const reportFile = process.env.HARNESS_EGRESS_REPORT;

installEgressGuard(
  reportFile === undefined
    ? { allowLoopbackPorts: allowed }
    : { allowLoopbackPorts: allowed, reportFile },
);
