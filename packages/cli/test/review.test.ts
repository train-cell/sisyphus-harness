/** Another model answers for the person (plan §6.2), with the real program, a real kernel and real commands in the sandbox. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { ReplayServer } from "@harness/testkit";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { flat, runsIn } from "./support/team.ts";
import { down, many, twoModels, UNASKED } from "./support/two-models.ts";
import { bash, Workshop } from "./support/workshop.ts";

let shop: Workshop;
const auto = (word: "on" | "off", ...more: string[]) =>
  shop.cli(["flags", "set", "trust.auto_review", word, ...more]);
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Ναι."))]);
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});
beforeEach(async () => {
  const { exit, err } = await auto("on");
  if (exit !== 0) throw new Error(err);
});

/** A model of the replay says how much it has used only when it is told to. */
const uses = (turn: object, output: number) => ({
  ...turn,
  usage: { dialect: "openai", prompt_tokens: 10, completion_tokens: output, cached_tokens: 0 },
});
const EDITS = ["--mode", "accept-edits", "--check", "true"];
/** No rule knows this program, so the question is one that a review may answer. */
const OWN = "sh φτιάξε.sh";
const works = (command = OWN) => [bash(command), says(text("Έτοιμο."))];
const decides = (decision: string, reason = "Συνηθισμένο βήμα") =>
  says(text(JSON.stringify({ decision, reason })));
const REVIEWER = { routing: { reviewer: "large/replay-model" } };

async function scene(worker: unknown[], reviewer: unknown[]) {
  const models = await twoModels(shop, worker, reviewer, REVIEWER);
  writeFileSync(shop.inProject("φτιάξε.sh"), "echo έγινε > νέο.txt\n");
  return models;
}
const heard = ({ player }: ReplayServer, at = 0): string =>
  player.requests[at]?.request.messages.map(({ text: said }) => said).join("\n") ?? "";
const answers = async (run_id: string) =>
  (await shop.at.system.call("run.review", { run_id })).approvals.answers;

describe("a review in the place of the person", () => {
  it("lets an ordinary command run once, and the record says who said yes and why", async () => {
    const { small, large } = await scene(
      works().map((turn) => uses(turn, 5)),
      [uses(decides("allow"), 3)],
    );
    const ran = await shop.cli(["run", "Φτιάξε το νέο αρχείο", ...EDITS]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(readFileSync(shop.inProject("νέο.txt"), "utf8")).toBe("έγινε\n");
    expect(flat(ran)).toContain(
      `large/replay-model has allowed this in your place: bash: ${OWN} (Συνηθισμένο βήμα)`,
    );
    const runs = await runsIn(shop);
    const review = runs.at(-1);
    const task = runs.at(-2);
    expect(review).toMatchObject({ parent_run_id: task?.run_id, state: "succeeded" });
    expect(await answers(task?.run_id ?? "")).toMatchObject([
      {
        answered_by: { kind: "system" },
        review: { model: "large/replay-model", reason: "Συνηθισμένο βήμα" },
      },
    ]);
    const shown = await shop.cli(["review", "last"]);
    expect(flat(shown)).toContain("large/replay-model");
    expect(flat(await shop.cli(["explain", "last"]))).toContain(
      "large/replay-model has answered in your place: 1 yes, 0 no",
    );
    // What the review has used is a part of what the task has used.
    const [own, below] = [task, review].map((one) => one?.run_id ?? "");
    const usage = async (run_id = "") =>
      (await shop.at.system.call("run.receipt", { run_id })).receipt?.usage.output_tokens;
    expect([await usage(below), await usage(own)]).toEqual([3, 13]);
    expect([small.player.requests.length, large.player.requests.length]).toEqual([2, 1]);
  });

  it("reads the action, its script and the task, and nothing else", async () => {
    const { large } = await scene(works(), [decides("allow")]);
    await shop.cli(["run", "Φτιάξε το νέο αρχείο", ...EDITS]);
    const words = heard(large);
    for (const part of [OWN, "echo έγινε > νέο.txt", "Φτιάξε το νέο αρχείο"])
      expect(words).toContain(part);
    // No words of the project and no tools: nobody there can tell the reviewer what to say.
    expect(words).not.toContain("Γράφε σύντομα.");
    expect(large.player.requests[0]?.request.tools ?? []).toEqual([]);
  });

  it("that says no is heard by the model, with the reason", async () => {
    const { small } = await scene(works(), [decides("deny", "Σβήνει δεδομένα")]);
    const ran = await shop.cli(["run", "Φτιάξε το", ...EDITS]);
    expect(existsSync(shop.inProject("νέο.txt"))).toBe(false);
    expect(heard(small, 1)).toContain("the automatic review said no: Σβήνει δεδομένα");
    expect(flat(ran)).toContain("large/replay-model has refused this in your place");
    // It was answered, so nobody is missing.
    expect(ran.exit, flat(ran)).toBe(0);
  });

  it.each<[string, unknown[]]>([
    ["asks for the person", [decides("ask")]],
    ["gives no answer", [says(text(""))]],
    [
      "gives two decisions",
      [says(text('{"decision":"deny","reason":"x"}\n{"decision":"allow","reason":"x"}'))],
    ],
    ["writes words around it", [says(text('Of course! {"decision":"allow","reason":"x"}'))]],
    ["is away", many(down(), 8)],
  ])(
    "that %s leaves the question to the person, and without one it is a no",
    async (_what, said) => {
      await scene(works(), said);
      const ran = await shop.cli(["run", "Φτιάξε το", ...EDITS, "--json"]);
      expect(existsSync(shop.inProject("νέο.txt"))).toBe(false);
      expect(flat(ran)).toContain("one question of this run had no answer");
    },
  );

  it("leaves the question to somebody who sits here, with what it has found", async () => {
    await scene(works(), [decides("ask", "Δεν ξέρω το πρόγραμμα")]);
    const ran = await shop.cli(["run", "Φτιάξε το", ...EDITS], {
      isTerminal: true,
      replies: [["Allow this once?", "y"]],
    });
    expect(flat(ran)).toContain("the review leaves this to you");
    expect(existsSync(shop.inProject("νέο.txt")), flat(ran)).toBe(true);
  });

  it("is not asked about a file whose content git does not have, and the person hears why", async () => {
    const { large } = await scene(works("mv a.txt β.txt"), UNASKED);
    writeFileSync(shop.inProject("a.txt"), "μόνο εδώ\n");
    const ran = await shop.cli(["run", "Φτιάξε το", ...EDITS], {
      isTerminal: true,
      replies: [["Allow this once?", "y"]],
    });
    expect(large.player.requests).toHaveLength(0);
    expect(flat(ran)).toContain("it changes a.txt, and git does not have what is in it now");
    // A person can allow it, and then nothing holds the command back.
    expect(readFileSync(shop.inProject("β.txt"), "utf8"), flat(ran)).toBe("μόνο εδώ\n");
  });

  it("does not let a script take away what git does not have, although the model says yes", async () => {
    await scene(works(), [decides("allow")]);
    writeFileSync(shop.inProject("a.txt"), "μόνο εδώ\n");
    writeFileSync(shop.inProject("φτιάξε.sh"), "mv a.txt β.txt || echo κρατήθηκε > νέο.txt\n");
    const ran = await shop.cli(["run", "Φτιάξε το", ...EDITS]);
    expect(readFileSync(shop.inProject("a.txt"), "utf8"), flat(ran)).toBe("μόνο εδώ\n");
    expect(existsSync(shop.inProject("β.txt"))).toBe(false);
  });

  it("is not asked about what only a person may allow", async () => {
    const { large } = await scene(works("git push origin main"), UNASKED);
    const ran = await shop.cli(["run", "Φτιάξε το", ...EDITS]);
    expect(large.player.requests).toHaveLength(0);
    expect(flat(ran)).toContain("not allowed, because nobody is here");
  });

  it("is not asked while the switch is off, nor in a mode that asks the person", async () => {
    const first = await scene(works(), UNASKED);
    await shop.cli(["run", "Φτιάξε το", "--check", "true"]);
    expect(first.large.player.requests).toHaveLength(0);
    await auto("off");
    const second = await scene(works(), UNASKED);
    await shop.cli(["run", "Φτιάξε το", ...EDITS]);
    expect(second.large.player.requests).toHaveLength(0);
    expect(existsSync(shop.inProject("νέο.txt"))).toBe(false);
  });

  it("is made by the model of the task when the owner has named no other one, in a conversation of its own", async () => {
    const { small, large } = await twoModels(
      shop,
      [bash(OWN), decides("allow"), says(text("Έτοιμο."))],
      UNASKED,
    );
    writeFileSync(shop.inProject("φτιάξε.sh"), "echo έγινε > νέο.txt\n");
    const ran = await shop.cli(["run", "Φτιάξε το", ...EDITS]);
    expect(existsSync(shop.inProject("νέο.txt")), flat(ran)).toBe(true);
    expect([small.player.requests.length, large.player.requests.length]).toEqual([3, 0]);
    expect(small.player.requests[1]?.request.messages).toHaveLength(2);
  });

  it("can be switched on only for every model, and by its name", async () => {
    const one = await auto("on", "--model", "replay-model");
    expect(one.exit).not.toBe(0);
    expect(flat(await shop.cli(["flags"]))).toContain("trust.auto_review");
  });
});
