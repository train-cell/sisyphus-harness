/**
 * `grow` as a person types it, in Greek and in English (plan §10.7): the real command, a real kernel with its kit and its sandbox, and a
 * played model that writes the tool (`played.ts` says what stands in). The stop is a real SIGINT to a real process.
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { BRAND } from "@harness/protocol";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { COMMANDS_EL, FLAGS_EL, TOOLS_EL } from "../../src/grow/greek.ts";
import { inventoryOf } from "../../src/grow/inventory.ts";
import { KNOWN_FLAGS } from "../../src/work/flags.ts";
import { Workshop } from "../support/workshop.ts";
import { Terminal } from "../tui/support/pty.ts";
import { KEY } from "../tui/support/virtual.ts";
import { candidatesOf, growing, measured, missed, writerIn } from "./played.ts";

// Whole programs start here, and the kit starts a sandbox for each wrong input.
vi.setConfig({ testTimeout: 300_000, hookTimeout: 300_000 });
const PROGRAM = resolve(import.meta.dirname, "../../src/bin.ts");
const GREEK = { LANG: "el_GR.UTF-8" };

/** They tune how the program works inside. Nobody wishes for one of them in words of their own. */
const INSIDE = new Set([
  "context.background_compaction",
  "context.compaction",
  "context.evidence_lines",
  "context.follow_up_rules",
  "context.kept_summary",
  "context.model_summary",
  "context.read_cache",
  "context.triggered_rules",
  "daemon.night_hour",
  "daemon.night_minutes",
  // What a person asks for here is the command `evolve on`, which opens both.
  "evolve.observe",
  "evolve.propose",
  "run.refused_calls",
  "runtime.check_repair",
  "runtime.input_check",
  "runtime.prompt_cache",
  "tokenizer.calibrated",
  "tools.deferral",
  "tools.shortlist",
  "trust.night_dollars",
]);

let shop: Workshop;
let writer: string;
let asked: string;

beforeAll(async () => {
  shop = await Workshop.open();
  // Each wish is a part of its own, and the day has room for all of them.
  shop.limits({ trials: { max_per_cluster: 20, cooldown_hours: 24, max_per_day: 20 } });
  await shop.scene([says(text("Έτοιμο."))]);
  await growing(shop);
  asked = join(shop.at.home, "..", "asked.json");
  writer = writerIn(shop, "answers", asked);
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

const greek = () => ({ env: { ...shop.env, ...GREEK } });
const lines = (said: string) => said.split("\n").filter((line) => line !== "");

describe("grow", () => {
  it("takes one writer and not two, and says so in the language of the person", async () => {
    const two = ["--writer", writer, "--model", "replay/replay-model"];
    const english = await shop.cli(["grow", "count", "the", "rows", ...two]);
    expect([english.exit, english.err]).toEqual([
      2,
      expect.stringContaining("a program of its own"),
    ]);
    const said = await shop.cli(["grow", "μέτρησε", "τις", "γραμμές", ...two], greek());
    expect([said.exit, said.err]).toEqual([2, expect.stringContaining("δικό του πρόγραμμα")]);
    expect(await candidatesOf(shop)).toEqual([]);
  });

  it("asks no model that has not shown what it can", async () => {
    const said = await shop.cli(["grow", "sum", "my", "receipts", "--writer", writer]);
    expect(said.exit, said.err).toBe(0);
    expect(said.out).toContain("Nothing was made: small may not write a tool yet");
    expect(existsSync(asked)).toBe(false);
  });

  it.each([
    [["undo"], "command undo", "undo --help"],
    [["keep", "my", "notes"], "tools.note", "flags set tools.note on"],
    [["a", "tool", "that", "reads", "files"], "read", null],
  ])("shows first what is there already: %j", async (words, name, command) => {
    const said = await shop.cli(["grow", ...words, "--writer", writer]);
    expect(said.exit, said.err).toBe(0);
    expect(said.out).toContain(name.replace("command ", ""));
    if (command !== null) expect(lines(said.out)).toContain(`  ${BRAND.command} ${command}`);
    // The owner has the last word about what was found.
    expect(said.out).toContain(`${BRAND.command} grow --new ${words.join(" ")}`);
    expect(await candidatesOf(shop)).toEqual([]);
  });

  it.each([
    [["αναίρεση"], "undo --help"],
    [["κράτα", "τις", "σημειώσεις", "του", "έργου"], "flags set tools.note on"],
    [["σταμάτα", "μια", "εργασία"], "cancel --help"],
  ])("finds it for a Greek person too, in Greek: %j", async (words, command) => {
    const said = await shop.cli(["grow", ...words, "--writer", writer], greek());
    expect(said.exit, said.err).toBe(0);
    expect(lines(said.out)).toContain(`  ${BRAND.command} ${command}`);
    expect(said.out).toMatch(/Λέει: [α-ωάέήίόύώ]/);
    expect(said.out).toContain(`${BRAND.command} grow --new ${words.join(" ")}`);
  });

  it("has Greek words only for what is there", async () => {
    const { COMMANDS } = await import("../../src/commands.ts");
    const { commands, flags, tools } = inventoryOf(COMMANDS, KNOWN_FLAGS);
    for (const [things, table] of [
      [commands, COMMANDS_EL],
      [flags, FLAGS_EL],
      [tools, TOOLS_EL],
    ] as const) {
      const names = things.map(({ name }) => name);
      expect(Object.keys(table).filter((name) => !names.includes(name))).toEqual([]);
      expect(things.some(({ greek }) => /[α-ω]/.test(greek ?? ""))).toBe(true);
    }
  });

  it("has Greek words for every command, and for every switch that a person would ask for", async () => {
    const { COMMANDS } = await import("../../src/commands.ts");
    const { commands, flags } = inventoryOf(COMMANDS, KNOWN_FLAGS);
    const without = [...commands, ...flags].filter(({ greek }) => greek === undefined);
    expect(without.map(({ name }) => name).filter((name) => !INSIDE.has(name))).toEqual([]);
  });

  it("without words and without a gap says what helps", async () => {
    const said = await shop.cli(["grow", "--writer", writer], greek());
    expect(said.exit, said.err).toBe(0);
    expect(said.out).toContain("Δεν φτιάχτηκε τίποτα: κανένα εργαλείο δεν έλειψε δύο φορές");
    expect(said.out).not.toMatch(/[.]{2}/);
  });
});

describe("a wish that nothing answers", () => {
  beforeAll(() => measured(shop));

  it("becomes a tool that waits, and a Greek person reads Greek", async () => {
    const wish = ["μέτρησε", "τις", "γραμμές", "ενός", "κειμένου"];
    const said = await shop.cli(["grow", ...wish, "--writer", writer], greek());
    expect(said.exit, said.err).toBe(0);
    const steps = lines(said.err);
    expect(steps).toHaveLength(5);
    for (const step of steps) expect(step).toMatch(/^· .*[α-ω]/);
    const [proposal] = await candidatesOf(shop);
    const id = proposal?.candidate.candidate_id.replace("cand-", "").slice(0, 16);
    expect(said.out).toContain("✓ Νέα εργαλεία: count_lines.");
    expect(said.out).toContain("ΔΕΝ είναι σε χρήση");
    expect(said.out).toContain(`${BRAND.command} evolve show ${id}`);
    expect(said.out).toContain(`${BRAND.command} undo ${id}`);
    for (const word of ["staged", "candidate", "toolpack", "outcome"])
      expect(said.out.replace(/plugin try \S+/, "")).not.toContain(word);
    expect(JSON.parse(readFileSync(asked, "utf8"))).toMatchObject({
      capability: wish.join(" "),
      language: "el",
    });
    // What it is told to type works: the change is shown, and taken back.
    const shown = await shop.cli(["evolve", "show", String(id)], greek());
    expect([shown.exit, shown.err]).toEqual([0, ""]);
    expect(shown.out).toContain("count_lines");
    const back = await shop.cli(["undo", String(id), "--yes"], greek());
    expect(back.exit, back.err).toBe(0);
    const [gone] = await candidatesOf(shop);
    expect(gone?.candidate.status).toBe("rejected");
  });

  it.each([
    ["en", {}, ["none of your files", "no network", "They cost", "wrote the examples"]],
    ["el", GREEK, ["κανένα αρχείο σου", "δεν έχει δίκτυο", "Κοστίζουν", "τα παραδείγματα"]],
  ])(
    "shows what we say before what the model says, however long that is: %s",
    async (language, more, ours) => {
      const wordy = writerIn(shop, "wordy", asked);
      const env = { env: { ...shop.env, ...more } };
      const wish = ["grow", "--new", "three", "wordy", "tools", language];
      const said = await shop.cli([...wish, "--writer", wordy, "--json"], env);
      expect(said.exit, said.err).toBe(0);
      expect(said.json(), said.out).toMatchObject({ outcome: "staged" });
      const { candidate_id } = said.json() as { candidate_id: string };
      const shown = await shop.cli(["evolve", "show", candidate_id], env);
      expect(shown.exit, shown.err).toBe(0);
      // The difference follows, and there the whole description stands.
      const told = shown.out.replace(/\s+/g, " ");
      const theirs = told.indexOf("They may read all of your files");
      for (const one of ours) {
        expect(told, one).toContain(one);
        expect(told.indexOf(one), one).toBeLessThan(theirs);
      }
    },
  );

  it("gives a program one JSON on standard output, and the steps beside it", async () => {
    const words = ["count", "the", "rows", "of", "a", "text"];
    const said = await shop.cli(["grow", ...words, "--writer", writer, "--json"]);
    expect(said.exit, said.err).toBe(0);
    expect(said.json()).toMatchObject({ outcome: "staged", in_use: false });
    for (const step of lines(said.err)) expect(step).not.toMatch(/[α-ω]/);
  });

  it("goes on after a real Ctrl-C, and nobody waits for a day", async () => {
    const place = join(shop.at.home, "..", "waiting.pid");
    const waiting = writerIn(shop, "waits", place);
    const words = ["grow", "count", "the", "stamps", "--writer"];
    const child = spawn(process.execPath, [PROGRAM, ...words, waiting], {
      env: { PATH: process.env.PATH ?? "", TMPDIR: process.env.TMPDIR ?? "", ...shop.env },
      cwd: shop.root,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let err = "";
    child.stderr.setEncoding("utf8").on("data", (piece: string) => {
      err += piece;
    });
    const gone = new Promise<number | null>((done) => child.once("close", done));
    const before = (await candidatesOf(shop)).length;
    await vi.waitFor(() => expect(existsSync(place), err).toBe(true), { timeout: 200_000 });
    const model = Number(readFileSync(place, "utf8"));
    child.kill("SIGINT");
    expect(await gone, err).toBe(130);
    expect(err).toContain("nothing is lost: the same command goes on where it was");
    expect(err).not.toMatch(/24|[α-ω]/);
    // The program of the model is gone.
    expect(() => process.kill(model, 0)).toThrow();
    expect(await candidatesOf(shop)).toHaveLength(before);

    const again = await shop.cli([...words, writer, "--json"]);
    expect(again.exit, again.err).toBe(0);
    expect(again.json()).toMatchObject({ outcome: "staged" });
  });

  it("is the same command on the screen", async () => {
    await missed(shop, "count_pages", ["count the pages", "count the pages of a book"]);
    const before = (await candidatesOf(shop)).length;
    const at = new Terminal(shop, { rows: 50 });
    try {
      await at.sees(/no run yet|last /);
      at.type(`/grow count the pages --writer ${writer}`, KEY.enter);
      await at.sees("asking small to write it", 120_000);
      await at.sees("It is NOT in use", 120_000);
      expect(await candidatesOf(shop)).toHaveLength(before + 1);
    } finally {
      await at.close();
    }
  });
});
