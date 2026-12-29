/**
 * `advice`: a run asks a stronger model one short question while it works (plan §8.3). The command line, the kernel and both agents are the real
 * ones. stands in: the replay servers, for two real models, which would cost money.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ReplayServer } from "@harness/testkit";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { Changes, learnedOf } from "./support/changes.ts";
import { startRun } from "./support/cut-off.ts";
import { flat, runsIn } from "./support/team.ts";
import { down, many, twoModels } from "./support/two-models.ts";
import { Workshop, writes } from "./support/workshop.ts";
import { Opened } from "./tui/support/desk.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

const ADVISOR = { routing: { advisor: "large/replay-model" } };
const STATE = "Δοκίμασα το πρώτο και απέτυχε.";
const asks = (id = "a1", question = "Ποιο από τα δύο;") =>
  calls(call(id, "advice"), args({ question, state: STATE }));
const DONE = says(text("Εντάξει."));
const heard = (server: ReplayServer, at: number): string =>
  (server.player.requests[at]?.request.messages ?? []).map((one) => one.text).join("\n");
const toolsOf = (server: ReplayServer, at: number): string[] =>
  (server.player.requests[at]?.request.tools ?? []).map(({ name }) => name);
const family = async () => {
  const runs = await runsIn(shop);
  const lead = runs.findLast((run) => run.parent_run_id === null);
  if (lead === undefined) throw new Error("no run");
  return { lead, below: runs.filter((run) => run.parent_run_id === lead.run_id) };
};
const contractOf = async (run_id = "") =>
  (await shop.at.system.call("run.get", { run_id })).contract;

describe("advice", () => {
  it("is not there as long as nobody has named who gives it", async () => {
    const { small } = await twoModels(shop, [DONE], []);
    expect((await shop.cli(["run", "Κάτι"])).exit).toBe(0);
    expect(toolsOf(small, 0)).not.toContain("advice");
  });

  it("is one answer of the stronger model, which sees the task, the changed files and the state, and has no tool", async () => {
    const { small, large } = await twoModels(
      shop,
      [writes("νέο.txt", "ένα\n"), asks(), DONE],
      [says(text("Το δεύτερο, γιατί αναιρείται εύκολα."))],
      // No task is given to it, so only the advice brings its provider into what the run may ask.
      { routing: { ...ADVISOR.routing, models: ["small/replay-model"] } },
    );
    const ran = await shop.cli(["run", "Διάλεξε τρόπο", "-m", "accept-edits"]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(large.player.requests).toHaveLength(1);
    expect(toolsOf(large, 0)).toEqual([]);
    for (const words of ["> Διάλεξε τρόπο", `> ${STATE}`, "> Ποιο από τα δύο;"])
      expect(heard(large, 0)).toContain(words);
    expect(heard(large, 0)).toContain("Files that it has changed so far:\n> νέο.txt");
    expect(heard(small, 2)).toContain("Το δεύτερο, γιατί αναιρείται εύκολα.");
    expect(heard(small, 2)).toContain("no order");
    expect(flat(ran)).toContain("asks large/replay-model for advice (1 of at most 3)");

    const { lead, below } = await family();
    expect(below).toMatchObject([{ state: "succeeded" }]);
    const contract = await contractOf(below[0]?.run_id);
    expect(contract).toMatchObject({ mode: "plan", editable_scope: [], tool_classes: [] });
    expect(contract.caps.max_turns).toBeLessThanOrEqual(2);
    expect((await contractOf(lead.run_id)).privacy).toEqual({
      ...{ local_only: true, allowed_providers: ["small", "large"] },
    });
  });

  it("shows the advisor nothing else: no words of the project or of the person, no skill and no state of git", async () => {
    const { small, large } = await twoModels(
      shop,
      [asks(), DONE],
      [says(text("Το πρώτο."))],
      ADVISOR,
    );
    const own = join(shop.at.home, "instructions/mine.md");
    mkdirSync(dirname(own), { recursive: true });
    writeFileSync(own, "ΜΟΝΟ ΓΙΑ ΤΑ ΜΟΝΤΕΛΑ ΜΟΥ\n");
    mkdirSync(shop.inProject(".agents/skills/secret-skill"), { recursive: true });
    writeFileSync(
      shop.inProject(".agents/skills/secret-skill/SKILL.md"),
      "---\nname: secret-skill\ndescription: d\n---\nx\n",
    );
    try {
      const ran = await shop.cli(["run", "Διάλεξε τρόπο", "-m", "accept-edits"]);
      expect(ran.exit, flat(ran)).toBe(0);
    } finally {
      rmSync(own);
    }
    // The model that works has all of it.
    const others = ["ΜΟΝΟ ΓΙΑ ΤΑ ΜΟΝΤΕΛΑ ΜΟΥ", "Γράφε σύντομα.", "secret-skill", "Git: branch"];
    for (const words of others) {
      expect(heard(small, 0)).toContain(words);
      expect(heard(large, 0)).not.toContain(words);
    }
    expect(heard(large, 0)).toContain("> Διάλεξε τρόπο");
  });

  it("is given at most three times, also when somebody else goes on with the run", async () => {
    const { small, large } = await twoModels(
      shop,
      [
        asks("a1"),
        asks("a2"),
        says(text("Ποτέ.", 60_000)),
        calls(
          call("a3", "advice"),
          args({ question: "Τρίτη;" }),
          call("a4", "advice"),
          args({ question: "Τέταρτη;" }),
        ),
        DONE,
      ],
      many(says(text("Ναι.")), 4),
      { ...ADVISOR, takesTime: true },
    );
    const { child, gone } = startRun(shop, "Ρώτα πολλές φορές", ["-m", "accept-edits"]);
    const thinks = () => expect(small.player.requests).toHaveLength(3);
    await vi.waitFor(thinks, { timeout: 30_000, interval: 20 });
    child.kill("SIGKILL");
    await gone;
    const goesOn = async () => {
      const again = await shop.cli(["resume", "last"]);
      expect(again.exit, flat(again)).toBe(0);
    };
    await vi.waitFor(goesOn, { timeout: 30_000, interval: 500 });
    const last = heard(small, small.player.requests.length - 1);
    expect(large.player.requests, last).toHaveLength(3);
    expect(last).toContain("asked for advice 3 times in this run, and that is the most");
  });

  it("is something more: whoever gives none stops no task, and the run hears why", async () => {
    const { small, large } = await twoModels(shop, [asks(), DONE], many(down(400), 4), ADVISOR);
    const ran = await shop.cli(["run", "Ρώτα τον", "-m", "accept-edits"]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(large.player.requests.length).toBeGreaterThan(0);
    expect(heard(small, 1)).toContain("no answer");

    const later = await twoModels(shop, [asks(), DONE], [], ADVISOR);
    await later.large.close();
    const off = await shop.cli(["run", "Ρώτα τον", "-m", "accept-edits"]);
    expect(off.exit, flat(off)).toBe(0);
    expect(heard(later.small, 1)).toContain("no answer");
  });

  it("asks nobody on another computer while the work stays here, and is not for a run that may ask no agent", async () => {
    const { small } = await twoModels(shop, many(DONE, 5), []);
    const path = join(shop.at.home, "config/models.json");
    const file = JSON.parse(readFileSync(path, "utf8"));
    const price = { input_per_mtok: 1, cached_input_per_mtok: 0.1, output_per_mtok: 5 };
    file.providers.push({
      ...{ id: "far", dialect: "openai", base_url: "https://models.example/v1", secret: "far.key" },
      models: [{ id: "big", price: { ...price, as_of: "2026-12-01" } }],
    });
    const { routing } = file;
    file.routing = { ...routing, advisor: "far/big", local_only: true };
    shop.models(file);
    const ran = await shop.cli(["run", "Κάτι"]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(flat(ran)).toContain("the work stays on this computer");
    expect(toolsOf(small, 0)).not.toContain("advice");
    const privacy = async () => (await contractOf((await family()).lead.run_id)).privacy;
    expect(await privacy()).toEqual({ local_only: true, allowed_providers: ["small", "large"] });

    // Where the person lets work leave, they hear that it does.
    file.routing = { ...routing, advisor: "far/big", local_only: false };
    shop.models(file);
    const away = await shop.cli(["run", "Κάτι"]);
    expect(away.exit, flat(away)).toBe(0);
    expect(flat(away)).toContain("the model may ask far/big for advice. It gets the task");
    expect(flat(away)).toContain("far/big is not on this computer");
    expect(toolsOf(small, 1)).toContain("advice");
    expect(await privacy()).toMatchObject({ local_only: false });

    const models = ["small/replay-model"];
    file.routing = { ...routing, models, advisor: "large/replay-model" };
    shop.models(file);
    for (const more of [["--tools", "read"], ["--all-off"]]) {
      const plain = await shop.cli(["run", "Κάτι", ...more]);
      expect(plain.exit, flat(plain)).toBe(0);
      expect(toolsOf(small, small.player.requests.length - 1)).not.toContain("advice");
      expect((await privacy()).allowed_providers).toEqual(["small"]);
    }
  });

  it("has a price, so the person hears the limit of the whole task before it begins", async () => {
    const { small } = await twoModels(shop, [DONE], [], ADVISOR);
    const path = join(shop.at.home, "config/models.json");
    const file = JSON.parse(readFileSync(path, "utf8"));
    const big = file.providers.find(({ id }: { id: string }) => id === "large").models[0];
    big.price = {
      ...{ input_per_mtok: 1, cached_input_per_mtok: 0.1, output_per_mtok: 5 },
      as_of: "2026-12-01",
    };
    shop.models(file);
    const ran = await shop.cli(["run", "Κάτι", "--max-cost", "0.5"]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(flat(ran)).toContain("the whole task takes at most $0.50");
    expect(toolsOf(small, 0)).toContain("advice");
  });

  it("is there in the interface too, and stands in the settings", async () => {
    const { small } = await twoModels(shop, [DONE], [], ADVISOR);
    const at = new Opened(shop);
    try {
      await at.desk.open(undefined);
      await at.desk.submit("Κάτι");
      expect(toolsOf(small, 0)).toContain("advice");
    } finally {
      await at.desk.close(5_000);
      await at.kernel.close();
    }
    const all = await shop.cli(["config", "--json"]);
    expect(JSON.stringify(all.json())).toContain("models.routing.advisor");
    const wrong = JSON.parse(readFileSync(join(shop.at.home, "config/models.json"), "utf8"));
    shop.models({ ...wrong, routing: { ...wrong.routing, advisor: 3 } });
    const said = await shop.cli(["run", "Κάτι"]);
    expect([said.exit, flat(said)]).toEqual([2, expect.stringContaining("advisor")]);
  });
});

describe("what the harness has learned", () => {
  it("goes to the model that works, and to no advisor", async () => {
    const other = await Workshop.open({ keepsSecrets: true });
    try {
      const LESSON = "Τρέξε τα τεστ με pnpm και όχι με npm";
      const { small, large } = await twoModels(
        other,
        [DONE, asks(), DONE],
        [says(text("Το πρώτο."))],
        ADVISOR,
      );
      expect((await other.cli(["run", "Κάτι"])).exit).toBe(0);
      const [first] = await runsIn(other);
      const { contract } = await other.at.system.call("run.get", { run_id: first?.run_id ?? "" });
      const changes = await Changes.in(other);
      const lines = learnedOf(contract.project.project_id, LESSON);
      await changes.taught("lesson-pnpm", "rule.learned-pnpm", lines);
      const ran = await other.cli(["run", "Διάλεξε τρόπο", "-m", "accept-edits"]);
      expect(ran.exit, flat(ran)).toBe(0);
      expect(heard(small, 1)).toContain(LESSON);
      expect(large.player.requests).toHaveLength(1);
      expect(heard(large, 0)).not.toContain(LESSON);
    } finally {
      await other.close();
    }
  });
});
