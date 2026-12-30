/** `flags`: everything has an off switch, and all of them are off at the beginning (plan §4 rule 6). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterAll(() => shop.close());

interface Listed {
  readonly flag_id: string;
  readonly value: unknown;
  readonly models: Record<string, unknown>;
}
const flags = async () =>
  ((await shop.cli(["flags", "--json"])).json() as { flags: Listed[] }).flags;
const flag = async (id: string) => (await flags()).find(({ flag_id }) => flag_id === id);

it("lists every flag of the program, all off", async () => {
  const listed = await flags();
  expect(listed.map(({ flag_id }) => flag_id)).toEqual([
    "acp.enabled",
    "backend.docker",
    "backend.ssh",
    "browser.enabled",
    "context.background_compaction",
    "context.compaction",
    "context.evidence_lines",
    "context.follow_up_rules",
    "context.kept_summary",
    "context.model_summary",
    "context.output_filters",
    "context.read_cache",
    "context.triggered_rules",
    "daemon.night_hour",
    "daemon.night_minutes",
    "evolve.homeostasis",
    "evolve.observe",
    "evolve.propose",
    "evolve.radar",
    "gateway.api",
    "gateway.webhooks",
    "gateway.whatsapp",
    "hooks.enabled",
    "learning.corrections",
    "learning.experience",
    "mcp.serve",
    "orchestration.critic",
    "orchestration.external",
    "orchestration.parallel",
    "orchestration.planned",
    "orchestration.scripted",
    "record.screen",
    "router.recipes",
    "run.refused_calls",
    "runtime.check_repair",
    "runtime.input_check",
    "runtime.prompt_cache",
    "skills.fitting",
    "tokenizer.calibrated",
    "tools.ask",
    "tools.code_mode",
    "tools.deferral",
    "tools.grown",
    "tools.helper",
    "tools.long_commands",
    "tools.note",
    "tools.past",
    "tools.recall",
    "tools.schedule",
    "tools.shortlist",
    "tools.steps",
    "tools.web",
    "trust.auto_review",
    "trust.night_dollars",
    "voice.hear",
    "voice.speak",
  ]);
  // Every switch is off and every number is 0, except the hour and the time of the nightly work and the refusals after which a run ends.
  const others = listed.filter(({ value }) => value !== false && value !== 0);
  expect(others.map(({ flag_id, value }) => [flag_id, value])).toEqual([
    ["daemon.night_hour", 3],
    ["daemon.night_minutes", 240],
    ["run.refused_calls", 10],
  ]);
});

it("switches one for every model, and for one model alone", async () => {
  expect((await shop.cli(["flags", "set", "context.compaction", "on"])).exit).toBe(0);
  const own = ["flags", "set", "context.compaction", "off", "--model", "μοντέλο:7b"];
  expect((await shop.cli(own)).exit).toBe(0);
  expect(await flag("context.compaction")).toMatchObject({
    value: true,
    models: { "μοντέλο:7b": false },
  });
  expect((await shop.cli(["flags", "set", "context.compaction", "off"])).exit).toBe(0);
  expect((await flag("context.compaction"))?.value).toBe(false);
  expect((await shop.cli(["flags", "set", "runtime.check_repair", "2"])).out).toContain("is 2 for");
  expect((await flag("runtime.check_repair"))?.value).toBe(2);
});

it.each([
  [["nothing.here", "on"], "there is no flag"],
  [["context.compaction", "2"], "must be on or off"],
  [["context.compaction", "ναι"], "must be on, off or a number"],
  [["runtime.check_repair", "on"], "must be a whole number from 0 to 10"],
  [["runtime.check_repair", "1.5"], "must be a whole number from 0 to 10"],
])("refuses %j", async (words, why) => {
  const done = await shop.cli(["flags", "set", ...words]);
  expect([done.exit, done.err]).toEqual([2, expect.stringContaining(why)]);
});

describe("flags WORDS", () => {
  const found = async (...words: string[]) =>
    (
      (await shop.cli(["flags", ...words, "--json"])).json() as {
        flags: { flag_id: string; value: unknown; where: string }[];
      }
    ).flags;

  it("shows the switches that have the words, and says where each stands", async () => {
    const listed = await found("acp");
    expect(listed.map(({ flag_id }) => flag_id)).toEqual(["acp.enabled"]);
    expect(listed[0]).toMatchObject({ value: false, where: "default" });
  });

  it("does not care about capitals and accents, as the other searches do not", async () => {
    expect((await found("ÁCP")).map(({ flag_id }) => flag_id)).toEqual(["acp.enabled"]);
  });

  it("keeps a switch only when it has every word", async () => {
    expect(await found("acp", "tools")).toEqual([]);
  });

  it("says that a switch is stored once somebody has set it", async () => {
    expect((await shop.cli(["flags", "set", "acp.enabled", "on"])).exit).toBe(0);
    expect((await found("acp"))[0]).toMatchObject({ value: true, where: "stored" });
    expect((await shop.cli(["flags", "set", "acp.enabled", "off"])).exit).toBe(0);
  });

  it("says in words when no switch has the words, and exits well", async () => {
    const none = await shop.cli(["flags", "zzzqq"]);
    expect(none.exit).toBe(0);
    expect(none.out).toContain("no switch has the words zzzqq");
  });
});
