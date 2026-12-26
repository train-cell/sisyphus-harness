/**
 * What the home-network listener serves for the phone (plan Appendix C "Home-LAN", H15 "Mobile"). The rows that a phone may call are
 * named here, so a row that is added to or taken from the table is a decision that this file shows. The listener is real HTTPS on
 * 127.0.0.1 with a certificate that the test makes, and the kernel is real.
 */
import { describe, expect, it } from "vitest";
import { keyOf, TABLE } from "../src/table.ts";

/** The rows a phone may call. Each one is a route that a paired device reaches over HTTPS, and nothing else reaches it. */
const PHONE_ROWS: readonly string[] = [
  "GET /api/v1/health",
  "POST /api/v1/auth/ws-ticket",
  "GET /api/v1/auth/session",
  "DELETE /api/v1/auth/session",
  "POST /api/v1/devices/pair/redeem",
  "GET /api/v1/runs/:id",
  "GET /api/v1/runs/:id/events",
  "GET /api/v1/sessions",
  "GET /api/v1/sessions/:id",
  "GET /api/v1/sessions/:id/events",
  "POST /api/v1/sessions/:id/messages",
  "GET /api/v1/approvals",
  "POST /api/v1/approvals/:id/approve",
  "POST /api/v1/approvals/:id/deny",
  "GET /api/v1/capabilities",
  "GET /api/v1/away",
  "GET /api/v1/killswitch",
  "GET /api/v1/hardware/status",
  "GET /api/v1/cron",
  "GET /api/v1/gateways/whatsapp/status",
  "POST /api/v1/voice/transcribe",
  "GET /api/v1/files/diff",
];

describe("the rows of the phone", () => {
  it("are exactly the rows marked mobile, and none of them is for this computer alone", () => {
    const mobile = TABLE.filter((entry) => entry.mobile).map(keyOf);
    expect(mobile.sort()).toEqual([...PHONE_ROWS].sort());
    for (const entry of TABLE.filter((one) => one.mobile))
      expect(entry.who, keyOf(entry)).not.toBe("local");
  });
});
