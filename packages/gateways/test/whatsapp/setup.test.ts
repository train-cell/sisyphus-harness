/** `setup` says what will happen and stops before pairing: it never pairs a phone (plan §13, H15, M6.4 brief). */
import { existsSync } from "node:fs";
import { BRAND } from "@harness/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setupPlan } from "../../src/whatsapp/setup.ts";
import { say } from "../../src/whatsapp/words.ts";
import { openHome, type TestHome } from "../support/kernel.ts";
import { pluginFolder, setWhatsApp } from "./support.ts";

describe("setup", () => {
  let home: TestHome;
  beforeEach(async () => {
    home = await openHome();
  });
  afterEach(async () => {
    await home.close();
  });

  it("stops before pairing and calls nothing that pairs", async () => {
    const plan = await setupPlan(home.system, "both");
    expect(plan.stoppedAt).toBe("pairing");
    expect(plan.steps.map((step) => step.state)).toEqual(["owner", "pending-live", "stopped"]);
    // No device is paired: the kernel still has none after the plan, and no folder of the plugin is made.
    const { devices } = await home.system.call("trust.device_list", {});
    expect(devices).toEqual([]);
    expect(existsSync(pluginFolder(home.home))).toBe(false);
  });

  it("the pairing is named as pending-live and is not started", async () => {
    const plan = await setupPlan(home.system, "en");
    const pairing = plan.steps[2];
    expect(pairing?.text).toContain("pending-live");
    expect(pairing?.text).toContain("pairs nothing");
    expect(plan.steps.some((step) => step.state === "done")).toBe(false);
  });

  it("the notice says in Greek and in English that WhatsApp may restrict accounts", async () => {
    const plan = await setupPlan(home.system, "both");
    expect(plan.notice).toMatch(/WhatsApp may restrict/);
    expect(plan.notice).toMatch(/Το WhatsApp μπορεί να περιορίσει/);
    expect(plan.notice.split("\n")).toHaveLength(2);
  });

  it("the first step is done once the owner has turned the channel on, and the words follow it", async () => {
    expect((await setupPlan(home.system, "en")).steps[0]?.state).toBe("owner");
    await setWhatsApp(home.owner, true);
    const plan = await setupPlan(home.system, "en");
    expect(plan.steps[0]).toEqual({ state: "done", text: say("setup_switch_on", "en") });
  });

  it("the switch is named with its flag, so the owner can turn it on", async () => {
    const plan = await setupPlan(home.system, "en");
    expect(plan.steps[0]?.text).toContain(`${BRAND.command} flags set gateway.whatsapp on`);
  });
});
