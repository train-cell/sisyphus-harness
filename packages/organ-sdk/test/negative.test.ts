/** The SDK's own battery on a skill: each bad copy is refused by the SDK with the code the case states. No kernel is needed. */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadSource } from "../src/index.ts";
import { newFolder, removeFolders, writePlugin } from "./support/folder.ts";
import { type BatteryResult, runBattery } from "./support/sdk-battery.ts";

afterEach(() => removeFolders());

describe("SDK battery", () => {
  it("every case is refused with the code it states, for a skill", () => {
    const root = newFolder();
    writePlugin(root, { "SKILL.md": "# Οδηγία\n\nΓράφε σύντομα.\n" });
    const scratch = join(newFolder(), "battery");
    mkdirSync(scratch);
    const battery = runBattery(loadSource(root), scratch);
    const missed = battery.results
      .filter((result: BatteryResult) => !result.ok)
      .map((result: BatteryResult) => `${result.id}:${result.got}`);
    expect(missed.join("\n")).toBe("");
    expect(battery.refused).toBe(battery.total);
  });
});
