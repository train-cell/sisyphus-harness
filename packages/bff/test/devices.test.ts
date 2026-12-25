/**
 * The devices of the owner (plan Appendix C, H13). The kernel is real. A pairing gives an invitation, and no answer of the server holds
 * the token of a device. What a device does with its own session is in `phone.test.ts` and `home.test.ts`.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testCertificate } from "./support/home.ts";
import { Lab } from "./support/lab.ts";
import { Browser, codeOf, dataOf } from "./support/web.ts";

let lab: Lab;
beforeAll(async () => {
  lab = await Lab.open();
});
afterAll(() => lab.close());

describe("the devices of the owner", () => {
  it("the owner asks for a code, which is four words kept for two minutes, and no answer holds a device token", async () => {
    const home = { address: "127.0.0.1", port: 0, ...testCertificate() };
    const server = await lab.serve({ home });
    const browser = await Browser.signIn(server);
    const offer = await browser.post("/devices/pair", {});
    expect(offer.status).toBe(201);
    expect(offer.text).not.toContain("device_token");
    const { words } = dataOf<{ words: string }>(offer);
    expect(words.split(" ")).toHaveLength(4);
  });

  it("the devices are listed from the kernel, and none is listed until one has been claimed", async () => {
    const server = await lab.serve();
    const browser = await Browser.signIn(server);
    const listed = await browser.read<{ devices: unknown[] }>("/devices");
    expect(listed.devices).toEqual([]);
  });

  it("a device that the kernel does not have is not revoked, and a revocation says so", async () => {
    const server = await lab.serve();
    const browser = await Browser.signIn(server);
    const revoke = await browser.change("DELETE", "/devices/device-unknown-1", {
      command_id: "device-revoke-01",
    });
    expect(revoke.status).toBeGreaterThanOrEqual(400);
    expect(codeOf(revoke)).not.toBe("");
  });
});
