/**
 * The plugins of the page through its API, with the real engine (plan §11; M7.4 R27): the terminal's own account of each plugin, with
 * the eight kinds of organ in the order of the contract and their words in the language asked.
 */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";
import { signedIn, startPage, stopPages } from "../support/web-page.ts";
import { Workshop } from "../support/workshop.ts";

let shop: Workshop;
let ask: Awaited<ReturnType<typeof signedIn>>;

beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  ask = await signedIn(await startPage(shop));
}, 120_000);
afterAll(async () => {
  await stopPages();
  await shop.close();
});

const KINDS = [
  "skill_hook",
  "tokenizer",
  "toolpack",
  "automation",
  "gateway",
  "backend",
  "surface",
  "memory_context",
];

it("the eight kinds of organ are the ones of the contract, in its order", () => {
  // The contract is the source: the list above must be the enum in the generated protocol file.
  const contract = readFileSync(
    new URL("../../../protocol/src/organ.generated.ts", import.meta.url),
    "utf8",
  );
  const named = /OrganKind = z\.enum\(\[([^\]]*)\]\)/.exec(contract)?.[1] ?? "";
  expect(named.split(",").map((kind) => kind.trim().replace(/"/g, ""))).toEqual(KINDS);
});

it("the plugins come from the engine: the eight kinds with their words in Greek when the page asks in Greek", async () => {
  const response = await ask("/api/v1/organs?language=el");
  expect(response.status).toBe(200);
  const json = (await response.json()) as {
    data?: {
      plugins: {
        kind: string;
        reason?: string;
        kinds?: { kind: string; text: string }[];
        organs?: unknown[];
      };
    };
  };
  const plugins = json.data?.plugins;
  // A place without the engine says why; with it, the account is the engine's, and nothing is counted here.
  expect(plugins?.kind, plugins?.reason).toBe("answered");
  expect(plugins?.kinds?.map(({ kind }) => kind)).toEqual(KINDS);
  expect(plugins?.kinds?.every(({ kind, text }) => text !== "" && text !== kind)).toBe(true);
  expect(plugins?.organs).toEqual([]);
});
