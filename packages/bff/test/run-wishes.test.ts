/**
 * What a page may wish for with a run (plan H13 "run again" and "fork"): the models that a new run is held to, where a word to a run works,
 * and what its requests were for. The kernel is real. stands in: the command line, which begins the runs and reads the costs.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Ports } from "../src/ports.ts";
import { NEEDS } from "../src/table.ts";
import type { RunAgents, RunCosts } from "../src/wire.ts";
import { Lab } from "./support/lab.ts";
import { Browser, codeOf } from "./support/web.ts";

let lab: Lab;
beforeAll(async () => {
  lab = await Lab.open();
});
afterAll(() => lab.close());

type Begin = NonNullable<Ports["begin"]>;
type Say = NonNullable<Ports["continueRun"]>;
const project = { id: "demo", name: "demo", branch: async () => "main" };
const signIn = async (ports: Partial<Ports>) =>
  Browser.signIn(await lab.serve({ ports: { ...lab.ports, project, ...ports } }));

describe("a new run", () => {
  it("is held to the models of this computer when the page says so, and only for a true or false", async () => {
    const begun: Parameters<Begin>[0][] = [];
    // stands in: the command line that begins a run in a process of its own. The test sees what the server hands to it.
    const begin: Begin = async (wish) => {
      begun.push(wish);
      return lab.begin(wish);
    };
    const browser = await signIn({ begin });
    const wish = { goal: "Ξανά", mode: "ask" };
    for (const [at, local_only] of [true, false, undefined].entries()) {
      const body = {
        ...wish,
        command_id: `held-wish-${at}`,
        ...(local_only === undefined ? {} : { local_only }),
      };
      expect((await browser.post("/runs", body)).status).toBe(201);
    }
    expect(begun).toEqual([{ ...wish, local_only: true }, wish, wish]);
    const wrong = await browser.post("/runs", {
      ...wish,
      command_id: "held-wish-9",
      local_only: "yes",
    });
    expect([wrong.status, codeOf(wrong), begun.length]).toEqual([400, "ERR_INVALID_REQUEST", 3]);
  });
});

describe("a message to a session", () => {
  it("names a plan or a copy of its own as its mode, and no mode that lets more happen than the conversation did", async () => {
    const said: Parameters<Say>[0][] = [];
    // stands in: the command line that goes on with a session. The real one is in `packages/cli/test/web/fork-worktree.test.ts`.
    const continueRun: Say = async (wish) => {
      said.push(wish);
      return { run_id: "run-of-the-message", session_id: wish.session_id };
    };
    const browser = await signIn({ continueRun });
    const { session_id } = await lab.at.system.call("ledger.session_create", {
      ...{ surface: "studio", mode: "ask", model_profile: "replay", project_id: "demo" },
    });
    const say = (command_id: string, mode?: string) =>
      browser.post(`/sessions/${session_id}/messages`, { command_id, text: "Συνέχισε", mode });
    for (const mode of ["plan", "worktree", undefined] as const)
      expect((await say(`mode-${mode}`, mode)).status).toBe(201);
    expect(said.map(({ mode }) => mode)).toEqual(["plan", "worktree", undefined]);
    for (const mode of ["accept_edits", "auto", "bypass", "ask", ""]) {
      const refused = await say(`mode-${mode}`, mode);
      expect([mode, refused.status, codeOf(refused)]).toEqual([mode, 400, "ERR_INVALID_REQUEST"]);
    }
    expect(said).toHaveLength(3);
  });
});

describe("what the requests of a run were for", () => {
  // stands in: the reading of the record by the program, which packages/cli/test/run-costs.test.ts has.
  const COSTS = { run_id: "run-costs", runs: 1 } as RunCosts;

  it("is asked for a run that is there and that the session may see, and for no other", async () => {
    await lab.run("run-costs", "demo");
    const asked: string[] = [];
    const costsOf = async (run_id: string) => {
      asked.push(run_id);
      return COSTS;
    };
    const server = await lab.serve({ ports: { ...lab.ports, project, costsOf } });
    const mine = await Browser.signIn(server, { projects: new Set(["demo"]) });
    expect(await mine.read<RunCosts>("/runs/run-costs/costs")).toEqual(COSTS);
    const theirs = await Browser.signIn(server, { projects: new Set(["elsewhere"]) });
    for (const [browser, run] of [
      [mine, "run-missing"],
      [theirs, "run-costs"],
    ] as const) {
      const refused = await browser.get(`/runs/${run}/costs`);
      expect([refused.status, codeOf(refused)]).toEqual([404, "ERR_NOT_FOUND"]);
    }
    expect(asked).toEqual(["run-costs"]);
  });

  it("says why there is no answer, when the program gives the server no way to it", async () => {
    await lab.run("run-costs-none", "demo");
    const refused = await (await signIn({})).get("/runs/run-costs-none/costs");
    expect([refused.status, codeOf(refused)]).toEqual([501, "ERR_UNAVAILABLE"]);
    expect(JSON.parse(refused.text).error.message).toBe(NEEDS.costs);
  });
});

describe("who works for a run", () => {
  // stands in: the reading of the record by the program, which packages/cli/test/web/agents.test.ts has.
  const AGENTS = { agents: [], more: 3 } as RunAgents;

  it("is asked for a run that is there and that the session may see, and for no other", async () => {
    await lab.run("run-agents", "demo");
    const asked: string[] = [];
    const agentsOf = async (run_id: string) => {
      asked.push(run_id);
      return AGENTS;
    };
    const server = await lab.serve({ ports: { ...lab.ports, project, agentsOf } });
    const mine = await Browser.signIn(server, { projects: new Set(["demo"]) });
    expect(await mine.read<RunAgents>("/runs/run-agents/agents")).toEqual(AGENTS);
    const theirs = await Browser.signIn(server, { projects: new Set(["elsewhere"]) });
    for (const [browser, run] of [
      [mine, "run-missing"],
      [theirs, "run-agents"],
    ] as const) {
      const refused = await browser.get(`/runs/${run}/agents`);
      expect([refused.status, codeOf(refused)]).toEqual([404, "ERR_NOT_FOUND"]);
    }
    expect(asked).toEqual(["run-agents"]);
    const none = await (await signIn({})).get("/runs/run-agents/agents");
    expect([none.status, codeOf(none)]).toEqual([501, "ERR_UNAVAILABLE"]);
    expect(JSON.parse(none.text).error.message).toBe(NEEDS.agents);
  });
});
