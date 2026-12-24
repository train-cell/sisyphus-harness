/** The doors for other programs are off until the owner opens them (plan §13, H9). */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GATEWAY_FLAGS, isOn } from "../../src/core/switch.ts";
import { openHome, type TestHome } from "../support/kernel.ts";
import { turn } from "../support/webhook.ts";

describe("the switches of the gateway", () => {
  let home: TestHome;
  beforeEach(async () => {
    home = await openHome();
  });
  afterEach(async () => {
    await home.close();
  });

  it("are off in a new home, are turned by the owner alone, and stay as they are over a new start of the kernel", async () => {
    const both = async () => [
      await isOn(home.system, GATEWAY_FLAGS.api),
      await isOn(home.system, GATEWAY_FLAGS.webhooks),
    ];
    expect(await both()).toEqual([false, false]);
    await expect(turn(home.system, "api", true)).rejects.toMatchObject({ code: "ERR_DENIED" });
    expect(await both()).toEqual([false, false]);
    await turn(home.owner, "webhooks", true);
    expect(await both()).toEqual([false, true]);
    await home.crashAndRestart();
    expect(await both()).toEqual([false, true]);
    await turn(home.owner, "webhooks", false);
    expect(await both()).toEqual([false, false]);
  });

  it("a kernel that gives no answer is an error, and not a door that is closed or open", async () => {
    home.system.close();
    await expect(isOn(home.system, GATEWAY_FLAGS.api)).rejects.toThrow();
  });
});
