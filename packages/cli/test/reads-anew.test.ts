/**
 * A conversation that goes on is cheap, because the provider has read it before. With another model, or with other rules in front of it, all of it
 * is read anew (plan §7.3), and the person hears that before the first request.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ReplayServer } from "@harness/testkit";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { personCommand } from "../src/work/person-command.ts";
import { cutOff } from "./support/cut-off.ts";
import { plainLook } from "./support/terminal.ts";
import { bash, Workshop } from "./support/workshop.ts";

const GREEK = { LANG: "el_GR.UTF-8" };
const USUAL = "replay/replay-model";
const LARGER = "replay/larger";
const ANEW = "reads the whole conversation anew";

let shop: Workshop;
let server: ReplayServer;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

const used = (said: string) => ({
  ...says(text(said)),
  usage: { dialect: "openai", prompt_tokens: 1_200, completion_tokens: 34, cached_tokens: 0 },
});

/** A project with two models at one provider. */
async function scene(...turns: unknown[]): Promise<void> {
  server = await shop.scene(turns);
  const models = ["replay-model", "larger"].map((id) => ({ id, context_window: 128_000 }));
  const provider = { id: "replay", dialect: "openai", base_url: `${server.url}/v1`, models };
  shop.models({ default: USUAL, providers: [provider] });
}

async function said(...words: string[]): Promise<string> {
  const done = await shop.cli(["run", ...words], { env: { ...shop.env, ...env } });
  expect(done.exit, done.err).toBe(0);
  return done.err.replace(/\s+/g, " ");
}
let env: Record<string, string> = {};
afterEach(() => {
  env = {};
});

const write = (path: string, content: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
};
/** Everything that the newest request began with. */
const front = () =>
  JSON.stringify(server.player.requests.at(-1)?.request.messages.slice(0, 2) ?? []);

describe("another model for a conversation that goes on", () => {
  it("is told with the one before it and what it has to read, and only at the change", async () => {
    await scene(used("Ένα."), used("Δύο."), used("Τρία."), used("Τέσσερα."));
    expect(await said("Πρώτο")).not.toContain(ANEW);
    const other = await said("--continue", "-m", "ask", "--model", LARGER, "Δεύτερο");
    expect(other).toContain(
      `· another model than before (${USUAL}): it ${ANEW}, about 1,234 tokens`,
    );
    expect(other.split(ANEW)).toHaveLength(2);
    expect(await said("--continue", "--model", LARGER, "Τρίτο")).not.toContain(ANEW);
    env = GREEK;
    expect(await said("--continue", "--model", USUAL, "Τέταρτο")).toContain(
      `άλλο μοντέλο από πριν (${LARGER}): διαβάζει ολόκληρη τη συνομιλία από την αρχή, περίπου 1.234 tokens`,
    );
  });

  it("is told before the first request goes out", async () => {
    await scene(used("Ένα."), used("Δύο."));
    await said("Πρώτο");
    const words = ["run", "--continue", "--model", LARGER, "Δεύτερο"];
    const { screen } = await shop.cli(words, { isTerminal: true, replies: [] });
    expect(screen.indexOf(ANEW.slice(0, 9))).toBeGreaterThan(-1);
    expect(screen.indexOf(ANEW.slice(0, 9))).toBeLessThan(screen.indexOf("Δύο."));
  });

  it("is told at this terminal, too, when the run goes to the background", async () => {
    await scene(used("Ένα."), used("Δύο."));
    await said("Πρώτο");
    expect(await said("--continue", "--model", LARGER, "--detach", "Δεύτερο")).toContain(ANEW);
    await expect
      .poll(() => shop.at.system.call("run.list", { open: true, limit: 5 }), { timeout: 60_000 })
      .toMatchObject({ runs: [] });
  });

  it.each([
    ["at this terminal", []],
    ["in the background", ["--detach"]],
  ])(
    "is not told when the person's own file of rules is wrong and the run cannot begin %s",
    async (_, more) => {
      await scene(used("Ένα."), used("Δύο."));
      await said("Πρώτο");
      const own = join(shop.at.home, "config", "rules.toml");
      writeFileSync(own, "version = 1\n[[command]\n", { mode: 0o600 });
      try {
        const words = ["run", "--continue", "--model", LARGER, ...more, "Δεύτερο"];
        const refused = await shop.cli(words);
        const all = `${refused.out} ${refused.err}`.replace(/\s+/g, " ");
        expect(refused.exit, all).not.toBe(0);
        expect(all).toContain("your own file of rules is wrong");
        expect(all).toContain("no model was asked");
        expect(all).not.toContain(ANEW);
        expect(server.player.requests).toHaveLength(1);
        // The run at this terminal waits for its person.
        const id = /cancel (\S+)/u.exec(all)?.[1];
        if (id !== undefined) expect((await shop.cli(["cancel", id])).exit).toBe(0);
        const { runs } = await shop.at.system.call("run.list", { open: true, limit: 5 });
        expect(runs).toEqual([]);
      } finally {
        rmSync(own);
      }
    },
  );

  it("is told by resume, for the run that it goes on with", async () => {
    await scene(bash("touch x"), used("Συνέχισα."));
    const run_id = await cutOff(shop, "Φτιάξε το x");
    const done = await shop.cli(["resume", run_id, "--model", LARGER]);
    expect(done.exit, done.err).toBe(0);
    expect(done.err.replace(/\s+/g, " ")).toContain(`another model than before (${USUAL}): it`);
  });
});

describe("rules that have changed since the last task of a conversation", () => {
  it("count from now on, and the person hears which file it was", async () => {
    await scene(used("Ένα."), used("Δύο."), used("Τρία."), used("Τέσσερα."));
    expect(await said("Πρώτο")).not.toContain("have changed");
    expect(await said("--continue", "Δεύτερο")).not.toContain(ANEW);
    write(shop.inProject("AGENTS.md"), "Γράφε μόνο με μικρά γράμματα.\n");
    const changed = await said("--continue", "Τρίτο");
    expect(changed).toContain(
      `· the rules have changed since the last task of this conversation: AGENTS.md. They count as they are now, and the model ${ANEW}, about 1,234 tokens`,
    );
    expect(front()).toContain("Γράφε μόνο με μικρά γράμματα.");
    expect(front()).not.toContain("Γράφε σύντομα.");
    expect(await said("--continue", "Τέταρτο")).not.toContain(ANEW);
  });

  it("are named also when one is new, one is gone, and when they are the person's own", async () => {
    await scene(used("Ένα."), used("Δύο."), used("Τρία."));
    write(shop.inProject("CLAUDE.md"), "Τρέξε πρώτα τα τεστ.\n");
    await said("Πρώτο");
    rmSync(shop.inProject("CLAUDE.md"));
    write(shop.inProject("CLAUDE.local.md"), "Τρέξε τα τεστ στο τέλος.\n");
    const own = join(shop.at.home, "instructions/own.md");
    write(own, "Απάντα στα ελληνικά.\n");
    try {
      expect(await said("--continue", "Δεύτερο")).toContain(
        "of this conversation: CLAUDE.local.md (new), CLAUDE.md (gone), your own for every project. They count",
      );
      env = GREEK;
      write(own, "Απάντα στα αγγλικά.\n");
      expect(await said("--continue", "Τρίτο")).toContain(
        "οι κανόνες άλλαξαν από την προηγούμενη εργασία αυτής της συνομιλίας: οι δικοί σου για κάθε έργο. Ισχύουν όπως είναι τώρα, και το μοντέλο διαβάζει ολόκληρη τη συνομιλία από την αρχή, περίπου 1.234 tokens",
      );
    } finally {
      rmSync(own);
    }
  });

  it("are told also when the person has run a command of their own in between, in which no model was asked", async () => {
    await scene(used("Ένα."), used("Δύο."));
    await said("Πρώτο");
    const { runs } = await shop.at.system.call("run.list", { limit: 1 });
    const { contract } = await shop.at.system.call("run.get", { run_id: runs[0]?.run_id ?? "" });
    const { mode, editable_scope: scope, session_id: sessionId, project, privacy } = contract;
    const done = await personCommand({
      ...{ system: shop.at.system, owner: async () => shop.at.owner, appHome: shop.at.home },
      ...{ mode, scope, sessionId, project, privacy, command: "pwd", tell: true },
      ...{ sitting: null, look: plainLook(), note: () => undefined, patienceMs: 0 },
      signal: new AbortController().signal,
    });
    expect(done).toBeDefined();
    write(shop.inProject("AGENTS.md"), "Γράφε μόνο με μικρά γράμματα.\n");
    const session = ["--session", sessionId];
    expect(await said(...session, "Δεύτερο")).toContain(
      "last task of this conversation: AGENTS.md",
    );
  });

  it("are told without the reading when another model reads everything anyway", async () => {
    await scene(used("Ένα."), used("Δύο."));
    await said("Πρώτο");
    write(shop.inProject("AGENTS.md"), "Γράφε μόνο με μικρά γράμματα.\n");
    const both = await said("--continue", "--model", LARGER, "Δεύτερο");
    expect(both).toContain("AGENTS.md. They count as they are now");
    expect(both.split(ANEW)).toHaveLength(2);
  });
});
