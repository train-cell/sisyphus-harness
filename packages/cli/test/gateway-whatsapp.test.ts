/** `gateway whatsapp allow-approvals` and `deny-approvals`: the owner lets the WhatsApp account of the owner answer approvals, and takes that back (D49). */
import { chmodSync, existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { KernelClient, Token } from "@harness/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EXIT } from "../src/exit.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterAll(async () => {
  await shop.close();
});

const appHome = (): string => shop.env.APP_HOME ?? "";
const deviceFile = (): string => join(appHome(), "gateways", "whatsapp", "device.json");
const socket = (): string => join(appHome(), "run", "kernel.sock");

/** The token in the file of the device, as a kernel connection would present it. */
function storedToken(): string {
  return (JSON.parse(readFileSync(deviceFile(), "utf8")) as { token: string }).token;
}

/** Whether the kernel takes this token on a new connection. */
async function kernelTakes(token: string): Promise<boolean> {
  try {
    const client = await KernelClient.connectWith({
      socketPath: socket(),
      token: new Token(token),
    });
    await client.close();
    return true;
  } catch {
    // intentionally ignored: a refused handshake is the answer this check asks for.
    return false;
  }
}

describe("gateway whatsapp allow-approvals and deny-approvals", () => {
  it("the owner lets the account act: its token opens the kernel, the file is 0600, and a second allow is refused", async () => {
    const allowed = await shop.cli(["gateway", "whatsapp", "allow-approvals", "--json"]);
    expect(allowed.exit).toBe(EXIT.success);
    expect(allowed.json()).toEqual({
      ...{ device_id: expect.any(String), acts_for_owner: true, paired: false },
    });
    expect(statSync(deviceFile()).mode & 0o777).toBe(0o600);
    expect(await kernelTakes(storedToken())).toBe(true);

    const again = await shop.cli(["gateway", "whatsapp", "allow-approvals"]);
    expect(again.exit).not.toBe(EXIT.success);
    expect(again.err).toContain("ERR_DEVICE_EXISTS");
  });

  it("the owner takes it back, even when the file has open rights: the token is refused from then on and the file is gone", async () => {
    const token = storedToken();
    chmodSync(deviceFile(), 0o644);
    const taken = await shop.cli(["gateway", "whatsapp", "deny-approvals", "--json"]);
    expect(taken.exit).toBe(EXIT.success);
    expect(taken.json()).toEqual({ acts_for_owner: false });
    expect(existsSync(deviceFile())).toBe(false);
    expect(await kernelTakes(token)).toBe(false);
  });

  it("taking back what is not there is a success that changes nothing", async () => {
    const again = await shop.cli(["gateway", "whatsapp", "deny-approvals"]);
    expect(again.exit).toBe(EXIT.success);
    expect(existsSync(deviceFile())).toBe(false);
  });

  it("names the way to a phone while none is paired, and that is a command that there is", async () => {
    const { out } = await shop.cli(["gateway", "whatsapp", "allow-approvals"]);
    const way = /No phone is paired yet.*: \S+ (gateway whatsapp \w+)$/m.exec(out)?.[1];
    const tried = await shop.cli((way ?? "nothing").split(" "));
    expect(tried.exit, tried.screen).toBe(EXIT.success);
    expect((await shop.cli(["gateway", "whatsapp", "deny-approvals"])).exit).toBe(EXIT.success);
  });
});
