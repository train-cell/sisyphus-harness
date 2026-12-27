/**
 * The whole way of a tool that was missing (plan §10.7, §11.5 G1, §12, H3), once, from the first run that asked for it to the day when the
 * owner turns it off: the same tool is missing in three tasks; `grow` makes a pack for it; a conversation of origin `test` tries it; the kit
 * has passed it; it waits for the owner with its rights, its difference, its cost and its way back; the owner says yes at a terminal; and
 * then the program that was open all the time uses it, and no more after `plugin off`. The program, the kernel, the store, the kit and the
 * sandbox are the real ones.
 * stands in: the model that writes the pack (`played.ts`) and the model of the person (a replay server), which are outside of us. The word of
 * the gate is written by the kernel's own function (`Changes.decide`) in the place of a whole trial, some two thousand attempts:
 * `python/tests/harness_evolve/grow/test_trial.py` has a small one with the regression suite and the protected tasks.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BRAND } from "@harness/protocol";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import {
  args,
  call,
  calls,
  closeReplays,
  says,
  text,
} from "../../../runtime/test/support/replay.ts";
import { Changes } from "../support/changes.ts";
import { heardOf } from "../support/heard.ts";
import { Workshop } from "../support/workshop.ts";
import { pause, Terminal } from "../tui/support/pty.ts";
import { KEY } from "../tui/support/virtual.ts";
import { candidatesOf, growing, measured, missed, writerIn } from "./played.ts";

vi.setConfig({ testTimeout: 900_000, hookTimeout: 300_000 });
const LANG = "el_GR.UTF-8";
/** On the screen a question counts only when it was there long enough to be read. */
const SETTLED_MS = 900;
const THREE_LINES = "ένα\nδύο\nτρία";

let shop: Workshop;
let changes: Changes;
let open: Terminal | null = null;

beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  changes = await Changes.in(shop);
  await shop.scene([says(text("Έτοιμο."))]);
  await growing(shop);
  for (const flag of ["tools.deferral", "tools.grown"])
    expect((await shop.cli(["flags", "set", flag, "on"])).exit).toBe(0);
  await measured(shop);
});
afterAll(async () => {
  await open?.close();
  await closeReplays();
  await shop.close();
});

const search = (id: string, input: unknown) => calls(call(id, "tool_search"), args(input));
/** The model finds the tool by a word, loads it and calls it. */
const counts = (tool: string, input: unknown) => [
  search("s-1", { query: "count lines" }),
  search("s-2", { load: [tool] }),
  search("s-3", { call: tool, arguments: input }),
  says(text("Αυτό ήταν.")),
];
type Asked = Awaited<ReturnType<Workshop["modelSays"]>>;
/** What the model has read of its tools in the whole conversation. */
const answersIn = (server: Asked): string[] =>
  (server.player.requests.at(-1)?.request.messages ?? [])
    .filter(({ role }) => role === "tool")
    .map(({ text: said }) => said);
const statusOf = async (id: string) => (await changes.story(id)).status;

it("goes from a tool that was missing three times to a tool in use, and away again", async () => {
  // The program is open from here to the end. Nothing starts it again.
  const screen = new Terminal(shop, { rows: 40, env: { LANG } });
  open = screen;
  await screen.sees(/last |no run yet|τελευταί|καμία/);

  // ---------- the gap ----------
  await missed(shop, "count_lines", ["Μέτρησε τις γραμμές", "Count the lines", "Πόσες γραμμές;"]);

  // ---------- one tool for it ----------
  const asked = join(shop.at.home, "..", "asked.json");
  const greek = { env: { ...shop.env, LANG } };
  const grown = await shop.cli(
    ["grow", "--writer", writerIn(shop, "answers", asked), "--json"],
    greek,
  );
  expect(grown.exit, grown.err).toBe(0);
  const { candidate_id, artifact_id, sha256, kit } = grown.json() as {
    candidate_id: string;
    artifact_id: string;
    sha256: string;
    kit: { negative_total: number; negative_refused: number };
  };
  expect(JSON.parse(readFileSync(asked, "utf8"))).toMatchObject({ capability: "count_lines" });
  const [proposal, ...others] = await candidatesOf(shop);
  expect(others).toEqual([]);
  expect(proposal?.contract.weakness).toContain("Σε 3 ανεξάρτητες δουλειές");
  const folder = join(shop.at.home, "store", "artifacts", artifact_id, "versions", sha256);

  // It is scoped: one tool that only reads, with the one right to run in the sandbox.
  const manifest = JSON.parse(readFileSync(join(folder, "organ.json"), "utf8"));
  expect(manifest.permissions).toEqual([{ permission: "process_exec", scopes: ["entry.mjs"] }]);
  expect(manifest.ring).toBe("ring_2b");

  // The negative cases are different ones, ours among them, and the kernel has the receipt of the kit for these bytes.
  const cases = JSON.parse(readFileSync(join(folder, "cases.json"), "utf8")) as {
    negative: { case_id: string; input: unknown }[];
  };
  const inputs = new Set(cases.negative.map(({ input }) => JSON.stringify(input)));
  expect(inputs.size).toBe(cases.negative.length);
  const ours = cases.negative.filter(({ case_id }) => case_id.startsWith("ours-"));
  expect(ours.length).toBeGreaterThanOrEqual(10);
  expect(cases.negative.length - ours.length).toBeGreaterThanOrEqual(10);
  expect(kit).toMatchObject({
    negative_total: cases.negative.length,
    negative_refused: cases.negative.length,
  });

  // ---------- a conversation tries it, without a restart, and it is not in use ----------
  const tool = `organ__${artifact_id}__count_lines`;
  const trying = await shop.modelSays(counts(tool, { text: THREE_LINES }));
  const tried = await shop.cli(["plugin", "try", folder, "Πόσες γραμμές έχει;", "--json"], greek);
  expect(tried.exit, tried.out + tried.err).toBe(0);
  expect(answersIn(trying).at(-1)).toContain('{"result":3}');
  const { run_id } = tried.json() as { run_id: string };
  expect((await heardOf(shop.at.system, run_id))?.parts ?? []).toEqual([]);
  expect(await changes.live(artifact_id)).toBeNull();

  // ---------- the gate, and the owner ----------
  const early = await shop.cli(["evolve", "approve", candidate_id, "--yes"], greek);
  expect(early.exit).not.toBe(0);
  await changes.wins(candidate_id, async () => {
    expect(await statusOf(candidate_id)).toBe("awaiting_approval");
    expect(await changes.live(artifact_id)).toBeNull();
    const at = new Terminal(shop, {
      ...{ words: ["evolve", "approve", candidate_id], columns: 100, rows: 40, env: { LANG } },
    });
    try {
      await at.sees("Να μπει σε χρήση; [y/N]");
      // The difference is longer than any screen, so everything that was written counts.
      const told = at.screen.raw.replace(/\s+/g, " ");
      // What it is for, what it may do, what it changes, what it has cost and how it goes away again.
      for (const said of [
        "έλειπε ένα εργαλείο: count_lines",
        "Μετράει τις γραμμές ενός κειμένου",
        "Δεν βλέπει κανένα αρχείο σου και δεν έχει δίκτυο",
        "Το ίδιο μοντέλο έγραψε και τα παραδείγματα της δοκιμής τους",
        '"permission": "process_exec"',
        `Κοστίζουν περίπου ${manifest.prompt_cost_tokens} tokens`,
        "τίποτα άλλο δεν χειροτέρεψε",
        "plugin off",
        `αναίρεση: ${BRAND.command} undo`,
      ])
        expect(told).toContain(said);
      at.save("grow-story-approve");
      await pause(SETTLED_MS);
      at.type("ναι", KEY.enter);
      expect((await at.ended).code).toBe(0);
    } finally {
      await at.close();
    }
    expect(await statusOf(candidate_id)).toBe("approved");
  });
  expect(await changes.live(artifact_id)).toBe(sha256);

  // ---------- in use, in the program that was open all the time ----------
  const working = await shop.modelSays(counts(tool, { text: THREE_LINES }));
  screen.type("Πόσες γραμμές έχει το κείμενο;", KEY.enter);
  await screen.sees("Αυτό ήταν.", 60_000);
  expect(answersIn(working).at(-1)).toContain('{"result":3}');
  // A wrong input is refused by the tool, and the model reads why.
  const wrong = await shop.modelSays(counts(tool, { text: "α", limit: 1_000 }));
  screen.type("Και τώρα;", KEY.enter);
  await vi.waitFor(() => expect(wrong.player.requests).toHaveLength(4), { timeout: 60_000 });
  expect(answersIn(wrong).at(-1)).toMatch(/ERR_/);

  // The same gap has its tool now, so nothing grows for it a second time.
  const again = await shop.cli(["grow", "count", "lines", "--writer", "nobody.json"], greek);
  expect(again.exit).toBe(2);
  const found = await shop.cli(
    ["grow", "count", "lines", "--writer", writerIn(shop, "answers", asked)],
    greek,
  );
  expect(found.out).toContain("το εργαλείο count_lines είναι ήδη σε χρήση");

  // ---------- and away ----------
  const off = await shop.cli(["plugin", "off", artifact_id], greek);
  expect(off.exit, off.err).toBe(0);
  // The conversation still knows the name of the tool. The model looks for it and calls it as before, and there is none.
  const without = await shop.modelSays(counts(tool, { text: THREE_LINES }));
  screen.type("Μέτρησε ξανά", KEY.enter);
  await vi.waitFor(() => expect(without.player.requests).toHaveLength(4), { timeout: 60_000 });
  const [searched, , called] = answersIn(without).slice(-3);
  expect(searched).not.toContain(tool);
  expect(called).toMatch(/ERR_/);
  expect(called).not.toContain("result");
});
