/**
 * The curator in the work of the night (plan §9.1, §9.3): its two steps, the record that they leave, and what the person hears in the morning. Real
 * kernel and real engine (`python -m harness_evolve`). What the curator decides after 14 and 30 days stands in
 * `python/tests/harness_evolve/night/test_curate.py`, on a clock that moves.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { OWN_TOOL_FLAGS } from "@harness/tools";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { kernelBinary, killKernel } from "../../protocol/test/client/support/real-kernel.ts";
import { type KernelHome, kernelHome } from "../../runtime/test/support/kernel-run.ts";
import { nightPass, runEngine, type Start } from "../src/daemon/night.ts";
import { nightLines } from "../src/daemon/night-lines.ts";
import { readNights } from "../src/daemon/night-record.ts";
import { HOMEOSTASIS, OBSERVE, PROPOSE, WHATSAPP } from "../src/work/flags.ts";
import { programEnded, removeOwnHome } from "./support/daemon-home.ts";

let home: KernelHome;
let language: string | undefined;
beforeEach(async () => {
  process.env.HARNESS_KERNEL_BIN = kernelBinary();
  language = process.env.LANG;
  process.env.LANG = "en_US.UTF-8";
  home = await kernelHome();
});
afterEach(async () => {
  if (language === undefined) delete process.env.LANG;
  else process.env.LANG = language;
  home.system.close();
  home.owner.close();
  await programEnded(home.home);
  await killKernel(home.kernel);
  removeOwnHome(home.home);
});

const switchOn = (flag_id: string) =>
  home.owner.call("flags.set", {
    ...{ flag_id, model_id: "*", proven_benefit: false },
    value: { kind: "switch", value: true },
    default_value: { kind: "switch", value: false },
  });
const night = (day: number, hour = 3) => new Date(2026, 11, day, hour);
const log: string[] = [];
const pass = (at: Date, start: Start) => {
  log.length = 0;
  return nightPass(home.home, {
    ...{ signal: new AbortController().signal, start, now: () => at },
    say: (line) => log.push(line),
  });
};
const recordOf = (day: string) =>
  JSON.parse(readFileSync(join(home.home, "evals", "curator", `${day}.json`), "utf8"));

describe("the steps of the curator", () => {
  it("run once in a night while the person lets the harness look after unused parts and notes, and put nothing away that nobody has counted", async () => {
    const calls: string[][] = [];
    // stands in: nothing. It writes down how the real engine is started, and starts it.
    const start: Start = (words, signal) => {
      calls.push([...words]);
      return runEngine(home.home)(words, signal);
    };
    await switchOn(HOMEOSTASIS);
    expect(await pass(night(26), start)).toBe("done");
    // The kill switch of a new home is off, and a mark is a change that the harness makes by itself.
    expect(recordOf("2026-12-26").skills.skipped).toBe("the owner has switched changes off");

    await home.owner.call("guards.set_killswitch", {
      ...{ evolution_enabled: true, growth_enabled: true },
    });
    await switchOn(OWN_TOOL_FLAGS.note.flag_id);
    calls.length = 0;
    expect(await pass(night(27), start)).toBe("done");
    expect(calls).toEqual([
      ["homeostasis", "review"],
      ["skills", "--night", "2026-12-27"],
      ["notes", "--night", "2026-12-27"],
    ]);
    const { skills, notes, said } = recordOf("2026-12-27");
    expect(skills).toMatchObject({ looked_at: 8, steps: [], uncounted: { code: "off" } });
    expect(notes).toMatchObject({ projects: 0, proposed: [], skipped: "" });
    expect(said).toEqual({ en: "", el: "" });
    // Nothing is new, so no line of the log and no page speaks of it.
    expect([log, readNights(home.home, 7)]).toEqual([[], []]);
    expect(await pass(night(27, 4), start)).toBe("already_done");
  });

  it("let the observation tell what was missing, below the same name", async () => {
    const calls: string[][] = [];
    // stands in: nothing. It writes down how the real engine is started, and starts it.
    const start: Start = (words, signal) => {
      calls.push([...words]);
      return runEngine(home.home)(words, signal);
    };
    await switchOn(OBSERVE);
    expect(await pass(night(27), start)).toBe("done");
    expect(calls).toEqual([["observe", "--night", "2026-12-27"]]);
    expect(recordOf("2026-12-27")).toMatchObject({ gaps: { open: [] }, said: { en: "", el: "" } });
  });

  it("do not run as long as the person has switched nothing on", async () => {
    const calls: string[] = [];
    // stands in: the engine, which nobody may start here.
    const start: Start = async (words) => {
      calls.push(words[0] ?? "");
      return { code: 0, out: "", err: "" };
    };
    expect(await pass(night(27), start)).toBe("nothing_on");
    expect(calls).toEqual([]);
    expect(existsSync(join(home.home, "evals", "curator"))).toBe(false);
  });
});

describe("what the person hears of it", () => {
  const SAID = { en: "Not used for 14 days: poems.", el: "Χωρίς χρήση για 14 μέρες: poems." };
  /** What waits in the kernel for the channel. */
  const messages = (): readonly string[] => {
    const ledger = new DatabaseSync(join(home.home, "state", "ledger.sqlite"), { readOnly: true });
    try {
      return ledger
        .prepare(
          "SELECT payload_json FROM durable_outbox WHERE idempotency_key LIKE 'night_summary-%' ORDER BY rowid",
        )
        .all()
        .map((row) => (JSON.parse(String(row.payload_json)) as { text: string }).text);
    } finally {
      ledger.close();
    }
  };
  const put = (folder: string, day: string, record: object) => {
    mkdirSync(join(home.home, "evals", folder), { recursive: true });
    writeFileSync(join(home.home, "evals", folder, `${day}.json`), JSON.stringify(record));
  };
  /** stands in: the engine, by the records that it writes, because a skill is unused only after weeks and a proof takes hours. */
  const wrote =
    (said: { en: string; el: string } | null, tried: string | null = null): Start =>
    async (words) => {
      const day = words[words.indexOf("--night") + 1] ?? "";
      if (words[0] === "skills" && said !== null)
        put("curator", day, {
          ...{ format: "curator/1", night: day, notes: null, said },
          skills: { at_utc: "2026-12-27T01:00:00.000Z" },
        });
      if (words[0] === "night" && tried !== null)
        put("nights", day, {
          ...{ format: "night/1", night: day, began_utc: "", ended_utc: "", code: tried },
          said: { en: `The night says ${tried}.`, el: `Η νύχτα λέει ${tried}.` },
          steps: [{ what: "prove", about: "cand-1", result: "reject" }],
        });
      return { code: 0, out: '{"code":"nothing"}', err: "" };
    };

  it("is one message in the morning, one line of the log, and a night in the status, only when something is new", async () => {
    await switchOn(HOMEOSTASIS);
    await switchOn(WHATSAPP.flag_id);
    expect(await pass(night(26), wrote({ en: "", el: "" }))).toBe("done");
    expect([messages(), readNights(home.home, 7)]).toEqual([[], []]);
    expect(await pass(night(27), wrote(SAID))).toBe("done");
    expect(messages()).toEqual([SAID.en]);
    expect(log).toEqual([`the night: ${SAID.en}`]);
    const [found, ...others] = readNights(home.home, 7);
    expect(others).toEqual([]);
    expect(found).toMatchObject({ night: "2026-12-27", said: SAID, steps: [] });
    if (found === undefined) return;
    expect([nightLines(found, "en"), nightLines(found, "el")]).toEqual([[SAID.en], [SAID.el]]);
  });

  it("comes also when only the observation is on: an ability that was missing again and again", async () => {
    await switchOn(OBSERVE);
    await switchOn(WHATSAPP.flag_id);
    const said = { en: "Missing: “send_fax”.", el: "Έλειψε: «send_fax»." };
    // stands in: the engine, by the record that it writes (`python/tests/harness_evolve/night/test_found.py`).
    const observes: Start = async (words) => {
      const day = words[words.indexOf("--night") + 1] ?? "";
      const gaps = { at_utc: "2026-12-27T01:00:00.000Z", open: [] };
      put("curator", day, {
        ...{ format: "curator/1", night: day, skills: null, notes: null, gaps, said },
      });
      return { code: 0, out: "{}", err: "" };
    };
    expect(await pass(night(27), observes)).toBe("done");
    expect(messages()).toEqual([said.en]);
    expect(readNights(home.home, 7)[0]).toMatchObject({
      ...{ said, began_utc: "2026-12-27T01:00:00.000Z" },
    });
  });

  it("stands beside what the same night has tried", async () => {
    for (const flag of [HOMEOSTASIS, PROPOSE, WHATSAPP.flag_id]) await switchOn(flag);
    expect(await pass(night(27), wrote(SAID, "rejected"))).toBe("done");
    expect(messages()).toEqual([`The night says rejected.\n${SAID.en}`]);
    const [found] = readNights(home.home, 7);
    if (found === undefined) return expect.unreachable("the night is there");
    expect(nightLines(found, "el").slice(0, 2)).toEqual(["Η νύχτα λέει rejected.", SAID.el]);
  });

  it("is nothing when the record is damaged, and says no sign of it that a terminal obeys", async () => {
    await switchOn(HOMEOSTASIS);
    await switchOn(WHATSAPP.flag_id);
    put("curator", "2026-12-20", { format: "other/1", said: SAID });
    mkdirSync(join(home.home, "evals", "curator"), { recursive: true });
    writeFileSync(join(home.home, "evals", "curator", "2026-12-21.json"), "{ half");
    expect(readNights(home.home, 7)).toEqual([]);
    const odd = { en: "a\u001b[2Jb\u202ec", el: "α" };
    expect(await pass(night(27), wrote(odd))).toBe("done");
    expect(messages()).toHaveLength(1);
    expect(messages()[0]).not.toMatch(/[\p{Cc}\p{Cf}]/u);
    const [found] = readNights(home.home, 7);
    if (found === undefined) return expect.unreachable("the night is there");
    expect(nightLines(found, "en").join("")).not.toMatch(/[\p{Cc}\p{Cf}]/u);
  });
});
