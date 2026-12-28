/**
 * The measured levels of the computer and of a model, and the brake of the harness (plan Appendix J3, J4; M7.4 step 0d). The kernel is
 * real and fresh: nothing was measured and nothing has failed, so every answer says so and makes nothing up.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Lab } from "./support/lab.ts";
import { Browser, codeOf, dataOf } from "./support/web.ts";

let lab: Lab;
beforeAll(async () => {
  lab = await Lab.open();
});
afterAll(() => lab.close());

const MODEL = "provider_id=lab-provider&model_id=lab-model&version=lab-version";

describe("the levels of the computer and of a model", () => {
  it("the computer's limits are answered, and no model is named until the page names one", async () => {
    const server = await lab.serve();
    const browser = await Browser.signIn(server);
    const ability = await browser.read<{ hardware: { at_once: unknown }; model: unknown }>(
      "/ability",
    );
    expect(ability.hardware.at_once).toBeDefined();
    expect(ability.model).toBeNull();
  });

  it("a model is named by its three words together, or it is refused", async () => {
    const server = await lab.serve();
    const browser = await Browser.signIn(server);
    const half = await browser.get("/ability?provider_id=lab-provider");
    expect([half.status, codeOf(half)]).toEqual([400, "ERR_INVALID_REQUEST"]);
    const unknownWord = await browser.get(`/ability?${MODEL}&level=9`);
    expect([unknownWord.status, codeOf(unknownWord)]).toEqual([400, "ERR_INVALID_REQUEST"]);
  });

  it("a model that nobody has measured is level 0 with its reason, and is not an error", async () => {
    const server = await lab.serve();
    const browser = await Browser.signIn(server);
    const ability = await browser.read<{
      model: { level: number; reason: string; evidence: unknown } | null;
    }>(`/ability?${MODEL}`);
    expect(ability.model?.level).toBe(0);
    expect(ability.model?.reason).toBe("not_measured");
    expect(ability.model?.evidence).toBeNull();
  });
});

describe("the brake", () => {
  it("is read through the kernel: nothing has failed on a fresh computer, so nothing holds", async () => {
    const server = await lab.serve();
    const browser = await Browser.signIn(server);
    const brake = await browser.read<{
      everybody: { failed: number; holds: boolean };
      models: unknown[];
    }>("/brake");
    expect(brake.everybody.failed).toBe(0);
    expect(brake.everybody.holds).toBe(false);
    expect(brake.models).toEqual([]);
  });

  it("a release names a whole model or nothing, and a half name is refused before the kernel is asked", async () => {
    const server = await lab.serve();
    const browser = await Browser.signIn(server);
    const half = await browser.change("POST", "/brake/release", {
      command_id: "brake-half-0001",
      model_id: "lab-model",
    });
    expect([half.status, codeOf(half)]).toEqual([400, "ERR_INVALID_REQUEST"]);
    const stray = await browser.change("POST", "/brake/release", {
      command_id: "brake-stray-0001",
      reason: "not a field of the release",
    });
    expect([stray.status, codeOf(stray)]).toEqual([400, "ERR_INVALID_REQUEST"]);
  });

  it("the release of one model that has no brake is answered by the kernel, and the same command gives the same answer", async () => {
    const server = await lab.serve();
    const browser = await Browser.signIn(server);
    const body = {
      command_id: "brake-model-0001",
      provider_id: "lab-provider",
      model_id: "lab-model",
    };
    const first = await browser.change("POST", "/brake/release", body);
    const again = await browser.change("POST", "/brake/release", body);
    expect(first.status).toBe(200);
    expect(again.text).toBe(first.text);
    expect(dataOf(first)).toBeDefined();
  });
});
