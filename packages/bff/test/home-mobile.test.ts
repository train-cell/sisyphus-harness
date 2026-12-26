/**
 * What the home-network listener serves for the phone (plan Appendix C "Home-LAN", H15 "Mobile"). The rows that a phone may call are
 * named here, so a row that is added to or taken from the table is a decision that this file shows. The listener is real HTTPS on
 * 127.0.0.1 with a certificate that the test makes, and the kernel is real.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { keyOf, TABLE } from "../src/table.ts";
import { homeSend, type TestCertificate, testCertificate } from "./support/home.ts";
import { Lab } from "./support/lab.ts";
import { send } from "./support/web.ts";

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

describe("which listener answers which row", () => {
  let lab: Lab;
  let certificate: TestCertificate;
  beforeAll(async () => {
    lab = await Lab.open();
    certificate = testCertificate();
  });
  afterAll(() => lab.close());

  it("the home-network listener answers every mobile row and finds every other row missing, and this computer finds no home-only row", async () => {
    const home = await lab.serve({
      home: { address: "127.0.0.1", port: 0, cert: certificate.cert, key: certificate.key },
    });
    const homeOrigin = home.homeOrigin ?? "";
    for (const entry of TABLE.filter((one) => one.method !== "WS")) {
      // A path with a name in it gets a name that no row has, so that only the route of the row can answer.
      const path = entry.path.replace(/:[a-z]+/g, "probe-1");
      const answer = await homeSend(home, certificate, entry.method, path, { origin: homeOrigin });
      if (entry.mobile) expect(answer.status, keyOf(entry)).not.toBe(404);
      else expect(answer.status, keyOf(entry)).toBe(404);
    }
    const local = await lab.serve({});
    for (const entry of TABLE.filter((one) => one.homeOnly)) {
      const path = entry.path.replace(/:[a-z]+/g, "probe-1");
      const answer = await send(local, entry.method, path, { origin: local.origin });
      expect(answer.status, keyOf(entry)).toBe(404);
    }
  });
});
