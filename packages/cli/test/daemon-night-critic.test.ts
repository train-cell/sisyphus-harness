/**
 * The critic that a night asks (plan §10.3, §10.5): the command that the lasting program gives to the engine has to be one that the command line
 * takes, for each amount of the owner, and the engine has to hear how many dollars one question to it may cost. Real kernel, real command line.
 * stands in: the server of the models, which is outside of us. It says who it is, as Ollama does, and it is asked for no answer here.
 */
import { execFileSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { handsOf } from "../src/daemon/night-hands.ts";
import { PROGRAM } from "../src/daemon/spawn.ts";
import { Workshop } from "./support/workshop.ts";

const ROOT = resolve(import.meta.dirname, "../../..");
const DIGEST = "b".repeat(64);
const PRICE = { input_per_mtok: 3, cached_input_per_mtok: 0.3, output_per_mtok: 15 };
const NO_PRICE = { input_per_mtok: 0, cached_input_per_mtok: 0, output_per_mtok: 0 };

let shop: Workshop;
let server: Server;
let answers: number;

beforeAll(async () => {
  const details = { quantization_level: "Q4_K_M" };
  const one = { name: "judge", model: "judge", digest: DIGEST, details };
  const known: Readonly<Record<string, unknown>> = {
    "/v1/models": { data: [{ id: "judge", object: "model" }] },
    "/api/tags": { models: [one] },
    "/api/show": { model_info: {} },
  };
  server = createServer((request, response) => {
    if (request.url === "/v1/chat/completions") answers += 1;
    request.resume();
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(known[request.url ?? ""] ?? {}));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
});
beforeEach(async () => {
  answers = 0;
  shop = await Workshop.open();
  execFileSync(
    join(ROOT, ".venv/bin/python"),
    [
      ...["-m", "tests.harness_evolve.night.home", shop.at.home],
      ...["measured", "here", "judge", DIGEST, "Q4_K_M"],
    ],
    { cwd: join(ROOT, "python"), stdio: ["ignore", "ignore", "inherit"] },
  );
});
afterEach(() => shop.close());

const withPrice = (price: object | null) => {
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  const known = price === null ? {} : { price: { ...price, as_of: "2026-12-01" } };
  const model = { id: "judge", context_window: 128_000, ...known };
  const provider = { id: "here", dialect: "openai", base_url: url, models: [model] };
  shop.models({ default: "here/judge", providers: [provider] });
};
const allows = async (dollars: string) => {
  const said = await shop.cli(["flags", "set", "trust.night_dollars", dollars]);
  expect(said.exit, said.err).toBe(0);
};
const criticNow = async () => {
  const { hands, without } = await handsOf({
    ...{ appHome: shop.at.home, system: shop.at.system },
    signal: new AbortController().signal,
  });
  expect(without).toEqual([]);
  return hands[0]?.critic ?? expect.unreachable("there is a critic");
};
/** The words of the command as the engine starts it. Nobody knows this change, so the kernel is the first who says no. */
const asks = async (command: readonly string[]) => {
  expect(command[1]).toBe(PROGRAM);
  return shop.cli([...command.slice(2), "cand-unknown", "plan-unknown"]);
};

describe("the critic of a night", () => {
  // 5 % of 3 dollars are 0.15000000000000002 for this kind of number, and 5 % of 0.45 have five digits.
  it.each([
    ["20", 1],
    ["3", 0.15],
    ["7", 0.35],
    ["0.45", 0.0225],
    ["0.333", 0.0166],
  ])(
    "that costs money is asked within its part of %s dollars, and the engine hears it",
    async (dollars, most) => {
      withPrice(PRICE);
      await allows(dollars);
      const { command, most_usd } = await criticNow();
      const said = await asks(command);
      expect(said.screen).toContain("ERR_NOT_FOUND");
      expect(most_usd).toBe(most);
      expect(answers).toBe(0);
    },
  );

  it.each([
    ["without a price", null],
    ["with a price of zero", NO_PRICE],
  ])("on this computer %s needs no yes", async (_, price) => {
    withPrice(price);
    const { command, most_usd } = await criticNow();
    const said = await asks(command);
    expect(said.screen).toContain("ERR_NOT_FOUND");
    expect(most_usd).toBeNull();
    expect(answers).toBe(0);
  });
});
