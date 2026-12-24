/** Routes and errands with usual values, so that a test says only what it is about. */
import { type Errand, type Route, routeIdOf } from "../../src/routes/route.ts";

export const PRICE = {
  inputPerMtok: 3,
  cachedInputPerMtok: 0.3,
  outputPerMtok: 15,
  asOf: "2026-12-01",
};

/** A model on this computer. */
export const local = (modelId: string, more: Partial<Route> = {}): Route => ({
  routeId: routeIdOf("here", modelId),
  ...{ providerId: "here", modelId, revision: "1", isLocal: true },
  ...{ contextWindow: 64_000, maxOutputTokens: 4_096, price: null, abilities: {} },
  ...{ closed: null, ownerLimit: null, queue: 0, speed: null },
  ...more,
});

/** A model of a provider that sends a bill. */
export const remote = (modelId: string, more: Partial<Route> = {}): Route =>
  local(modelId, {
    routeId: routeIdOf("cloud", modelId),
    ...{ providerId: "cloud", isLocal: false, price: PRICE },
    ...more,
  });

export const errand = (more: Partial<Errand> = {}): Errand => ({
  ...{ taskClass: "bug_fix", language: "el", projectType: "python", projectSize: "small" },
  ...{ risk: "low", needs: ["tools"], outputTokensHigh: 8_000, preference: "balanced" },
  inputTokens: { low: 1_600, high: 6_000, held: 0 },
  privacy: { localOnly: false, allowedProviders: ["here", "cloud"] },
  named: {},
  ...{ msLeft: 2_700_000, tokensLeft: 1_000_000, usdLeft: 1 },
  ...more,
});
