/**
 * The preview before a restore of the last good state, and the restore itself (plan Appendix J4; M7.4 step 0e). The kernel is real and
 * fresh. A restore is refused when the live version has moved since the preview, and nothing is moved then.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Lab } from "./support/lab.ts";
import { Browser, codeOf } from "./support/web.ts";

let lab: Lab;
beforeAll(async () => {
  lab = await Lab.open();
});
afterAll(() => lab.close());

describe("the preview before a restore", () => {
  it("is read through the kernel and names the live version that a restore has to name", async () => {
    const server = await lab.serve();
    const browser = await Browser.signIn(server);
    const preview = await browser.read<{ live_sha256: string; back: unknown }>("/restore/preview");
    expect(preview.live_sha256).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("a restore", () => {
  it("is refused when the live version is not the one the preview named, and it says so", async () => {
    const server = await lab.serve();
    const browser = await Browser.signIn(server);
    const preview = await browser.read<{ live_sha256: string }>("/restore/preview");
    // A digest that differs from the live one in its first sign.
    const moved = (preview.live_sha256[0] === "a" ? "b" : "a") + preview.live_sha256.slice(1);
    const refused = await browser.change("POST", "/restore", {
      command_id: "restore-moved-0001",
      state_id: "state-unknown-1",
      live_sha256: moved,
    });
    expect([refused.status, codeOf(refused)]).toEqual([409, "ERR_STALE_BASE"]);
  });

  it("names a state that the kernel does not have, and the kernel refuses it when the preview is current", async () => {
    const server = await lab.serve();
    const browser = await Browser.signIn(server);
    const preview = await browser.read<{ live_sha256: string }>("/restore/preview");
    const refused = await browser.change("POST", "/restore", {
      command_id: "restore-unknown-0001",
      state_id: "state-unknown-1",
      live_sha256: preview.live_sha256,
    });
    // The kernel has either no good state at all (not found) or a newest one with another ID (stale): those are the two answers.
    const kernelSaid = [refused.status, codeOf(refused)];
    expect([
      [404, "ERR_NOT_FOUND"],
      [409, "ERR_STALE_BASE"],
    ]).toContainEqual(kernelSaid);
  });

  it("needs the state and the live version it was shown, and a bare restore is refused before the kernel is asked", async () => {
    const server = await lab.serve();
    const browser = await Browser.signIn(server);
    const bare = await browser.change("POST", "/restore", { command_id: "restore-bare-0001" });
    expect([bare.status, codeOf(bare)]).toEqual([400, "ERR_INVALID_REQUEST"]);
  });
});
