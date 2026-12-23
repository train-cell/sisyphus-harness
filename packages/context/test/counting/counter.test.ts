/** Counts through the real kernel, and what is said when nobody can count (plan H6). */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KernelClient } from "@harness/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  killKernel,
  makeHome,
  type RunningKernel,
  removeHomes,
  startKernel,
} from "../../../protocol/test/client/support/real-kernel.ts";
import { countText, KernelCounter } from "../../src/counting/counter.ts";

let models = "";
let kernel: RunningKernel;
let system: KernelClient;

const tokenizer = (words: string[]) =>
  JSON.stringify({
    version: "1.0",
    truncation: null,
    padding: null,
    added_tokens: [],
    normalizer: null,
    pre_tokenizer: { type: "WhitespaceSplit" },
    post_processor: null,
    decoder: null,
    model: {
      type: "WordLevel",
      vocab: Object.fromEntries(["?", ...words].map((word, id) => [word, id])),
      unk_token: "?",
    },
  });
const file = () => join(models, "words", "tokenizer.json");

beforeAll(async () => {
  models = mkdtempSync(join(tmpdir(), "ctx-models-"));
  mkdirSync(join(models, "words"));
  writeFileSync(file(), tokenizer(["μνήμη", "test"]));
  writeFileSync(join(models, "words", "chat_template.jinja"), "{{ messages }}");
  const home = await makeHome();
  kernel = await startKernel(home);
  system = await KernelClient.connect({ appHome: home, as: "system" });
});
afterAll(async () => {
  system?.close();
  if (kernel !== undefined) await killKernel(kernel);
  await removeHomes();
  rmSync(models, { recursive: true, force: true });
});

const samples = (["greek", "english", "code", "mixed", "tool_schema"] as const).map((kind, at) => ({
  text_class: kind,
  input: "μνήμη test ".repeat(10 + at),
  tokens: 20 + 2 * at,
}));

describe("a count", () => {
  it("is an estimate with its bound for a model that nobody has found", async () => {
    const counted = await new KernelCounter(system, "remote/model").count(
      "Δες γιατί σπάει το τεστ",
    );
    expect(counted).toMatchObject({ available: true, count: { method: "estimated" } });
    expect(countText(counted)).toMatch(/^about \d+ tokens \(at most \d+\)$/);
  });

  it("is exact after the comparison with the server, for a whole prompt only", async () => {
    const found = await system.call("tokenizer.discover_local", {
      root: models,
      model_id: "words",
      samples,
    });
    expect(found.profiles[0]?.parity).toBe("passed");
    const counter = new KernelCounter(system, "words");
    const whole = await counter.count("Η μνήμη του test", { serialized: true });
    expect(whole).toMatchObject({ count: { method: "exact", tokens: 4, upper_bound: 4 } });
    expect(countText(whole)).toBe("4 tokens");
    expect(await counter.count("Η μνήμη του test")).toMatchObject({
      count: { method: "estimated" },
    });
  });

  it("goes on without the tokenizer when its file has changed, and with the new one after a search", async () => {
    const counter = new KernelCounter(system, "words");
    const count = () => counter.count("μνήμη", { serialized: true });
    expect(await count()).toMatchObject({ count: { method: "exact" } });
    writeFileSync(file(), tokenizer(["άλλο"]));
    const counted = await count();
    expect(counted).toMatchObject({
      count: { method: "estimated", profile_id: "estimate-without-tokenizer" },
      note: expect.stringContaining("cannot be used now"),
    });
    const { profiles } = await system.call("tokenizer.discover_local", { root: models });
    const next = await count();
    expect(next).toMatchObject({
      count: { method: "estimated", tokens: 1, profile_id: profiles[0]?.profile.profile_id },
    });
    expect(next).not.toHaveProperty("note");
  });

  it("uses a tokenizer that somebody finds after the first count", async () => {
    const counter = new KernelCounter(system, "later");
    const id = async () => {
      const counted = await counter.count("later");
      return counted.available ? counted.count.profile_id : counted.reason;
    };
    expect(await id()).toBe("estimate-without-tokenizer");
    expect(await counter.profile()).toBeNull();
    mkdirSync(join(models, "later"));
    writeFileSync(join(models, "later", "tokenizer.json"), tokenizer(["later"]));
    await system.call("tokenizer.discover_local", { root: models });
    expect(await id()).toBe((await counter.profile())?.profile.profile_id);
    expect(await id()).toMatch(/^tok-/);
  });

  it("is openly not available when nobody can count", async () => {
    const broken = {
      call: async () => {
        throw Object.assign(new Error("gone"), { code: "ERR_CONNECTION_LOST" });
      },
    } as unknown as KernelClient;
    const counted = await new KernelCounter(broken, "words").count("x");
    expect(counted).toEqual({ available: false, reason: "ERR_CONNECTION_LOST" });
    expect(countText(counted)).toBe("the number of tokens is not available (ERR_CONNECTION_LOST)");
  });
});
