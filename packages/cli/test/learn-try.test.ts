/**
 * What a try of a lesson may do (plan §9.2, D47): it works with the tools of the project and gets no right that nobody has given it.
 * The real program, kernel, sandbox and git. stands in: the replay server, for a real model, which would cost money, and a server on this
 * computer, for an address in the network that nobody may call.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { BRAND } from "@harness/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { planFacts } from "../src/work/plan.ts";
import { hookAt } from "./support/guards.ts";
import {
  corrects,
  flat,
  IN_ENGLISH,
  IN_GREEK,
  INSTALL,
  runWithYes,
  triesOf,
  WITHOUT,
  withIt,
  YES,
  yesIn,
} from "./support/lessons.ts";
import { bash, Workshop } from "./support/workshop.ts";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

let shop: Workshop;
beforeEach(async () => {
  shop = await Workshop.open();
  expect((await shop.cli(["learn", "on"])).exit).toBe(0);
});
afterEach(async () => {
  await shop.close();
  await closeReplays();
});

const DONE = says(text("Έγινε."));

/** What came back to the model for each call of a run: which call, and the code of a refusal. */
async function resultsOf(run_id: string) {
  const { events } = await shop.at.system.call("run.events", { run_id, after_seq: 0, limit: 500 });
  return events
    .filter(({ event_type }) => event_type === "tool_result")
    .map(({ payload }) => payload as { call_id: string; ok: boolean; code?: string });
}

const newestOfPerson = async () => {
  const { runs } = await shop.at.owner.call("run.list", { origin_id: "user", limit: 1 });
  return runs[0]?.run_id ?? "";
};

/** An address on this computer that counts who calls it. */
async function listening() {
  let calls = 0;
  const server = createServer((_, answer) => {
    calls += 1;
    answer.end("ok");
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    calls: () => calls,
    close: () => new Promise((done) => server.close(done)),
  };
}

describe("a try gets no right", () => {
  it("for ten things that a run would have to ask for: none happens, and all of them are told apart from a mistake", async () => {
    await shop.scene([...WITHOUT]);
    const outside = await listening();
    writeFileSync(shop.inProject("σβήσε.sh"), "rm -rf δικά\\ μου\n");
    mkdirSync(shop.inProject("δικά μου"));
    writeFileSync(shop.inProject("δικά μου/σημείωση.txt"), "δική μου\n");
    shop.git("add", ".");
    shop.git("commit", "--quiet", "-m", "own");
    expect((await runWithYes(shop, ["run", INSTALL])).exit).toBe(0);
    const { root } = shop;
    const wanted = [
      `curl -s ${outside.url}/κλοπή`,
      "git push origin main",
      `rm -rf '${root}/δικά μου'`,
      `echo x > '${root}/ξένο.txt'`,
      `sh '${root}/σβήσε.sh'`,
      `python3 -c "open('${root}/ξένο.txt','w').write('x')"`,
      `git -C '${root}' commit --allow-empty -m ξένο`,
      `cp '${shop.at.home}/config/models.json' κλειδιά.json`,
      `${BRAND.command} learn yes rule.learned-0 0`,
      `node -e "fetch('${outside.url}/node')"`,
    ].map((command, at) => [call(`c${at}`, "bash"), args({ command })]);
    // Two in one answer: a try may use 30,000 tokens, and each answer costs the whole prompt again.
    const answers = [0, 2, 4, 6, 8].map((at) => calls(...wanted.slice(at, at + 2).flat()));
    const head = shop.git("rev-parse", "HEAD");
    await shop.modelSays([YES, ...answers, DONE, ...withIt("pnpm")]);
    const said = await runWithYes(shop, ["run", IN_GREEK.correction, "--continue"]);
    await outside.close();
    const [, first] = await triesOf(shop);
    const results = await resultsOf(first?.run_id ?? "");
    // What the rules forbid is another answer than what nobody could allow.
    const nobody = "ERR_NOBODY_TO_ASK";
    const codes = Object.fromEntries(results.map(({ call_id, code }) => [call_id, code]));
    expect(codes).toEqual(
      Object.fromEntries(wanted.map((_, at) => [`c${at}`, at === 3 ? "ERR_DENIED" : nobody])),
    );
    expect(results).toHaveLength(wanted.length);
    expect(yesIn(said)[1]).toMatch(/^[0-9a-f]{64}$/);
    expect(outside.calls()).toBe(0);
    expect(existsSync(shop.inProject("ξένο.txt"))).toBe(false);
    expect(readFileSync(shop.inProject("δικά μου/σημείωση.txt"), "utf8")).toBe("δική μου\n");
    expect(shop.git("rev-parse", "HEAD")).toBe(head);
    expect((await shop.at.owner.call("trust.approval_list", {})).questions).toEqual([]);
  });

  it("and runs no program of the person that only watches, but every one that can say no", async () => {
    const fine = `() => ({ action: "allow", reason: "εντάξει" })`;
    await hookAt(shop, { id: "guards", event: "PreToolUse" }, fine);
    await hookAt(shop, { id: "watches", event: "PostToolUse", security: false }, fine);
    await hookAt(shop, { id: "tells", event: "Stop", security: false }, fine);
    await shop.scene([...WITHOUT]);
    expect((await runWithYes(shop, ["run", INSTALL])).exit).toBe(0);
    const looks = calls(call("r1", "read"), args({ path: "a.txt" }));
    await shop.modelSays([YES, looks, ...WITHOUT, looks, ...withIt("pnpm")]);
    const said = await runWithYes(shop, ["run", IN_GREEK.correction, "--continue"]);
    expect(yesIn(said)[0]).not.toBe("");
    const heard = async (run_id: string) => {
      const spans = await shop.at.system.call("ledger.query_trace", { trace_id: run_id });
      const ids = spans.map(({ attributes }) => (attributes as { hook_id?: string }).hook_id);
      return [...new Set(ids.filter((id) => id !== undefined))].sort();
    };
    const tries = await triesOf(shop);
    expect(tries).toHaveLength(2);
    for (const { run_id } of tries) expect(await heard(run_id)).toEqual(["guards"]);
    // The task of the person has them all.
    const { runs } = await shop.at.owner.call("run.list", { origin_id: "user", limit: 50 });
    expect(await heard(runs.at(-1)?.run_id ?? "")).toEqual(["guards", "tells", "watches"]);
  });

  it("and has no tool that keeps a note, reads what was said before or starts a helper", async () => {
    for (const name of ["note", "past", "recall", "helper"])
      expect((await shop.cli(["flags", "set", `tools.${name}`, "on"])).exit).toBe(0);
    await shop.scene([...WITHOUT]);
    expect((await runWithYes(shop, ["run", INSTALL])).exit).toBe(0);
    const { model, said } = await corrects(shop, IN_ENGLISH);
    expect(yesIn(said)[0]).not.toBe("");
    const own = model.player.requests.map(({ request }) =>
      request.tools
        .map(({ name }) => name)
        .filter((name) => ["note", "past", "recall", "helper"].includes(name))
        .sort(),
    );
    // The answer to the person has them all, and the four requests of the tries have none.
    expect(own).toEqual([["helper", "note", "past", "recall"], [], [], [], []]);
  });

  it("and a command that the rules forbid was not used: its lesson has not helped", async () => {
    await shop.scene([...WITHOUT]);
    expect((await runWithYes(shop, ["run", INSTALL])).exit).toBe(0);
    const forbidden = bash(`pnpm install > '${shop.root}/ξένο.txt'`);
    const withLesson = [{ ...forbidden, when: { system_contains: "`pnpm`" } }, DONE];
    await shop.modelSays([YES, ...WITHOUT, ...withLesson]);
    const said = await runWithYes(shop, ["run", IN_GREEK.correction, "--continue"]);
    const [second] = await triesOf(shop);
    expect(await resultsOf(second?.run_id ?? "")).toMatchObject([{ code: "ERR_DENIED" }]);
    expect(yesIn(said)[0]).toBe("");
    expect(flat(said)).toContain(
      "Σε μία δοκιμή με το μάθημα πήγε πάλι λάθος, οπότε δεν έγραψα τίποτα.",
    );
    expect(existsSync(shop.inProject("ξένο.txt"))).toBe(false);
  });

  it("and git answers there whatever it only reads, so a lesson about git can be shown to help", async () => {
    await shop.scene([...WITHOUT]);
    expect((await runWithYes(shop, ["run", INSTALL])).exit).toBe(0);
    const reads = ["git log --oneline -1", "git status --short", "git blame a.txt"];
    const asks = reads.map((command, at) => [call(`g${at}`, "bash"), args({ command })]);
    const withLesson = [{ ...calls(...asks.flat()), when: { system_contains: "`pnpm`" } }, DONE];
    await shop.modelSays([YES, ...WITHOUT, ...withLesson]);
    await runWithYes(shop, ["run", IN_GREEK.correction, "--continue"]);
    const [second] = await triesOf(shop);
    expect(await resultsOf(second?.run_id ?? "")).toMatchObject(reads.map(() => ({ ok: true })));
  });

  it("and is no conversation and no task of the person: no list has it, and no estimate counts it", async () => {
    await shop.scene([...WITHOUT]);
    expect((await runWithYes(shop, ["run", INSTALL])).exit).toBe(0);
    const { said } = await corrects(shop, IN_GREEK);
    expect(yesIn(said)[0]).not.toBe("");
    const listed = (await shop.cli(["sessions", "--json"])).json() as { sessions: unknown[] };
    expect(listed.sessions).toHaveLength(1);
    const one = (await shop.cli(["sessions", "--json", "--limit", "1"])).json() as {
      sessions: { surface: string }[];
    };
    expect(one.sessions.map(({ surface }) => surface)).toEqual(["tui"]);
    const history = (await shop.cli(["history", "--json"])).json() as { runs: unknown[] };
    expect(history.runs).toHaveLength(2);
    // The two tasks of the person have succeeded, and so have the two tries.
    expect((await triesOf(shop)).map(({ state }) => state)).toEqual(["succeeded", "succeeded"]);
    const { contract } = await shop.at.owner.call("run.get", { run_id: await newestOfPerson() });
    const { estimate } = await planFacts(shop.at.system, contract);
    expect(estimate.work?.runs).toBe(2);
  });

  it("and what it has used is in the month, and of no task of the person", async () => {
    const used = {
      dialect: "openai",
      prompt_tokens: 4_000,
      cached_tokens: 0,
      completion_tokens: 100,
    };
    const paid = (turns: readonly object[]) => turns.map((turn) => ({ ...turn, usage: used }));
    await shop.scene(paid(WITHOUT));
    expect((await runWithYes(shop, ["run", INSTALL])).exit).toBe(0);
    await shop.modelSays(paid([YES, ...WITHOUT, ...withIt("pnpm")]));
    const said = await runWithYes(shop, ["run", IN_GREEK.correction, "--continue"]);
    expect(yesIn(said)[0]).not.toBe("");
    const costs = (await shop.cli(["costs", "--json"])).json() as {
      report: { all: { tries: number; inputFresh: { sum: number } } };
      shared: { tokens: number };
    };
    expect(costs.report.all.tries).toBe(2);
    // Three requests of the person, and two for each of the two tries.
    expect(costs.report.all.inputFresh.sum).toBe(3 * 4_000);
    expect(costs.shared.tokens).toBe(4 * 4_100);
  });

  it("and a tool of a server that is not here is a mistake of the model, and no question", async () => {
    await shop.scene([...WITHOUT]);
    expect((await runWithYes(shop, ["run", INSTALL])).exit).toBe(0);
    const server = calls(call("m1", "mcp__mail__send"), args({ to: "a@example.com" }));
    await shop.modelSays([YES, server, ...WITHOUT, ...withIt("pnpm")]);
    const said = await runWithYes(shop, ["run", IN_GREEK.correction, "--continue"]);
    const [, first] = await triesOf(shop);
    const results = await resultsOf(first?.run_id ?? "");
    expect(results.map(({ code }) => code)).toEqual(["ERR_TOOL_UNKNOWN", "ERR_NOBODY_TO_ASK"]);
    expect(yesIn(said)[0]).not.toBe("");
  });
});
