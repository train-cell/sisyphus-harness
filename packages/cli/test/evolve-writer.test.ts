/**
 * `evolve writer` in a terminal, with a real kernel: what the engine gets for its wish, and when it gets nothing (plan §10.1, §10.7). How a
 * whole tool comes out of an answer is in `grow/own-model.test.ts`.
 * stands in: the model, a replay server, which is outside of us.
 */
import type { ReplayServer } from "@harness/testkit";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { EXIT } from "../src/exit.ts";
import { untilNobodyAsks } from "./support/cut-off.ts";
import type { Around } from "./support/terminal.ts";
import { Workshop } from "./support/workshop.ts";

const SLOWLY = { timeout: 20_000, interval: 25 };
const LINE = "Stay in the folder of the project that was named.";
const WISH = { wanted: "line", language: "en", cause: "wrong_project", now: "", letters: 200 };
const PRICE = { input_per_mtok: 4, cached_input_per_mtok: 0.4, output_per_mtok: 20 };
const USED = { dialect: "openai", prompt_tokens: 1_000, completion_tokens: 100, cached_tokens: 0 };

let shop: Workshop;
let server: ReplayServer;

const models = (more: object = {}) =>
  shop.models({
    default: "replay/replay-model",
    providers: [
      {
        ...{ id: "replay", dialect: "openai", base_url: `${server.url}/v1` },
        models: [
          { id: "replay-model", context_window: 128_000, max_output_tokens: 4_096, ...more },
        ],
      },
    ],
  });
/** A model that is paid, and a person who allows it five dollars a day. */
const priced = () => {
  models({ price: { ...PRICE, as_of: "2026-12-01" } });
  shop.limits({ day: { max_cost_usd: 5 } });
};
const answers = async (turn: object) => {
  server = await shop.modelSays([{ ...turn, usage: USED }]);
};
const writer = (around: Around = {}, ...words: string[]) => {
  const command = ["evolve", "writer", "--model", "replay/replay-model", ...words, "--json"];
  return shop.cli(command, { env: shop.env, input: JSON.stringify(WISH), ...around });
};
const newest = async () => {
  const { runs } = await shop.at.system.call("run.list", { limit: 50 });
  return shop.at.system.call("run.get", { run_id: runs[0]?.run_id ?? "" });
};

beforeAll(async () => {
  shop = await Workshop.open();
  server = await shop.scene([says(text("Nobody should ask."))]);
});
beforeEach(() => models());
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

describe("evolve writer", () => {
  it("gives the text with what it took, and the model gets no tool", async () => {
    await answers(says(text(LINE)));
    const said = await writer();
    expect(said.exit, said.err).toBe(0);
    // Nobody is paid for a model on this computer, and the engine may count with that.
    expect(said.json()).toEqual({ text: LINE, tokens: 1_100, cost_usd: 0 });
    const [request] = server.player.requests;
    expect(JSON.stringify(request)).toContain("wrong_project");
    expect(request).toMatchObject({ request: { tools: [] } });
    const { contract } = await newest();
    expect([contract.mode, contract.tool_classes]).toEqual(["ask", []]);
  });

  it("tells the engine what was paid for it", async () => {
    priced();
    await answers(says(text(LINE)));
    const said = await writer({}, "--yes");
    expect(said.exit, said.err).toBe(0);
    const { cost_usd } = said.json() as { cost_usd: number };
    expect(cost_usd).toBeCloseTo((1_000 * 4 + 100 * 20) / 1_000_000, 9);
  });

  it("sends nothing to another computer without a yes, also when nobody is paid there", async () => {
    const free = { input_per_mtok: 0, cached_input_per_mtok: 0, output_per_mtok: 0 };
    const model = { id: "replay-model", price: { ...free, as_of: "2026-12-01" } };
    const far = { id: "replay", dialect: "openai", base_url: "https://models.invalid/v1" };
    shop.models({ default: "replay/replay-model", providers: [{ ...far, models: [model] }] });
    const count = async () => (await shop.at.system.call("run.list", { limit: 50 })).runs.length;
    const before = await count();
    const said = await writer();
    expect([said.exit, said.screen]).toEqual([
      3,
      expect.stringContaining("nothing was sent to replay/replay-model"),
    ]);
    expect(await count()).toBe(before);
  });

  it("gives nothing when the money of the person has stopped it, and says so", async () => {
    priced();
    await answers(says(text(LINE)));
    const said = await writer({}, "--yes", "--max-cost", "0.0001");
    expect(said.exit).not.toBe(0);
    expect(said.screen).toContain("the money that you have allowed is used up");
    expect(said.screen).not.toContain(LINE);
  });

  it("gives nothing when the model has said nothing", async () => {
    await answers(says());
    const said = await writer();
    expect(said.exit).not.toBe(0);
    expect(said.screen).toContain("has written nothing");
  });

  it("gives nothing of an answer that was cut off", async () => {
    await answers({ chunks: [text("Stay in the folder of")], finish: "length" });
    const said = await writer();
    expect(said.exit, said.out).not.toBe(0);
    expect(said.screen).toContain("has not written its answer to the end");
    expect(said.screen).not.toContain("Stay in");
  });

  it("ends with its run when whoever has asked stops it", async () => {
    await shop.modelSays([says(text("Never.", 1))], { sleep: untilNobodyAsks });
    const stop = new AbortController();
    const said = writer({ interrupted: stop.signal });
    const open = async () => (await shop.at.system.call("run.list", { open: true })).runs;
    await expect.poll(async () => (await open()).length, SLOWLY).toBe(1);
    stop.abort();
    expect((await said).exit).toBe(EXIT.interrupted);
    expect(await open()).toEqual([]);
  });
});
