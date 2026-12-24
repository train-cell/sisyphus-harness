/**
 * The answers to `/status`, `/models` and the commands that are not connected yet (plan H15, function 6). The figures are read from the real
 * kernel in each test, and the answer is compared with a line built from those figures: nothing is replaced.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { answerCommand, modelsText, statusText } from "../../src/whatsapp/answer.ts";
import { type Language, say } from "../../src/whatsapp/words.ts";
import { openHome, type TestHome } from "../support/kernel.ts";
import { makeCard } from "./cards.ts";

let home: TestHome;

beforeEach(async () => {
  home = await openHome();
});
afterEach(async () => {
  await home.close();
});

/** The `/status` line for the kernel as it is now, built from the kernel's own figures. */
async function expectedStatus(language: Language): Promise<string> {
  const resources = (await home.system.call("kernel.resource_status", {})) as unknown as {
    clients: number;
    max_clients: number;
    free_bytes: number | null;
  };
  const approvals = (await home.system.call("trust.approval_list", {})).questions.length;
  const disk =
    resources.free_bytes === null
      ? say("disk_unknown", language)
      : `${Math.floor(resources.free_bytes / 1_000_000_000)} GB`;
  return say("status_line", language, {
    clients: String(resources.clients),
    max: String(resources.max_clients),
    disk,
    approvals: String(approvals),
  });
}

describe("answers", () => {
  it("/status gives the kernel's own connections, disk and count of waiting questions", async () => {
    expect(await statusText(home.system, "en")).toBe(await expectedStatus("en"));
    await makeCard(home);
    const text = await statusText(home.system, "en");
    expect(text).toBe(await expectedStatus("en"));
  });

  it("/status in Greek is the same figures in Greek", async () => {
    const english = await statusText(home.system, "en");
    const greek = await statusText(home.system, "el");
    expect(greek).toBe(await expectedStatus("el"));
    expect(greek).not.toBe(english);
  });

  it("/models lists the model profiles of the kernel, or says that there are none", async () => {
    const { items } = await home.system.call("profiles.list", {});
    const expected =
      items.length === 0
        ? say("no_models", "en")
        : say("models_line", "en", {
            models: items.map((item) => `${item.model_id} (${item.status})`).join(", "),
          });
    expect(await modelsText(home.system, "en")).toBe(expected);
  });

  it("the commands that are not connected say so, in the language of the message, and do nothing", async () => {
    expect(await answerCommand(home.system, "en", { kind: "screenshot" })).toBe(
      say("screenshot_off", "en"),
    );
    expect(await answerCommand(home.system, "en", { kind: "away", on: true })).toBe(
      say("away_later", "en"),
    );
    expect(await answerCommand(home.system, "en", { kind: "unknown_slash" })).toBe(
      say("unknown_command", "en"),
    );
    expect(await answerCommand(home.system, "el", { kind: "rollback", artifact: "a1" })).toBe(
      say("not_built", "el"),
    );
  });
});
