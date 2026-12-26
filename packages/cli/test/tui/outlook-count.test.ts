/**
 * The terminal's look at the live hooks: they are counted at a look, and not again each time the terminal asks the kernel for what waits
 * elsewhere (the timer); a kernel that ends between the two asks of one look leaves the screen with the kernel's error, and no rejection.
 * stands in: in the test of the kernel that ends, the first call of the kernel is the real one and the second finds the kernel gone, which a
 * test cannot time on the real socket. Everything else is the real kernel, the store and the terminal's outlook.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { KernelDoor } from "../../src/kernel.ts";
import { Choices } from "../../src/tui/choices.ts";
import { Outlook } from "../../src/tui/outlook.ts";
import { Workshop } from "../support/workshop.ts";

let shop: Workshop;

beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(async () => {
  await closeReplays();
});
afterAll(() => shop.close());

/** An outlook over the door, with the model of the scene. */
function outlookOver(door: KernelDoor, onChange: () => void): Outlook {
  const io = { env: shop.env, cwd: shop.root };
  return new Outlook({
    io,
    kernel: door,
    choices: new Choices({ folder: undefined, model: undefined }),
    onChange,
    isBusy: () => false,
  });
}

describe("the live hooks are counted at a look, not at each ask that is made for what waits elsewhere", () => {
  it("the refresh of the kernel makes fewer calls than the look's ask, which also counts the hooks", async () => {
    await shop.scene([says(text("Έτοιμο."))]);
    const door = new KernelDoor(shop.env);
    const system = vi.spyOn(door, "system");
    const outlook = outlookOver(door, () => undefined);
    try {
      await outlook.look();
      const beforeLook = system.mock.calls.length;
      await outlook.askKernel();
      const forLook = system.mock.calls.length - beforeLook;
      const beforeRefresh = system.mock.calls.length;
      await outlook.refreshKernel();
      const forRefresh = system.mock.calls.length - beforeRefresh;
      // The look asks the kernel and then counts the live hooks, which asks it once more; the refresh asks the kernel alone.
      expect(forRefresh).toBeGreaterThan(0);
      expect(forRefresh).toBeLessThan(forLook);
      expect(outlook.facts?.hooks).toEqual(expect.objectContaining({ all: expect.any(Number) }));
    } finally {
      outlook.close();
      await door.close();
    }
  }, 120_000);
});

describe("a kernel that ends between the two asks of one look", () => {
  it("leaves the screen with the kernel's error, and the ask does not reject", async () => {
    await shop.scene([says(text("Έτοιμο."))]);
    const door = new KernelDoor(shop.env);
    const real = door.system.bind(door);
    let asks = 0;
    // stands in: the kernel ends between the two calls of one look. The first call is the real one; the second finds the kernel gone.
    vi.spyOn(door, "system").mockImplementation(async () => {
      asks += 1;
      if (asks > 1) throw new Error("the kernel has ended");
      return real();
    });
    const outlook = outlookOver(door, () => undefined);
    try {
      await outlook.look();
      await expect(outlook.askKernel()).resolves.toBeUndefined();
      expect(outlook.facts?.kernel).toBeInstanceOf(Error);
    } finally {
      outlook.close();
      await door.close();
    }
  }, 120_000);
});
