/**
 * What the home-network listener serves for the phone (plan Appendix C "Home-LAN", H15 "Mobile"). The rows that a phone may call are
 * named here, so a row that is added to or taken from the table is a decision that this file shows. The listener is real HTTPS on
 * 127.0.0.1 with a certificate that the test makes, and the kernel is real.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Page, PageFile } from "../src/page.ts";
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
  "GET /api/v1/runs",
  "GET /api/v1/runs/:id",
  "GET /api/v1/runs/:id/events",
  "GET /api/v1/sessions",
  "POST /api/v1/sessions/:id/messages",
  "POST /api/v1/sessions/:id/steer",
  "GET /api/v1/approvals",
  "GET /api/v1/approvals/:id/change",
  // The lines that a question would change, for the phone that may answer it: whole and at most 400 of them, or none. `file-questions.test.ts` asks
  // who gets them and how much that is.
  "GET /api/v1/approvals/:id/files",
  "POST /api/v1/approvals/:id/approve",
  "POST /api/v1/approvals/:id/deny",
  "GET /api/v1/mobile/status",
  "POST /api/v1/mobile/away",
  "POST /api/v1/pictures",
  "POST /api/v1/voice/transcribe",
  "POST /api/v1/voice/speak",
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

/** A file of the built page, as the server keeps it. The bytes are a stand-in text: the real build is checked in the browser tests. */
const built = (text: string, type: string): PageFile => ({
  bytes: Buffer.from(text),
  type,
  etag: `"${text.length}"`,
  isFixed: false,
});

/** The build of both pages. */
const page: Page = new Map([
  ["/index.html", built("<!doctype html><title>studio</title>", "text/html; charset=utf-8")],
  ["/assets/studio-1.js", built("export {};", "text/javascript; charset=utf-8")],
  ["/m/index.html", built("<!doctype html><title>phone</title>", "text/html; charset=utf-8")],
  ["/m/assets/phone-1.js", built("export {};", "text/javascript; charset=utf-8")],
  ["/m/sw.js", built("self.onfetch = () => {};", "text/javascript; charset=utf-8")],
]);

describe("the bundle of the phone", () => {
  let lab: Lab;
  let certificate: TestCertificate;
  beforeAll(async () => {
    lab = await Lab.open();
    certificate = testCertificate();
  });
  afterAll(() => lab.close());

  it("the home-network listener serves the phone's files and not one file of the Studio, and this computer serves both", async () => {
    const home = await lab.serve({
      page,
      home: { address: "127.0.0.1", port: 0, cert: certificate.cert, key: certificate.key },
    });
    const origin = home.homeOrigin ?? "";
    const phone = await homeSend(home, certificate, "GET", "/m/", { origin });
    expect(phone.status).toBe(200);
    expect(phone.text).toContain("phone");
    // The phone's page says its own policy: a service worker and a manifest of its own, and nothing from elsewhere.
    expect(String(phone.headers["content-security-policy"])).toContain("worker-src 'self'");
    expect(String(phone.headers["content-security-policy"])).toContain("manifest-src 'self'");
    for (const name of ["/m", "/m/index.html", "/m/assets/phone-1.js", "/m/sw.js"]) {
      const answer = await homeSend(home, certificate, "GET", name, { origin });
      expect(answer.status, name).toBe(200);
    }
    for (const name of [
      "/",
      "/index.html",
      "/assets/studio-1.js",
      "/settings/devices",
      "/m/settings",
      "/mx",
    ]) {
      const answer = await homeSend(home, certificate, "GET", name, { origin });
      expect(answer.status, name).toBe(404);
    }
    const local = await lab.serve({ page });
    for (const name of [...page.keys(), "/m", "/m/"]) {
      const answer = await send(local, "GET", name, { origin: local.origin });
      expect(answer.status, name).toBe(200);
    }
  });
});

describe("an address that is no page", () => {
  it("says so to a person in the language of the browser, with the way to the start, and to a program in one line", async () => {
    const lab = await Lab.open();
    try {
      const local = await lab.serve({ page });
      const asks = (language: string, accept = "text/html,*/*") =>
        send(local, "GET", "/memory", { accept, "accept-language": language });
      const greek = await asks("el-GR,el;q=0.9,en;q=0.8");
      expect([greek.status, greek.headers["content-type"]]).toEqual([
        404,
        "text/html; charset=UTF-8",
      ]);
      expect(greek.text).toContain("Εδώ δεν υπάρχει τέτοια σελίδα.");
      expect(greek.text).toContain('<a href="/">Πήγαινε στην αρχή</a>');
      expect((await asks("en-US,el;q=0.5")).text).toContain("There is no such page here.");
      const program = await asks("el", "*/*");
      expect([program.status, program.text]).toEqual([404, "There is no such page here."]);
      const certificate = testCertificate();
      const home = await lab.serve({
        home: { address: "127.0.0.1", port: 0, cert: certificate.cert, key: certificate.key },
        page,
      });
      const phone = await homeSend(home, certificate, "GET", "/settings/devices", {
        ...{ accept: "text/html", "accept-language": "el" },
      });
      expect([phone.status, phone.text]).toEqual([404, expect.stringContaining('<a href="/m/">')]);
    } finally {
      await lab.close();
    }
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
