/**
 * The devices of the owner (plan Appendix C, H13). The kernel is real. A pairing gives an invitation, and no answer of the server holds
 * the token of a device. The devices that a device session may use, and the home-network listener, are not built in this chunk.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Lab } from "./support/lab.ts";
import { Browser, codeOf } from "./support/web.ts";

let lab: Lab;
beforeAll(async () => {
  lab = await Lab.open();
});
afterAll(() => lab.close());

describe("the devices of the owner", () => {
  it("a pairing is not answered, because the kernel needs an invitation that the device brings, and this server makes none", async () => {
    const server = await lab.serve();
    const browser = await Browser.signIn(server);
    const paired = await browser.change("POST", "/devices/pair", {
      command_id: "device-pair-0001",
      name: "lab-phone",
      acts_for_owner: false,
    });
    expect([paired.status, codeOf(paired)]).toEqual([501, "ERR_UNAVAILABLE"]);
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
