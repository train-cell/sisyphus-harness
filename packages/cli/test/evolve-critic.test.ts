/**
 * `evolve critic` in a terminal, with a real kernel. What it refuses, it refuses before a word goes to a model. How it asks about a real
 * change and what the gate does with the answer is in `python/tests/harness_evolve/prove/test_prover_whole.py`: a trial is needed there.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { says, text } from "../../runtime/test/support/replay.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
let server: Awaited<ReturnType<Workshop["scene"]>>;

beforeAll(async () => {
  shop = await Workshop.open();
  server = await shop.scene([says(text("nobody should ask"))]);
});
afterAll(() => shop.close());

const critic = (...words: string[]) => shop.cli(["evolve", "critic", ...words]);
const runs = async () => (await shop.at.system.call("run.list", {})).runs;

describe("evolve critic", () => {
  it("wants to know which change and which experiment", async () => {
    const said = await critic("cand-1");
    expect(said.exit).toBe(2);
    expect(said.err).toContain("evolve critic needs EXPERIMENT");
  });

  it("asks nobody about a change that the kernel does not know", async () => {
    const said = await critic("cand-unknown", "plan-unknown", "--json");
    expect(said.exit).not.toBe(0);
    expect(said.screen).toContain("ERR_NOT_FOUND");
    expect(server.player.requests).toEqual([]);
    expect(await runs()).toEqual([]);
  });

  it("sends nothing to a model that costs money before somebody has said yes", async () => {
    const price = { input_per_mtok: 4, cached_input_per_mtok: 0.4, output_per_mtok: 20 };
    const model = { id: "replay-model", context_window: 128_000 };
    const provider = {
      ...{ id: "replay", dialect: "openai", base_url: `${server.url}/v1` },
      models: [{ ...model, price: { ...price, as_of: "2026-12-01" } }],
    };
    shop.models({ default: "replay/replay-model", providers: [provider] });
    const said = await critic("cand-1", "plan-1");
    expect(said.exit).toBe(3);
    expect(said.err).toContain("nothing was sent to replay/replay-model");
    expect(server.player.requests).toEqual([]);
    expect(await runs()).toEqual([]);
  });

  it("is no command that somebody finds in the list", async () => {
    const said = await shop.cli(["--help"]);
    expect(said.out).not.toContain("evolve critic");
  });
});
