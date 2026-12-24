/**
 * Whose yes starts a program of somebody else (plan §8.6, §6.2): that of a person at a terminal, for this one start and for the program that lay
 * there when they were asked. No rule, no script and no answer that came too late stands in for it.
 */
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { TERMS_READ } from "@harness/orchestrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import {
  agreeTo,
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

let shop: Workshop;
let programs: string;
beforeAll(async () => {
  ({ shop, programs } = await withOutsiders());
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

const WORDS = ["run", "Δύο φάκελοι", ...GIVEN, ...CHECK];
const DOES = "mkdir -p one; echo καλό > one/x.txt";

describe("a start of a program of somebody else", () => {
  const rules = () => join(shop.at.home, "config", "rules.toml");
  /** The owner has allowed the program for commands of our own agents. */
  const allowed = () => {
    const program = join(programs, "claude");
    writeFileSync(
      rules(),
      `version = 1
policy_version = "1.0.0"

[[command]]
id = "mine"
decision = "allow"
prefix = [${JSON.stringify(program)}]
reason = "I use it."
match = [${JSON.stringify(`'${program}' -p x`)}]
not_match = ["claude"]
`,
      { mode: 0o600 },
    );
  };

  it("is asked about also when a rule of the owner allows the command", async () => {
    allowed();
    try {
      await shop.scene([...OURS, ...REST]);
      willDo(shop, DOES);
      const alone = await shop.cli(WORDS);
      expect(flat(alone)).toContain("nobody is here who could allow it");
      expect(flat(alone)).not.toContain("claude has ended");
      await shop.scene([...OURS, verdict()]);
      willDo(shop, DOES);
      const ran = await shop.cli(WORDS, atTerminal());
      expect(ran.exit, ran.screen).toBe(0);
      expect(ran.screen.split("Allow this once?").length - 1).toBe(1);
      expect(flat(ran)).toContain("--permission-mode acceptEdits --allowedTools Bash");
      expect(onBranch(shop, "one/x.txt")).toBe("καλό\n");
    } finally {
      rmSync(rules());
    }
  });

  it("has no yes of a script: approve asks the person, whatever its options say", async () => {
    await shop.scene([...OURS, verdict()]);
    willDo(shop, DOES);
    const running = shop.cli([...WORDS, "--wait-minutes", "2"]);
    const code = await shop.questionCode();
    for (const words of [["--yes"], ["--yes", "--json"], []]) {
      const said = await shop.cli(["approve", code, ...words]);
      expect(said.exit, said.screen).toBe(3);
      expect(flat(said)).toContain("at a terminal");
    }
    const said = await allow(shop, code, ["--yes"]);
    expect(said.exit, said.screen).toBe(0);
    const ran = await running;
    expect(ran.exit, ran.screen).toBe(0);
    expect(onBranch(shop, "one/x.txt")).toBe("καλό\n");
  });

  it("does not happen when its owner has switched it off while the question waited", async () => {
    await shop.scene([...OURS, ...REST]);
    willDo(shop, DOES);
    const running = shop.cli([...WORDS, "--wait-minutes", "2"]);
    const code = await shop.questionCode();
    expect((await shop.cli(["external", "off", "claude"])).exit).toBe(0);
    expect((await allow(shop, code)).exit).toBe(0);
    const ran = await running;
    bothOn(shop, programs);
    expect(ran.exit, ran.screen).toBe(0);
    expect(flat(ran)).toContain("it is not switched on here");
    expect(flat(ran)).not.toContain("claude has ended");
    expect(onBranch(shop, "one/x.txt")).toBe("καλό από εμάς\n");
  });

  it("does not happen when another program lies there since the person was asked", async () => {
    // A name of its own, as the installer of a real one makes it: a link to the version of today.
    const folder = join(dirname(programs), "σύνδεσμοι");
    mkdirSync(folder);
    const link = join(folder, "claude");
    symlinkSync(join(programs, "claude"), link);
    expect((await shop.cli(["sandbox", "open", folder, "--yes"])).exit).toBe(0);
    const place = join(shop.at.home, "config", "external.json");
    const on = { program: link, minutes: 20, agreed: TERMS_READ };
    writeFileSync(place, JSON.stringify({ workers: { claude: on } }), { mode: 0o600 });
    await shop.scene([...OURS, ...REST]);
    willDo(shop, DOES);
    const running = shop.cli([...WORDS, "--wait-minutes", "2"]);
    const code = await shop.questionCode();
    rmSync(link);
    symlinkSync(join(programs, "codex"), link);
    expect((await allow(shop, code)).exit).toBe(0);
    const ran = await running;
    bothOn(shop, programs);
    expect(ran.exit, ran.screen).toBe(0);
    expect(flat(ran)).toContain("another program lies there since you were asked");
    expect(flat(ran)).not.toContain("claude has ended");
    expect(onBranch(shop, "one/x.txt")).toBe("καλό από εμάς\n");
  });
});

describe("a program that a project brings", () => {
  const inside = () => join(shop.root, "tools");

  it("is not taken, also when its folder comes first in the search path", async () => {
    await shop.scene([says(text("Ναι."))]);
    mkdirSync(inside());
    symlinkSync(join(programs, "claude"), join(inside(), "claude"));
    const before = { ...shop.env, PATH: `${inside()}:${programs}` };
    const said = await shop.cli(["external", "on", "claude"], {
      env: before,
      isTerminal: true,
      replies: [["the parts that you give it?", "y"]],
    });
    expect([said.exit, flat(said)]).toEqual([2, expect.stringContaining("lies in a project")]);
  });

  it("is not taken either when it is only a step on the way from one link to the next", async () => {
    await shop.scene([says(text("Ναι."))]);
    mkdirSync(inside());
    symlinkSync(join(programs, "codex"), join(inside(), "codex"));
    const folder = join(dirname(programs), "δρόμος");
    mkdirSync(folder);
    symlinkSync(join(inside(), "codex"), join(folder, "codex"));
    const said = await agreeTo(shop, folder, "codex");
    expect([said.exit, flat(said)]).toEqual([2, expect.stringContaining("lies in a project")]);
  });
});

describe("the way that the yes opens", () => {
  it("is for this program only: a model far away in the list of the owner stays closed", async () => {
    const { url } = await shop.scene([...OURS, verdict()]);
    willDo(shop, DOES);
    const size = { context_window: 128_000, max_output_tokens: 4_096 };
    const price = {
      ...{ input_per_mtok: 1, cached_input_per_mtok: 0.1, output_per_mtok: 5 },
      as_of: "2026-12-01",
    };
    const far = { id: "far", dialect: "openai", base_url: "https://models.example/v1" };
    const here = { id: "replay", dialect: "openai", base_url: `${url}/v1` };
    // Without `local_only: false` nothing leaves this computer (D31).
    shop.models({
      default: "replay/replay-model",
      providers: [
        { ...here, models: [{ id: "replay-model", ...size }] },
        { ...far, secret: "far", models: [{ id: "big", ...size, price }] },
      ],
      routing: { models: ["replay/replay-model", "far/big"] },
    });
    const ran = await shop.cli(WORDS, atTerminal());
    expect(ran.exit, ran.screen).toBe(0);
    const [task] = (await runsIn(shop))
      .filter(({ parent_run_id }) => parent_run_id === null)
      .slice(-1);
    const { contract } = await shop.at.system.call("run.get", { run_id: task?.run_id ?? "" });
    expect(contract.privacy).toEqual({
      local_only: false,
      allowed_providers: ["replay", "external-claude"],
    });
  });
});
