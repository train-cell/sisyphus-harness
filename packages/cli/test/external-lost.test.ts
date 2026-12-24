/**
 * What is left when something is lost around a program of somebody else (plan §8.6, H4): the kernel, or the program that leads the task. Each
 * kill is a real SIGKILL of a real process, and whoever goes on finds only what is in the record and on the disk.
 */
import { existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BRAND, KernelClient } from "@harness/protocol";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  killKernel,
  removeHomeWithThisProgram,
} from "../../protocol/test/client/support/real-kernel.ts";
import { closeReplays } from "../../runtime/test/support/replay.ts";
import { cutOff, startRun } from "./support/cut-off.ts";
import { boardLine, eventsOf, outsideSince } from "./support/record.ts";
import { sleepers } from "./support/sleepers.ts";
import {
  allow,
  atTerminal,
  bothOn,
  CHECK,
  GIVEN,
  OURS,
  onBranch,
  REST,
  verdict,
  willDo,
  withOutsiders,
} from "./support/stand-ins.ts";
import { flat, runsIn } from "./support/team.ts";
import type { Workshop } from "./support/workshop.ts";

/** The kernel gives a run away five seconds after its worker is gone. */
const LOST_MS = 5_500;
const WORDS = [...GIVEN, ...CHECK];
const DOES = "mkdir -p one; echo καλό > one/x.txt";

/** Each test has a kernel of its own, because some of them kill it. */
let shop: Workshop;
let programs: string;
beforeEach(async () => {
  ({ shop, programs } = await withOutsiders());
});
afterEach(() => shop.close());
afterAll(closeReplays);

const isMade = (name: string): boolean => {
  const all = `${shop.root}-${BRAND.command}`;
  return (
    existsSync(all) &&
    readdirSync(all).some((copy) => copy.endsWith("-part-1-1") && existsSync(join(all, copy, name)))
  );
};

describe("a kernel that is killed while the program works", () => {
  it("takes the program with it, and whoever goes on starts nothing twice in one run", async () => {
    await shop.scene([...OURS]);
    willDo(
      shop,
      `mkdir -p one; echo καλό > one/x.txt
if [ -f one/half.txt ]; then rm one/half.txt; else echo half > one/half.txt; sleep 84.26; fi`,
    );
    const before = (await runsIn(shop)).length;
    const running = startRun(shop, "Δύο φάκελοι", WORDS);
    expect((await allow(shop, await shop.questionCode())).exit).toBe(0);
    await expect.poll(() => isMade("one/half.txt"), { timeout: 30_000 }).toBe(true);
    const [task] = (await runsIn(shop)).slice(before);
    // The kernel that the next command starts would go on without this test. With this it ends with it.
    const guard = removeHomeWithThisProgram(shop.at.home);
    await killKernel(shop.at.kernel);
    // It does not wait out the 20 minutes that the program had.
    const late = new Promise((done) => setTimeout(() => done("it is still there"), 40_000));
    const exit = await Promise.race([running.gone, late]);
    running.child.kill("SIGKILL");
    expect(exit).toBe(6);
    expect(sleepers("84.26")).toEqual([]);
    // The next command starts another kernel.
    await shop.modelSays([...OURS, verdict()]);
    await new Promise((done) => setTimeout(done, LOST_MS));
    const ran = await shop.cli(["resume", task?.run_id ?? ""], atTerminal());
    expect(ran.exit, ran.screen).toBe(0);
    expect(onBranch(shop, "one/x.txt")).toBe("καλό\n");
    const system = await KernelClient.connect({ appHome: shop.at.home, as: "system" });
    try {
      const [first, second, ...others] = await outsideSince({ at: { system } }, before);
      expect(others).toEqual([]);
      expect(first?.run.receipt?.state_reason).toBe("external_cut");
      expect(first?.effects.map(({ state }) => state)).toEqual(["reconciled"]);
      expect(first?.refused?.why).toContain("nobody knows whether it had finished");
      expect(first?.run.receipt?.usage.cost_usd).toBeNull();
      expect(second?.run.state).toBe("succeeded");
    } finally {
      system.close();
      guard.stdin?.end();
    }
  });
});

describe("a kernel that does not answer for longer than the program may work", () => {
  it("leaves an end that nobody knows, and the task says so", { timeout: 200_000 }, async () => {
    await shop.scene([...OURS, ...REST]);
    bothOn(shop, programs, 0.2);
    willDo(shop, `${DOES}; sleep 85.26`);
    const before = (await runsIn(shop)).length;
    const running = shop.cli(["run", "Δύο φάκελοι", ...WORDS], atTerminal());
    const isDone = async () => (await boardLine(shop, before, "accept", "part-2")) !== undefined;
    await expect.poll(isDone, { timeout: 30_000 }).toBe(true);
    await expect.poll(() => sleepers("85.26").length, { timeout: 30_000 }).toBe(1);
    shop.at.kernel.child.kill("SIGSTOP");
    // Its client waits for the 12 seconds of the program, and one minute more.
    await new Promise((next) => setTimeout(next, 74_000));
    shop.at.kernel.child.kill("SIGCONT");
    const ran = await running;
    expect(ran.exit, ran.screen).toBe(7);
    expect(flat(ran)).toContain("nobody knows how part-1 has ended: effect_unknown");
    const [first, ...others] = await outsideSince(shop, before);
    expect(others).toEqual([]);
    expect(sleepers("85.26")).toEqual([]);
    expect(first?.run.receipt?.state_reason).toBe("effect_unknown");
    expect(first?.run.receipt?.outstanding_effects).toHaveLength(1);
    expect(first?.run.receipt?.usage.cost_usd).toBeNull();
    expect(await boardLine(shop, before, "accept", "part-1")).toBeUndefined();
  });
});

describe("a rule that changes while the question waits", () => {
  it("counts: the kernel refuses the start, and the person reads its words", async () => {
    await shop.scene([...OURS, ...REST]);
    willDo(shop, DOES);
    const before = (await runsIn(shop)).length;
    const running = shop.cli(["run", "Δύο φάκελοι", ...WORDS, "--wait-minutes", "2"]);
    const code = await shop.questionCode();
    const program = join(programs, "claude");
    const rule = {
      ...{ id: "never", decision: "deny", prefix: [program], reason: "Ποτέ εδώ." },
      ...{ match: [`'${program}' -p x`], not_match: ["ls"] },
    };
    const lines = Object.entries(rule).map(([name, value]) => `${name} = ${JSON.stringify(value)}`);
    const rules = `version = 1\npolicy_version = "1.0.0"\n\n[[command]]\n${lines.join("\n")}\n`;
    const place = join(shop.at.home, "config", "rules.toml");
    writeFileSync(place, rules, { mode: 0o600 });
    expect((await allow(shop, code)).exit).toBe(0);
    const ran = await running;
    rmSync(place);
    expect(ran.exit, ran.screen).toBe(0);
    const [first, ...others] = await outsideSince(shop, before);
    expect(others).toEqual([]);
    expect(first?.run.receipt?.state_reason).toBe("external_refused");
    expect(first?.effects).toEqual([]);
    expect(first?.refused?.why).toBe("the kernel did not start it: Ποτέ εδώ.");
    expect(flat(ran)).toContain("the kernel did not start it: Ποτέ εδώ.");
    expect(onBranch(shop, "one/x.txt")).toBe("καλό από εμάς\n");
  });
});

describe("a task whose program is killed right after our review has said yes", () => {
  /** Killed between the end of the review and the line that takes the work. */
  const cutThere = async (): Promise<string | null> => {
    await shop.scene([...OURS, verdict()]);
    willDo(shop, DOES);
    const before = (await runsIn(shop)).length;
    const lead = await cutOff(
      shop,
      "Δύο φάκελοι",
      async () => {
        expect((await allow(shop, await shop.questionCode())).exit).toBe(0);
        const task = (await runsIn(shop))[before]?.run_id ?? "";
        const isRead = async () =>
          (await eventsOf(shop, task)).some(({ change }) => change === "step_end");
        while (!(await isRead())); // empty: every moment counts, so it looks again at once
      },
      WORDS,
    );
    const isTaken = (await boardLine(shop, before, "accept", "part-1")) !== undefined;
    return isTaken ? null : lead;
  };

  it("goes on without a second review", async () => {
    // It is a moment of a few hundred milliseconds. When it was missed, the next task has one too.
    let lead: string | null = null;
    for (let tries = 0; lead === null && tries < 6; tries += 1) lead = await cutThere();
    expect(lead).not.toBeNull();
    const second = await shop.modelSays([...OURS]);
    const ran = await shop.cli(["resume", lead ?? ""], atTerminal());
    expect(ran.exit, ran.screen).toBe(0);
    const looks = second.player.requests.filter(({ request }) =>
      request.messages.some((message) => message.text.includes("Git: no branch, at")),
    );
    expect(looks).toEqual([]);
    expect(ran.screen).not.toContain("Allow this once?");
    expect(onBranch(shop, "one/x.txt")).toBe("καλό\n");
  });
});
