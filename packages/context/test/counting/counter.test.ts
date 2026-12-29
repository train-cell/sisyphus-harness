/** Counts through the real kernel, and what is said when nobody can count (plan H6). */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
import { writeTokenizer } from "../support/tokenizer.ts";

let models = "";
let kernel: RunningKernel;
let system: KernelClient;

beforeAll(async () => {
  models = mkdtempSync(join(tmpdir(), "ctx-models-"));
  writeTokenizer(models, "words", ["μνήμη", "test"]);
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
    writeTokenizer(models, "words", ["άλλο"]);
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

  it("names the exact model only for a caller whose switch is on, and never beside a tokenizer file", async () => {
    const asked: unknown[] = [];
    // watches: what the counter asks the real kernel, which answers every call itself. Nobody can see this from outside.
    const listening: Pick<KernelClient, "call"> = {
      call(method, params, options) {
        if (method === "tokenizer.count") asked.push(params);
        return system.call(method, params, options);
      },
    };
    const exact = {
      provider_id: "remote",
      model_id: "model",
      model_version: "1",
      quantization: null,
    };
    const off = await new KernelCounter(listening, "remote/model").count("Δες το τεστ");
    const on = await new KernelCounter(listening, "remote/model", exact).count("Δες το τεστ");
    expect(asked[0]).not.toHaveProperty("calibrated");
    expect(asked[1]).toEqual({ ...(asked[0] as object), calibrated: exact });
    // Nothing was learned about this model, so whoever has switched it on gets the same count.
    expect(on).toEqual(off);
    writeTokenizer(models, "words", ["μνήμη", "test"]);
    await system.call("tokenizer.discover_local", { root: models, model_id: "words", samples });
    await new KernelCounter(listening, "words", { ...exact, model_id: "words" }).count("μνήμη");
    expect(asked[2]).toHaveProperty("profile_id");
    expect(asked[2]).not.toHaveProperty("calibrated");
  });

  it("uses a tokenizer that somebody finds after the first count", async () => {
    const counter = new KernelCounter(system, "later");
    const id = async () => {
      const counted = await counter.count("later");
      return counted.available ? counted.count.profile_id : counted.reason;
    };
    expect(await id()).toBe("estimate-without-tokenizer");
    expect(await counter.profile()).toBeNull();
    writeTokenizer(models, "later", ["later"]);
    await system.call("tokenizer.discover_local", { root: models });
    expect(await id()).toBe((await counter.profile())?.profile.profile_id);
    expect(await id()).toMatch(/^tok-/);
  });

  it("asks once for all texts of a request whether a tokenizer is there, and finds a new one for the next request", async () => {
    const asked: string[] = [];
    // watches: what is asked of the real kernel, which answers every question itself.
    const listening: Pick<KernelClient, "call"> = {
      call(method, params, options) {
        asked.push(method);
        return system.call(method, params, options);
      },
    };
    const looks = () => asked.splice(0).filter((method) => method === "tokenizer.list_profiles");
    const counter = new KernelCounter(listening, "meanwhile");
    const id = async () => {
      const counted = await counter.count("meanwhile");
      return counted.available ? counted.count.profile_id : counted.reason;
    };
    counter.nextRequest();
    const first = [await id(), await id(), await id(), await counter.profile()];
    expect(looks()).toHaveLength(1);
    writeTokenizer(models, "meanwhile", ["meanwhile"]);
    await system.call("tokenizer.discover_local", { root: models });
    // All texts of one request are counted in one way.
    expect([...first, await id()]).toEqual([
      ...["estimate-without-tokenizer", "estimate-without-tokenizer", "estimate-without-tokenizer"],
      ...[null, "estimate-without-tokenizer"],
    ]);
    expect(looks()).toHaveLength(0);
    counter.nextRequest();
    expect(await id()).toMatch(/^tok-/);
    expect(await id()).toMatch(/^tok-/);
    expect(looks()).toHaveLength(1);
    // A tokenizer that was found is not looked for again.
    counter.nextRequest();
    await id();
    expect(looks()).toHaveLength(0);
  });

  it("is openly not available when nobody can count", async () => {
    // Another kernel, which ends as in a crash.
    const own = await makeHome();
    const running = await startKernel(own);
    const lost = await KernelClient.connect({ appHome: own, as: "system" });
    const counter = new KernelCounter(lost, "words");
    expect(await counter.count("x")).toMatchObject({ available: true });
    await killKernel(running);
    const counted = await counter.count("x");
    lost.close();
    expect(counted).toEqual({ available: false, reason: "ERR_KERNEL_NOT_RUNNING" });
    expect(countText(counted)).toBe(
      "the number of tokens is not available (ERR_KERNEL_NOT_RUNNING)",
    );
  });
});
