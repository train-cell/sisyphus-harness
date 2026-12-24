/** The end of a task while a program of somebody else works for it (plan §8.6, H4): Ctrl-C, a killed program, and a person at another terminal. */
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { BRAND } from "@harness/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { cutOff } from "./support/cut-off.ts";
import { outsideSince } from "./support/record.ts";
import { groupsOf, ownGroup, sleepers } from "./support/sleepers.ts";
import {
  allow,
  atTerminal,
  CHECK,
  GIVEN,
  OURS,
  onBranch,
  verdict,
  willDo,
  withOutsiders,
} from "./support/stand-ins.ts";
import { flat, runsIn } from "./support/team.ts";
import type { Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  ({ shop } = await withOutsiders());
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

const until = async (isSo: () => boolean): Promise<void> => {
  while (!isSo()) await new Promise((next) => setTimeout(next, 50));
};
/** True as soon as the first worker of the first part has made this file in its copy. */
const isMade = (name: string) => () => {
  const all = `${shop.root}-${BRAND.command}`;
  return (
    existsSync(all) &&
    readdirSync(all).some((copy) => copy.endsWith("-part-1-1") && existsSync(join(all, copy, name)))
  );
};
const newRuns = async (before: number) => (await runsIn(shop)).slice(before);

describe("a task that ends while the program works", () => {
  it("by Ctrl-C takes the program and its children with it", async () => {
    await shop.scene([...OURS, says(text("Nobody should have asked me."))]);
    willDo(shop, "mkdir -p one; echo καλό > one/x.txt; sleep 81.26 & sleep 82.26");
    const before = (await runsIn(shop)).length;
    const stop = new AbortController();
    const running = shop.cli(
      ["run", "Δύο φάκελοι", ...GIVEN, ...CHECK],
      atTerminal({ interrupted: stop.signal }),
    );
    // The file is there a moment before the last one of them begins to sleep.
    await until(() => sleepers("81.26", "82.26").length === 2);
    // All of it is one group of its own, so nothing of ours can be hit when it is ended.
    const groups = new Set(groupsOf("81.26", "82.26"));
    expect(groups.size).toBe(1);
    expect(groups).not.toContain(ownGroup());
    stop.abort();
    const ran = await running;
    expect(ran.exit, ran.screen).toBe(130);
    expect(sleepers("81.26", "82.26")).toEqual([]);
    const all = await newRuns(before);
    expect(all.length).toBeGreaterThan(1);
    expect(all.filter(({ state }) => state === "running")).toEqual([]);
    expect(all[0]).toMatchObject({ state: "cancelled" });
    // A cancel of the task is no failure of the part.
    const outside = await outsideSince(shop, before);
    expect(outside.map(({ run }) => run.receipt?.terminal_state)).toEqual(["cancelled"]);
  });

  it("because the program around it was killed: nothing is started twice in one run, and the next worker finds the work", async () => {
    await shop.scene([...OURS]);
    willDo(
      shop,
      "mkdir -p one; if [ -f one/half.txt ]; then rm one/half.txt; echo καλό > one/x.txt; else echo half > one/half.txt; sleep 83.26; fi",
    );
    const before = (await runsIn(shop)).length;
    const lead = await cutOff(
      shop,
      "Δύο φάκελοι",
      async () => {
        const said = await allow(shop, await shop.questionCode());
        expect(said.exit, said.screen).toBe(0);
        await until(isMade("one/half.txt"));
      },
      [...GIVEN, ...CHECK],
    );
    await shop.modelSays([...OURS, verdict()]);
    const ran = await shop.cli(["resume", lead], atTerminal());
    expect(ran.exit, ran.screen).toBe(0);
    expect(sleepers("83.26")).toEqual([]);
    expect(flat(ran)).toContain("the program around it was gone while it worked");
    expect(onBranch(shop, "one/x.txt")).toBe("καλό\n");
    const [task, ...below] = await newRuns(before);
    expect(task?.run_id).toBe(lead);
    // The first start is in the record as what it was. The second one was a new run, and a person has allowed that too.
    expect(below.filter(({ state_reason }) => state_reason === "external_cut")).toHaveLength(1);
    expect(ran.screen.split("Allow this once?").length - 1).toBe(1);
    const [first, second, ...others] = await outsideSince(shop, before);
    expect(others).toEqual([]);
    expect(first?.run.receipt).toMatchObject({
      ...{ terminal_state: "failed", state_reason: "external_cut" },
      usage: { cost_usd: null },
    });
    for (const one of [first, second])
      expect(one?.effects.map(({ kind }) => kind)).toEqual(["process_exec"]);
  });

  it("before it began: the old question is closed, and the person is asked once more", async () => {
    await shop.scene([...OURS]);
    willDo(shop, "mkdir -p one; echo καλό > one/x.txt");
    const lead = await cutOff(shop, "Δύο φάκελοι", undefined, [...GIVEN, ...CHECK]);
    await shop.modelSays([...OURS, verdict()]);
    const ran = await shop.cli(["resume", lead], atTerminal());
    expect(ran.exit, ran.screen).toBe(0);
    expect(flat(ran)).toContain("an old question is closed with a no");
    expect(ran.screen.split("Allow this once?").length - 1).toBe(1);
    expect(onBranch(shop, "one/x.txt")).toBe("καλό\n");
  });
});

describe("a person who is somewhere else", () => {
  it("answers with approve, and sees the whole command there", async () => {
    await shop.scene([...OURS, verdict()]);
    willDo(shop, "mkdir -p one; echo καλό > one/x.txt");
    const running = shop.cli([
      ...["run", "Δύο φάκελοι", ...GIVEN, ...CHECK, "--wait-minutes", "2"],
    ]);
    const code = await shop.questionCode();
    const said = await allow(shop, code);
    expect(said.exit, said.screen).toBe(0);
    expect(flat(said)).toContain("--permission-mode acceptEdits --allowedTools Bash");
    const ran = await running;
    expect(ran.exit, ran.screen).toBe(0);
    expect(onBranch(shop, "one/x.txt")).toBe("καλό\n");
  });
});
