/**
 * A conversation that goes on is cheap, because the provider has read it before. With another model all of it is read anew (plan §7.3), and the
 * person hears that before the first request.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { cutOff } from "./support/cut-off.ts";
import { bash, Workshop } from "./support/workshop.ts";

const GREEK = { LANG: "el_GR.UTF-8" };
const USUAL = "replay/replay-model";
const LARGER = "replay/larger";
const ANEW = "reads the whole conversation anew";

let shop: Workshop;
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
  const server = await shop.scene(turns);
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

  it("is told by resume, for the run that it goes on with", async () => {
    await scene(bash("touch x"), used("Συνέχισα."));
    const run_id = await cutOff(shop, "Φτιάξε το x");
    const done = await shop.cli(["resume", run_id, "--model", LARGER]);
    expect(done.exit, done.err).toBe(0);
    expect(done.err.replace(/\s+/g, " ")).toContain(`another model than before (${USUAL}): it`);
  });
});
