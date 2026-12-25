/** A send that would leave the machine fails the run (plan §13 "fails the run if anything tries to leave the machine"). */
import { installEgressGuard } from "@harness/testkit";
import { describe, expect, it } from "vitest";

describe("egress in mock mode", () => {
  it("a connection to a real address is stopped, recorded, and fails the run's check", async () => {
    const guard = installEgressGuard({ allowLoopbackPorts: [] });
    try {
      // stands in: a channel on a real address, which no test may reach. The guard stops the attempt before any packet leaves.
      await expect(fetch("http://192.0.2.10:9/send", { method: "POST" })).rejects.toThrow();
      expect(guard.attempts).toEqual([expect.objectContaining({ host: "192.0.2.10", port: 9 })]);
      // The run's own check fails with the attempt. That check reads the attempt, so it is not left for the next test.
      expect(() => guard.assertZeroExternalEgress()).toThrow(/ERR_EGRESS_RECORDED/);
    } finally {
      guard.uninstall();
    }
  });
});
