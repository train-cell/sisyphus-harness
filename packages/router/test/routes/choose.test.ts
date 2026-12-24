import { describe, expect, it } from "vitest";
import {
  chooseRoute,
  decisionOf,
  type NoRoute,
  type RouteChoice,
  type RouterInput,
} from "../../src/routes/choose.ts";
import type { OutcomeRow } from "../../src/routes/outcomes.ts";
import { type Errand, PREFERENCES, type Route } from "../../src/routes/route.ts";
import { defaultRules } from "../../src/routes/rules.ts";
import { errand, local, remote } from "../support/routes.ts";

const [small, middle, strong] = [local("small"), local("middle"), remote("strong")];

/** Finished tasks of the kind of `errand()`. */
const row = (
  route: Route,
  verified: number,
  tries: number,
  more: Partial<OutcomeRow> = {},
): OutcomeRow => ({
  ...{ provider_id: route.providerId, model_id: route.modelId, model_revision: route.revision },
  ...{ policy: "p", task_class: "bug_fix", language: "el", project_type: "python" },
  ...{ tries, verified, cost_usd: 0, wall_ms: tries * 1_000 },
  ...more,
});

const input = (more: Partial<RouterInput> = {}): RouterInput => ({
  ...{ routes: [small, middle, strong], usual: middle.routeId, rules: defaultRules() },
  ...{ outcomes: [], policyOf: () => "p" },
  ...more,
});

function chosen(work: Partial<Errand>, more: Partial<RouterInput> = {}): RouteChoice {
  const choice = chooseRoute(errand(work), input(more));
  if (choice.selected === null) throw new Error(choice.reason);
  return choice;
}
const nobody = (work: Partial<Errand>, more: Partial<RouterInput> = {}): NoRoute => {
  const choice = chooseRoute(errand(work), input(more));
  if (choice.selected !== null) throw new Error("somebody was chosen");
  return choice;
};
const nameIn = ({ selected }: RouteChoice) => selected.route.modelId;

describe("the choice of a model", () => {
  it("keeps the one that the person uses while nothing is proven, and says so", () => {
    const choice = chosen({});
    expect([nameIn(choice), choice.basis]).toEqual(["middle", "usual"]);
    expect(choice.reason).toContain("here/middle: it is the one that you use");
    expect(choice.reason).toContain("no model has proven yet that it finishes 80 %");
    expect(choice.reason).toContain("(rule everything-else)");
    expect(choice.eligible).toHaveLength(3);
  });

  it("does not take a few lucky tasks for a proof", () => {
    const lucky = chosen({}, { outcomes: [row(small, 19, 19)] });
    expect([nameIn(lucky), lucky.basis]).toEqual(["middle", "usual"]);
    // Twenty of twenty prove 83 % and more, eighteen of twenty do not prove 80 %.
    expect(nameIn(chosen({}, { outcomes: [row(small, 20, 20)] }))).toBe("small");
    expect(nameIn(chosen({}, { outcomes: [row(small, 18, 20)] }))).toBe("middle");
  });

  it("asks for more proof when a mistake costs more", () => {
    const outcomes = [row(small, 20, 20)];
    expect(nameIn(chosen({ risk: "high" }, { outcomes }))).toBe("middle");
    expect(chosen({ risk: "high" }, { outcomes }).rule.id).toBe("risky");
  });

  it("takes of the proven ones the cheapest, the fastest or the surest", () => {
    const outcomes = [
      row(small, 95, 100, { cost_usd: 1, wall_ms: 900_000 }),
      row(middle, 94, 100, { cost_usd: 2, wall_ms: 300_000 }),
      row(strong, 100, 100, { cost_usd: 9, wall_ms: 400_000 }),
    ];
    const by = (preference: Errand["preference"]) => nameIn(chosen({ preference }, { outcomes }));
    expect([by("economy"), by("balanced"), by("thorough")]).toEqual(["small", "middle", "strong"]);
    const { reason } = chosen({ preference: "economy" }, { outcomes });
    expect(reason).toMatch(
      /^here\/small: it finished 95 of 100 tasks of this kind, language and sort of project, which proves at least 88 %\. 80 % are asked for, because .* Of the models that reach it, it costs least for a finished one$/,
    );
  });

  it("says what has decided, and nothing that nobody knows", () => {
    const why = (outcomes: OutcomeRow[], preference: Errand["preference"] = "economy") =>
      chosen({ preference }, { outcomes }).reason.split("which proves")[1];
    const [unknown, slow] = [{ cost_usd: null }, { cost_usd: null, wall_ms: 900_000 }];
    // Nobody knows a cost, so the time has decided.
    const byTime = why([row(small, 100, 100, slow), row(middle, 100, 100, unknown)]);
    expect(byTime).toMatch(/Of the models that reach it, it finishes one soonest$/);
    expect(byTime).not.toContain("costs least");
    // Nothing is known that could tell them apart.
    const nothing = { cost_usd: null, wall_ms: null };
    const byUse = why([row(small, 100, 100, nothing), row(middle, 100, 100, nothing)], "balanced");
    expect(byUse).toMatch(/Nothing that is known tells .* apart, and it is the one that you use$/);
    // One that is known is only the least of the known ones.
    expect(why([row(small, 100, 100, unknown), row(strong, 100, 100, { cost_usd: 50 })])).toMatch(
      /it costs least for a finished one, as far as anybody knows$/,
    );
    expect(why([row(small, 100, 100, unknown)])).toMatch(/It is the only one that reaches it$/);
  });

  it("never lets a price win that nobody knows", () => {
    const outcomes = [
      row(small, 100, 100, { cost_usd: null }),
      row(strong, 100, 100, { cost_usd: 50 }),
    ];
    expect(nameIn(chosen({ preference: "economy" }, { outcomes }))).toBe("strong");
  });

  it("forgets what was counted with other words, settings or versions", () => {
    const old = [{ policy: "before" }, { model_revision: "0" }, { task_class: "feature" as const }];
    for (const more of old) {
      const outcomes = [row(small, 100, 100, more)];
      expect(nameIn(chosen({}, { outcomes }))).toBe("middle");
    }
  });

  it("widens the group when there are too few tasks just like this one, and says it", () => {
    const outcomes = [row(small, 10, 10), row(small, 90, 90, { project_type: "rust" })];
    const first = chosen({}, { outcomes });
    expect(first.reason).toContain("100 of 100 tasks of this kind and language,");
    const second = chosen({ language: "mixed" }, { outcomes });
    expect(second.selected.record?.like).toBe("same_class");
    expect(second.reason).toContain("100 of 100 tasks of this kind,");
  });

  it("obeys the person", () => {
    const outcomes = [row(small, 100, 100)];
    const named = { routeId: strong.routeId };
    const choice = chosen({ named }, { outcomes });
    expect([nameIn(choice), choice.basis]).toEqual(["strong", "named"]);
    expect(choice.reason).toBe("cloud/strong: you have chosen it");
    expect(choice.eligible).toHaveLength(1);
    // One that may not do it is not swapped for another one.
    expect(nobody({ named, usdLeft: 0 }).reason).toContain("cloud/strong: one request can cost");
  });

  it("stays with the model of a conversation, and only while that one may do it", () => {
    const outcomes = [row(small, 100, 100)];
    const stays = chosen({}, { outcomes, goesOn: true });
    expect([nameIn(stays), stays.basis]).toEqual(["middle", "stays"]);
    const routes = [small, { ...middle, abilities: { tools: false } }, strong];
    expect(nameIn(chosen({}, { outcomes, goesOn: true, routes }))).toBe("small");
  });

  it("goes to one of this computer first when the usual one may not do it", () => {
    const routes = [strong, small];
    const usual = remote("gone").routeId;
    const choice = chosen({}, { routes, usual });
    expect([nameIn(choice), choice.basis]).toEqual(["small", "first_allowed"]);
  });
});

describe("a model of this computer that does not answer", () => {
  const down = { ...middle, closed: "nobody answers at its address" };

  it("is no reason to send the work away, also when a key for another one is there", () => {
    const choice = nobody({}, { routes: [down, strong] });
    const why = choice.refused.map(({ refusals }) => refusals.map(({ code }) => code));
    expect(why).toEqual([["closed"], ["instead_of_local"]]);
    expect(choice.reason).toContain("no reason to send the work to another computer");
  });

  it("gives its place to another one of this computer", () => {
    const choice = chosen({}, { routes: [small, down, strong] });
    expect([nameIn(choice), choice.eligible.length]).toEqual(["small", 1]);
  });

  it("changes nothing when another one was the better choice anyway", () => {
    const outcomes = [row(strong, 100, 100)];
    expect(nameIn(chosen({}, { routes: [small, down, strong], outcomes }))).toBe("strong");
  });

  it("is judged by the best that it has shown, because nobody says now which version it is", () => {
    const outcomes = [
      row(middle, 0, 50, { model_revision: "0" }),
      row(middle, 100, 100, { wall_ms: 1_000 }),
      row(strong, 100, 100, { wall_ms: 900_000 }),
    ];
    const unknown = { ...down, revision: "unreported-1" };
    const policyOf = ({ routeId }: Route) => (routeId === down.routeId ? "another" : "p");
    const choice = nobody({}, { routes: [unknown, strong], outcomes, policyOf });
    expect(choice.reason).toContain("no reason to send the work to another computer");
  });

  it("does not hide another reason that it has", () => {
    const routes = [{ ...down, abilities: { tools: false } }, strong];
    expect(nameIn(chosen({}, { routes }))).toBe("strong");
  });
});

/** Numbers from a seed, so that a failure can be played again. */
function* dice(seed: number): Generator<number, never> {
  for (let state = seed; ; ) {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    yield state / 2_147_483_648;
  }
}

describe("any errand and any routes", () => {
  it("never give a run more than its contract has", () => {
    const next = dice(20261224);
    const roll = () => next.next().value;
    const one = <T>(...of: readonly T[]): T => of[Math.floor(roll() * of.length)] as T;
    let served = 0;
    for (let round = 0; round < 4_000; round += 1) {
      const routes = Array.from({ length: 1 + Math.floor(roll() * 4) }, (_, at): Route => {
        const make = one(local, remote);
        const more = {
          ...{ contextWindow: one(4_000, 32_000, 200_000), queue: one(0, 0, 3) },
          abilities: one<Route["abilities"]>({}, { tools: false }, { tools: true }),
          closed: one(null, null, null, "it is away"),
          ownerLimit: one(null, null, null, "this month: no money is left"),
        };
        return make(
          `m${at}`,
          make === remote ? { ...more, price: one(null, remote("x").price) } : more,
        );
      });
      const work: Partial<Errand> = {
        privacy: {
          localOnly: one(true, false),
          allowedProviders: one(["here"], ["cloud"], ["here", "cloud"], []),
        },
        ...{ usdLeft: one(null, 0, 0.001, 5), tokensLeft: one(null, 3_000, 90_000) },
        ...{
          preference: one(...PREFERENCES),
          risk: one("low", "high"),
          msLeft: one(null, 0, 9_000),
        },
        named: one({}, {}, { routeId: routes[0]?.routeId ?? "" }, { providerId: "here" }),
      };
      const outcomes = routes.map((route) => row(route, one(0, 10, 40), 40));
      const more = {
        routes,
        usual: routes.at(-1)?.routeId ?? "",
        outcomes,
        goesOn: one(true, false),
      };
      const choice = chooseRoute(errand(work), input(more));
      if (choice.selected === null) continue;
      served += 1;
      const { route } = choice.selected;
      for (const { route: other } of choice.eligible) {
        expect(work.privacy?.allowedProviders).toContain(other.providerId);
        if (work.privacy?.localOnly) expect(other.isLocal).toBe(true);
      }
      expect(choice.eligible).toContain(choice.selected);
      expect([route.closed, route.ownerLimit, route.abilities.tools ?? true]).toEqual([
        null,
        null,
        true,
      ]);
      if (work.named?.routeId !== undefined) expect(route.routeId).toBe(work.named.routeId);
      if (work.named?.providerId !== undefined) expect(route.providerId).toBe("here");
      const cost = choice.selected.option.estimate?.cost_usd_high ?? 0;
      if (work.usdLeft !== null) expect(cost).toBeLessThanOrEqual(work.usdLeft ?? 0);
      // Who may do it does not depend on what the person likes.
      for (const preference of PREFERENCES) {
        const again = chooseRoute(errand({ ...work, preference }), input(more));
        expect(again.refused.map(({ route }) => route.routeId)).toEqual(
          choice.refused.map(({ route }) => route.routeId),
        );
      }
    }
    expect(served).toBeGreaterThan(250);
  });
});

describe("the decision for the record", () => {
  it("has the choice, the others, the refused ones with their reasons, and no word of the task", () => {
    const routes = [small, { ...middle, abilities: { tools: false } }, strong];
    const choice = chosen({}, { routes, usual: small.routeId });
    const place = { runId: "run-1", step: 0, policy: "p", shadow: strong.routeId };
    const decision = decisionOf(choice, place);
    expect(decision).toMatchObject({
      ...{
        run_id: "run-1",
        step: 0,
        task_class: "bug_fix",
        language: "el",
        project_type: "python",
      },
      ...{ selected: small.routeId, rule: "everything-else", shadow_choice: strong.routeId },
      refused: [
        { route_id: middle.routeId, name: "here/middle", reasons: ["it cannot call tools"] },
      ],
      estimate: { input_tokens_low: 1_600, input_tokens_high: 6_000, cost_usd_high: 0 },
    });
    expect(decision.eligible.map(({ model_id }) => model_id)).toEqual(["small", "strong"]);
    expect(decision).not.toHaveProperty("fallback_trigger");
    expect(decisionOf(choice, { ...place, fallback: "fallback" }).fallback_trigger).toBe(
      "fallback",
    );
  });

  it("says that a price is unknown and never that it is zero", () => {
    const route = remote("m", { price: null });
    const choice = chosen({ named: { routeId: route.routeId } }, { routes: [route] });
    expect(choice.selected.option.estimate?.cost_usd_high).toBeNull();
  });
});
