import { describe, expect, it } from "vitest";
import { type RefusalCode, refusalsOf } from "../../src/routes/eligible.ts";
import type { Errand, Route } from "../../src/routes/route.ts";
import { errand, local, remote } from "../support/routes.ts";

const codes = (route: Route, work: Errand): RefusalCode[] =>
  refusalsOf(route, work).map(({ code }) => code);

const REASONS: readonly (readonly [RefusalCode, Route, Partial<Errand>])[] = [
  ["stays_here", remote("m"), { privacy: { localOnly: true, allowedProviders: ["cloud"] } }],
  [
    "provider_not_allowed",
    remote("m"),
    { privacy: { localOnly: false, allowedProviders: ["here"] } },
  ],
  ["not_the_named_one", remote("m"), { named: { routeId: local("m").routeId } }],
  ["not_the_named_one", remote("m"), { named: { providerId: "here" } }],
  ["ability_missing", local("m", { abilities: { tools: false } }), {}],
  ["too_long", local("m", { contextWindow: 5_000 }), {}],
  ["too_slow", local("m", { speed: { firstTokenMs: 900, tokensPerSecond: 9 } }), { msLeft: 900 }],
  ["too_slow", local("m"), { msLeft: 0 }],
  ["no_tokens_left", local("m"), { tokensLeft: 6_000 }],
  ["no_money_left", remote("m"), { usdLeft: 0.01 }],
  ["price_unknown", remote("m", { price: null }), {}],
  ["owner_limit", local("m", { ownerLimit: "today: no tokens are left" }), {}],
  ["closed", local("m", { closed: "nobody answers at its address" }), {}],
];

describe("who may do the work", () => {
  it("lets a model do it that nothing speaks against", () => {
    expect(codes(local("m"), errand())).toEqual([]);
    expect(codes(remote("m"), errand())).toEqual([]);
  });

  it.each(REASONS)("%s", (code, route, more) => {
    expect(codes(route, errand(more))).toEqual([code]);
    for (const { text } of refusalsOf(route, errand(more))) expect(text).toMatch(/\p{L}{3}/u);
  });

  it("says every reason and not only the first one", () => {
    const route = remote("m", {
      ...{ price: null, abilities: { tools: false }, contextWindow: 5_000 },
      closed: "nobody has written its price",
    });
    const privacy = { localOnly: true, allowedProviders: ["here"] };
    expect(codes(route, errand({ privacy, msLeft: 0, tokensLeft: 0 }))).toEqual([
      ...["stays_here", "provider_not_allowed", "ability_missing", "too_long", "too_slow"],
      ...["no_tokens_left", "price_unknown", "closed"],
    ]);
  });

  it("does not take an ability that nobody has measured for a missing one", () => {
    expect(
      codes(local("m", { abilities: {} }), errand({ needs: ["tools", "tools_at_once"] })),
    ).toEqual([]);
  });

  it("counts only what nobody can shorten against the window", () => {
    const small = local("m", { contextWindow: 8_000 });
    const long = { low: 41_000, high: 46_000, held: 40_000 };
    expect(codes(small, errand({ inputTokens: long }))).toEqual([]);
    // One that the person has named is refused only when it is certain.
    const goal = { low: 4_000, high: 9_000, held: 0 };
    expect(codes(small, errand({ inputTokens: goal }))).toEqual(["too_long"]);
    expect(codes(small, errand({ inputTokens: goal, named: { routeId: small.routeId } }))).toEqual(
      [],
    );
  });

  it("lets what costs nothing work when no money is left", () => {
    const FREE = { inputPerMtok: 0, cachedInputPerMtok: 0, outputPerMtok: 0, asOf: "2026-12-01" };
    expect(codes(local("m"), errand({ usdLeft: 0 }))).toEqual([]);
    expect(codes(remote("m", { price: FREE }), errand({ usdLeft: 0 }))).toEqual([]);
    expect(codes(remote("m"), errand({ usdLeft: 0 }))).toEqual(["no_money_left"]);
  });

  it("takes a named model without a price only while money is allowed at all", () => {
    const route = remote("m", { price: null });
    const named = { routeId: route.routeId };
    expect(codes(route, errand({ named, usdLeft: 1 }))).toEqual([]);
    expect(codes(route, errand({ named, usdLeft: 0 }))).toEqual(["price_unknown"]);
    expect(codes(route, errand({ named, usdLeft: null }))).toEqual([]);
  });

  it("counts the work that waits at a slow model", () => {
    const speed = { firstTokenMs: 1_000, tokensPerSecond: 20 };
    const left = errand({ msLeft: 2_500 });
    expect(codes(local("m", { speed, queue: 1 }), left)).toEqual([]);
    expect(codes(local("m", { speed, queue: 2 }), left)).toEqual(["too_slow"]);
  });
});
