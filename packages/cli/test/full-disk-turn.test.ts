/**
 * A change of the settings on a full disk (H12). The kernel makes a file for each turn at a settings file, and when it cannot it says only that something
 * went wrong inside it. The kernel is the real one, and here it cannot make that file.
 */
import { chmodSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { inTurn, roomAt } from "../src/in-turn.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Ναι."))]);
});
afterEach(async () => {
  chmodSync(locks(), 0o700);
  await closeReplays();
});
afterAll(() => shop.close());

const locks = () => join(shop.at.home, "run", "locks");
const FILE = "config/some.json";
const door = () => ({ system: async () => shop.at.system, appHome: shop.at.home });
const errorOf = (work: Promise<unknown>) =>
  work.then(
    () => null,
    (error: unknown) => error as Error & { code?: string },
  );

describe("a turn at a settings file", () => {
  it("that the kernel cannot begin on a full disk says so, with the file, and nothing is changed", async () => {
    chmodSync(locks(), 0o500);
    let begun = 0;
    const change = async () => {
      begun += 1;
    };
    // stands in: the free room of a full disk. No test fills the disk of this computer.
    const full = async () => 4_000_000;
    const refused = await errorOf(inTurn(door(), FILE, change, full));
    expect(refused).toMatchObject({ code: "ERR_LOW_DISK" });
    expect(refused?.message).toContain("the disk is full (4 MB are left)");
    expect(refused?.message).toContain(join(shop.at.home, FILE));
    // With room it was something else, and the first words stay.
    expect(await errorOf(inTurn(door(), FILE, change))).toMatchObject({ code: "ERR_INTERNAL" });
    expect(begun).toBe(0);
  });

  it("whose file the system cannot write says so too, and every other error stays what it is", async () => {
    const full = async () => {
      throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
    };
    expect(await errorOf(inTurn(door(), FILE, full))).toMatchObject({ code: "ERR_LOW_DISK" });
    const other = new Error("something else");
    const breaks = async () => Promise.reject(other);
    // stands in: the free room of a full disk.
    expect(await errorOf(inTurn(door(), FILE, breaks, async () => 0))).toBe(other);
  });

  it("leaves the file of the models as it was, and the command ends with 6", async () => {
    const models = join(shop.at.home, "config", "models.json");
    const before = readFileSync(models, "utf8");
    chmodSync(locks(), 0o500);
    const said = await shop.cli(["models", "alias", "fast", "replay/replay-model"]);
    expect(said.exit).toBe(6);
    expect(readFileSync(models, "utf8")).toBe(before);
    expect(await roomAt(shop.at.home)).toBeGreaterThan(0);
  });
});
