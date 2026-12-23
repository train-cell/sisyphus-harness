/**
 * Preload for child Node processes and worker threads: `NODE_OPTIONS=--require "<this file>"`. It reads
 * the allowed loopback ports and the report file from the environment, then installs the same guard as
 * the parent process. The child may put its own guard on top; attempts that it does not read still reach the report.
 */
import { TestkitError } from "../errors.ts";
import { installEgressGuard, type LoopbackPorts } from "./guard.ts";

function portsFrom(text: string): LoopbackPorts {
  if (text === "all") return text;
  const parts = text.split(",").filter((part) => part.length > 0);
  if (!parts.every((part) => /^\d{1,5}$/.test(part)))
    throw new TestkitError("ERR_EGRESS_PORTS", "HARNESS_EGRESS_ALLOW must be all, or ports with ,");
  return parts.map(Number);
}

const reportFile = process.env.HARNESS_EGRESS_REPORT;
installEgressGuard({
  allowLoopbackPorts: portsFrom(process.env.HARNESS_EGRESS_ALLOW ?? ""),
  allowInner: true,
  ...(reportFile === undefined ? {} : { reportFile }),
});
