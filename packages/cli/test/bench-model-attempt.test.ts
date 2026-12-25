/** One exercise that breaks off: its run has an end, whenever that happens (plan Appendix J2, "Proof"). */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { KernelClient } from "@harness/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Workshop as Bench } from "../src/bench/hardware/workshop.ts";
import { attempt } from "../src/bench/model/attempt.ts";
import { modelsIn } from "../src/models/settings.ts";
import { lookOf } from "../src/show/look.ts";
import { chooseModel, type KnownModel, meet } from "../src/work/provider.ts";
import { type Student, strong, student } from "./support/student.ts";
import { Workshop } from "./support/workshop.ts";

const EXERCISE = { prompt: "Say yes.", files: [{ path: "a.txt", text: "ένα\n" }] };
const LIMITS = { time_limit_s: 60, token_limit: 40_000, cost: null };

let shop: Workshop;
let model: Student;
let known: KnownModel;
let temporary: string;

beforeAll(async () => {
  shop = await Workshop.open();
  model = await student([], strong);
  temporary = mkdtempSync(join(tmpdir(), "t-"));
  const provider = {
    ...{ id: "here", dialect: "openai", base_url: `${model.url}/v1` },
    models: [{ id: model.id, context_window: 128_000 }],
  };
  const file = modelsIn(JSON.stringify({ providers: [provider] }));
  known = await meet(chooseModel(file, `here/${model.id}`), new AbortController().signal);
});
afterAll(async () => {
  await model.close();
  rmSync(temporary, { recursive: true, force: true });
  await shop.close();
});

/** An attempt whose calls to the kernel a test can see. */
async function tried(
  after: (method: string) => void,
  signal: AbortSignal,
  around?: () => never,
): Promise<unknown> {
  const { system } = shop.at;
  // watches: which calls the real kernel has answered.
  const call = async (...words: Parameters<KernelClient["call"]>) => {
    const answer = await system.call(...words);
    after(words[0]);
    return answer;
  };
  const workshop = Bench.open({ TMPDIR: temporary }, "mbench");
  const io = { stdout: {}, env: {} } as Parameters<typeof lookOf>[0];
  try {
    return await attempt(
      {
        // watches: the same calls, for whoever makes the attempt.
        ...{ appHome: shop.at.home, system: { call } as Pick<KernelClient, "call"> },
        ...{ model: known, workshop, signal, look: lookOf(io, true) },
      },
      EXERCISE,
      LIMITS,
      around === undefined ? {} : { around },
    ).catch((error: unknown) => error);
  } finally {
    await workshop.close();
  }
}

const open = async () => {
  const { runs } = await shop.at.system.call("run.list", { open: true });
  return runs.map(({ state }) => state);
};

describe("an exercise that breaks off", () => {
  it("before its run works leaves no run without an end", async () => {
    const stop = new AbortController();
    const said = await tried((method) => {
      if (method === "run.submit") stop.abort(new Error("the person stops it"));
    }, stop.signal);
    expect(said).toMatchObject({ message: "the person stops it" });
    expect(await open()).toEqual([]);
  });

  it("because of this program leaves none either, and says why", async () => {
    const said = await tried(
      () => undefined,
      new AbortController().signal,
      () => {
        throw new Error("the meter is broken");
      },
    );
    expect(said).toMatchObject({ message: "the meter is broken" });
    expect(await open()).toEqual([]);
    expect(model.answers).toBe(0);
  });
});
