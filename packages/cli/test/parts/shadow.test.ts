/** A change that is only watched: what it would have chosen is written down, and the work goes on as without it (plan §10.1 step 8). */
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import type { UsedPart } from "../../src/parts/in-use.ts";
import { setupOfRun } from "../../src/work/story.ts";
import { Changes, RULE, ruleOf, SETTING, settingOf } from "../support/changes.ts";
import { Workshop, writes } from "../support/workshop.ts";

let shop: Workshop;
let changes: Changes;
beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  changes = await Changes.in(shop);
  await shop.scene([says(text("Έτοιμο."))]);
});
afterEach(closeReplays);
afterAll(() => shop.close());

interface Seen {
  readonly project_id: string;
  readonly parts: readonly UsedPart[];
  readonly prompt: string;
  readonly requests: number;
  readonly effects: number;
}

let files = 0;
async function run(): Promise<Seen> {
  files += 1;
  const name = `σημείωση-${files}.md`;
  const server = await shop.modelSays([writes(name, "ναι\n"), says(text("Έτοιμο."))]);
  const words = ["run", `Γράψε το ${name}`, "-m", "accept-edits", "--check", `test -f '${name}'`];
  const done = await shop.cli([...words, "--json"]);
  expect(done.exit, done.err).toBe(0);
  const { run_id } = done.json() as { run_id: string };
  // The question is about an open run only, so the record itself is read.
  const ledger = new DatabaseSync(join(shop.at.home, "state/ledger.sqlite"), { readOnly: true });
  const count = "SELECT count(*) AS n FROM effects WHERE run_id = ?";
  const effects = Number(ledger.prepare(count).get(run_id)?.n);
  ledger.close();
  const { contract } = await shop.at.system.call("run.get", { run_id });
  const { requests } = server.player;
  return {
    project_id: contract.project.project_id,
    parts: (await setupOfRun(shop.at.system, run_id))?.parts ?? [],
    prompt: JSON.stringify(requests[0]?.request),
    requests: requests.length,
    effects,
  };
}

describe("a watched change", () => {
  it("chooses beside the work, costs no request and no effect, and goes on after five conversations", async () => {
    const usual = await run();
    const { project_id } = usual;
    expect([usual.requests, usual.effects]).toEqual([2, 1]);
    await changes.watched("setting-1", SETTING, settingOf(0.000_1, 0), project_id);
    await changes.watched("rule-1", RULE, ruleOf("Γράψε λίγα", "Γράψε καλά"), project_id);
    const seen: Seen[] = [];
    for (let at = 0; at < 5; at += 1) seen.push(await run());
    for (const one of seen) {
      expect([one.requests, one.effects, one.parts]).toEqual([usual.requests, usual.effects, []]);
      expect(one.prompt).not.toContain("Γράψε καλά");
    }
    const setting = await changes.story("setting-1");
    // The old one would not have shortened such a short conversation, the new one at once.
    expect(setting.watched).toEqual({ sessions: 5, choices: 10, different: 5, errors: 0 });
    const rule = await changes.story("rule-1");
    expect(rule.watched).toEqual({ sessions: 5, choices: 5, different: 5, errors: 0 });
    expect(rule.status).toBe("shadow");
    expect(await changes.step("promotion.start_canary", "rule-1")).toBe("canary");
  });

  it("that cannot choose is written down as an error, and the work does not notice", async () => {
    const { project_id } = await run();
    await changes.reject("setting-1");
    const broken = { "compaction.json": '{"trigger_ratio": 7}' };
    await changes.watched("setting-2", SETTING, broken, project_id);
    const { requests } = await run();
    expect(requests).toBe(2);
    expect((await changes.story("setting-2")).watched).toMatchObject({ sessions: 1, errors: 1 });
  });
});
