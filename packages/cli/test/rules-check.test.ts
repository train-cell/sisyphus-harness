/** `rules` and `rules check` (plan §6.2, H12): a draft of permission rules, judged by the kernel itself before it counts. The kernel is the real one. */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { rulesIn } from "../src/work/always.ts";
import { Workshop } from "./support/workshop.ts";
import { Opened } from "./tui/support/desk.ts";

const RIGHT = `version = 1
policy_version = "1.0.0"

[[command]]
id = "our-build"
decision = "allow"
prefix = ["make", "docs"]
reason = "Η τεκμηρίωση χτίζεται εδώ."
match = ["make docs"]
not_match = ["make install"]

[[command]]
id = "no-curl"
decision = "deny"
prefix = ["curl"]
reason = "Nothing is fetched here."
match = ["curl x"]
not_match = ["wget x"]
`;
let shop: Workshop;
const open: Opened[] = [];
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Ναι."))]);
});
afterEach(async () => {
  for (const { desk, kernel } of open.splice(0)) {
    await desk.close(5_000);
    await kernel.close();
  }
  await closeReplays();
});
afterAll(() => shop.close());

const draft = (content: string, name = "draft.toml"): string => {
  writeFileSync(shop.inProject(name), content, { mode: 0o644 });
  return name;
};
const own = () => join(shop.at.home, "config", "rules.toml");
const inOne = (all: string) => all.replace(/\s+/g, " ");
interface Rule {
  readonly verdict: string;
  readonly rule_id: string;
  readonly ring: string | null;
}
interface Said {
  readonly is_right: boolean;
  readonly problem: string | null;
  readonly commands: (Rule & { command: string; accept_edits?: Rule })[];
}
const check = async (...words: string[]) => {
  const said = await shop.cli(["rules", "check", ...words, "--json"]);
  return { exit: said.exit, ...(said.json() as Said) };
};

describe("rules check", () => {
  it("says of a draft which rule a command would meet, and what it says, without running it", async () => {
    const commands = [
      "make docs",
      "curl https://example.com",
      "rm -rf target",
      "sudo ls",
      "touch made.txt",
    ];
    const words = commands.flatMap((one) => ["--command", one]);
    const said = await check(draft(RIGHT), ...words);
    expect(said).toMatchObject({ exit: 0, is_right: true, problem: null });
    // In the mode `ask` everything that changes something is asked about, and beside it stands what the rules say.
    expect(
      said.commands.map(({ command, verdict, accept_edits: other }) => [
        ...[command, verdict, other?.verdict],
      ]),
    ).toEqual([
      ["make docs", "ask", "allow"],
      ["curl https://example.com", "deny", undefined],
      ["rm -rf target", "ask", undefined],
      ["sudo ls", "ask", undefined],
      ["touch made.txt", "ask", undefined],
    ]);
    expect(said.commands[0]?.accept_edits?.rule_id).toContain("our-build");
    expect(said.commands[1]?.rule_id).toContain("no-curl");
    expect(said.commands[3]?.ring).toBe("ring_3");
    expect(existsSync(shop.inProject("made.txt"))).toBe(false);
    // Without the draft the same command is asked about: the rules of the program have none for it.
    const before = await check("--command", "make docs", "--mode", "accept-edits");
    expect(before.commands[0]?.verdict).toBe("ask");
    const now = await check("draft.toml", "--command", "make docs", "--mode", "accept-edits");
    expect(now.commands[0]).toMatchObject({ verdict: "allow" });
    // A plan may not build.
    const plan = await check("draft.toml", "--command", "make docs", "--mode", "plan");
    expect(plan.commands[0]?.verdict).toBe("deny");
  });

  it("says in the words of the kernel why a draft is wrong, with the exit code 1, and nothing of it counts", async () => {
    const example = await check(
      draft(RIGHT.replace('match = ["make docs"]', 'match = ["make all"]')),
    );
    expect([example.exit, example.is_right]).toEqual([1, false]);
    expect(example.problem).toContain("our-build");
    const said = await shop.cli([
      "rules",
      "check",
      draft("version = 1\n[[command]\n", "broken.toml"),
    ]);
    expect(said.exit).toBe(1);
    expect(inOne(said.out)).toContain("is refused: the rule file cannot be read");
    const mine = shop.inProject(draft(RIGHT, "open.toml"));
    chmodSync(mine, 0o666);
    expect((await check("open.toml")).problem).toContain("others can change");
    expect((await shop.cli(["rules", "check", "no-such.toml"])).exit).toBe(2);
  });

  it("leaves nothing behind: no run in the record and no folder among the temporary files", async () => {
    const runs = async () => (await shop.at.system.call("run.list", { limit: 500 })).runs.length;
    // A folder of its own: other tests have rules judged at the same time, and theirs come and go in the common one.
    const own = mkdtempSync(join(tmpdir(), "own-"));
    vi.stubEnv("TMPDIR", own);
    try {
      const before = await runs();
      await check(draft(RIGHT), "--command", "ls");
      expect([await runs(), readdirSync(own)]).toEqual([before, []]);
    } finally {
      vi.unstubAllEnvs();
      rmSync(own, { recursive: true });
    }
  });
});

describe("rules", () => {
  it("shows the own rules with their names, or says that there are none", async () => {
    const none = await shop.cli(["rules"]);
    expect([none.exit, inOne(none.out).includes("no rules of your own")]).toEqual([0, true]);
    mkdirSync(join(shop.at.home, "config"), { recursive: true });
    writeFileSync(own(), RIGHT, { mode: 0o600 });
    try {
      const said = await shop.cli(["rules"]);
      expect(said.exit, said.err).toBe(0);
      expect(said.out).toMatch(/allow +command +our-build/);
      expect(said.out).toMatch(/deny +command +no-curl/);
      const at = new Opened(shop);
      open.push(at);
      await at.desk.open();
      await at.desk.submit("/rules check --command 'make docs'");
      expect(at.of("page").at(-1)?.text).toContain("our-build");
      writeFileSync(own(), "version = 2\n", { mode: 0o600 });
      const wrong = await shop.cli(["rules", "--json"]);
      expect([wrong.exit, (wrong.json() as Said).is_right]).toEqual([1, false]);
    } finally {
      rmSync(own());
    }
  });

  it("lists a rule in another form without a name rather than leaving it out", () => {
    expect(rulesIn('[[path]]\nid = \'x\'\ndecision = "deny"\n[[command]]\nid="y"')).toEqual([
      { id: "?", decision: "deny", reason: "?", about: "path" },
      { id: "y", decision: "?", reason: "?", about: "command" },
    ]);
  });
});
