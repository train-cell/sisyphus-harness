/**
 * The whole way of a job that the harness offers (plan §11.5 G1, "from M6 also a cron blueprint"), once: the person asks for the same thing on
 * three mornings; `grow --job` offers a job for it; it waits for its trial and for the person; the yes of the person puts it into the list of
 * `cron`; `cron task --offer` shows what it would do and when, and makes the job after a second yes; and then nobody offers it again. The
 * program, the kernel, the store, the kit and the sandbox are the real ones.
 * stands in: the days on which the person has asked (`mornings` in `played.ts`: runs of the real kernel that ended then), and the word of the
 * gate, which the kernel's own function writes (`Changes.decide`) in the place of a whole trial. A small trial of an offer stands in
 * `python/tests/harness_evolve/grow/test_job_trial.py`.
 */
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { CRON_PROJECT, nextMoment, type OfferedTask, parseBlueprint, zoneOf } from "@harness/cron";
import { BRAND, type ContractTypes } from "@harness/protocol";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { says, text } from "../../../runtime/test/support/replay.ts";
import { taskWordsOf } from "../../src/work/job-words.ts";
import { lowerOf, mustFit } from "../../src/work/offered-job.ts";
import type { KnownModel } from "../../src/work/provider.ts";
import { Changes } from "../support/changes.ts";
import { signedIn, startPage, stopPages } from "../support/web-page.ts";
import { Workshop } from "../support/workshop.ts";
import { candidatesOf, growing, mornings, observed } from "./played.ts";

vi.setConfig({ testTimeout: 300_000, hookTimeout: 300_000 });
const GOAL = "Πες μου τι άλλαξε χθες";
const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

type Job = ContractTypes["CronJob"];

let shop: Workshop;
let changes: Changes;
let greek: { env: Record<string, string | undefined> };
/** The part, after the first test. */
let part = "";
let folder = "";

beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  changes = await Changes.in(shop);
  await shop.scene([says(text("Έτοιμο."))]);
  await growing(shop);
  greek = { env: { ...shop.env, LANG: "el_GR.UTF-8" } };
});
afterAll(async () => {
  await stopPages();
  await shop.close();
});

const jobs = async (): Promise<Job[]> =>
  (await shop.at.owner.call("cron.list", { limit: 50, cursor: null })).items as Job[];

async function doesOf({ blueprint_sha256: sha256 }: Job) {
  const { data_hex } = await shop.at.system.call("store.get_blob", {
    ...{ sha256, project_id: CRON_PROJECT },
  });
  return parseBlueprint(JSON.parse(Buffer.from(data_hex, "hex").toString("utf8")));
}

const offered = (): OfferedTask =>
  JSON.parse(readFileSync(join(folder, "blueprint.json"), "utf8")) as OfferedTask;

describe("a job for what the person asks for each morning", () => {
  it("is not offered before there is a habit, and --job takes no words and no model", async () => {
    const none = await shop.cli(["grow", "--job"], greek);
    expect([none.exit, none.out]).toEqual([0, expect.stringContaining("τρεις διαφορετικές μέρες")]);
    for (const more of [["κάτι"], ["--new"], ["--model", "replay/replay-model"]]) {
      const said = await shop.cli(["grow", "--job", ...more], greek);
      expect([said.exit, said.err]).toEqual([2, expect.stringContaining("--job πάει μόνο του")]);
    }
    expect(await candidatesOf(shop)).toEqual([]);
  });

  it("is offered after three mornings, waits for its trial, and is an offer only after the yes", async () => {
    await mornings(shop, GOAL, ZONE);
    observed(shop);
    const told = await shop.cli(["grow", "--job"], greek);
    expect(told.exit, told.out + told.err).toBe(0);
    for (const words of ["στις 09:00", ZONE, "δεν αλλάζει τίποτα", GOAL, "ΔΕΝ είναι σε χρήση"])
      expect(told.out).toContain(words);
    const [proposal, ...others] = await candidatesOf(shop);
    if (proposal === undefined) throw new Error("nothing was proposed");
    expect(others).toEqual([]);
    const { candidate_id, artifact_id, candidate_sha256 } = proposal.candidate;
    expect(proposal.candidate).toMatchObject({
      artifact_type: "cron_blueprint",
      trust_ring: "ring_2b",
    });
    // Nobody has written any of it, so no model stands as its author.
    expect(proposal.authors).toEqual([]);
    part = artifact_id;
    folder = join(shop.at.home, "store", "artifacts", part, "versions", candidate_sha256);

    // The Studio has it too: the page of what was learned with the words of the change, and the page of the plugins as one that waits.
    const ask = await signedIn(await startPage(shop));
    const page = async (path: string) => JSON.stringify(await (await ask(path)).json());
    const learned = await page("/api/v1/evolve/queue");
    for (const words of [GOAL, "στις 09:00", "δεύτερο ναι"]) expect(learned).toContain(words);
    const plugins = await page("/api/v1/organs?language=el");
    expect(plugins).toContain(`"organ_id":"${part}","candidate_id":"${candidate_id}"`);

    expect((await shop.cli(["cron", "--json"])).json()).toEqual([]);
    const early = await shop.cli(["cron", "task", "--offer", part, "--yes"], greek);
    expect([early.exit, early.err]).toEqual([2, expect.stringContaining("δεν υπάρχει πρόταση")]);
    await changes.wins(candidate_id, async () => {
      expect(await changes.live(part)).toBeNull();
      const yes = await shop.cli(["evolve", "approve", candidate_id, "--yes"], greek);
      expect(yes.exit, yes.out + yes.err).toBe(0);
    });
    expect(await changes.live(part)).toBe(candidate_sha256);
    // The yes has made an offer and no job.
    expect(await jobs()).toEqual([]);
  });

  it("stands in the list of cron with its time, its rights and the command that takes it", async () => {
    const said = await shop.cli(["cron"], greek);
    expect(said.exit, said.err).toBe(0);
    const [, offers = ""] = said.out.split("Προτάσεις: ");
    for (const words of [
      `offer:${part}`,
      GOAL,
      "09:00",
      `${BRAND.command} cron task --offer ${part}`,
    ])
      expect(offers).toContain(words);
    const [line] = (await shop.cli(["cron", "--json"])).json() as { job: null; next: null }[];
    expect(line).toMatchObject({ job: null, next: null, problem: null });
  });

  it("stays on this computer: a bundle for somebody else does not take the words of the person along", async () => {
    const { exit, out, err } = await shop.cli(["plugin", "bundle", "--json"]);
    expect(exit, err).toBe(0);
    const { parts, problems } = JSON.parse(out) as Record<"parts" | "problems", object[]>;
    expect(parts).toEqual([]);
    expect(problems).toEqual([{ path: part, why: expect.stringContaining("your own words") }]);
    const to = join(shop.root, "..", "for-somebody");
    const named = ["plugin", "bundle", part, "--to", to, "--license", "MIT"];
    const refused = await shop.cli(named, { isTerminal: true, replies: [] });
    expect([refused.exit, refused.out]).toEqual([2, expect.stringContaining("ERR_NOT_FOUND")]);
    expect(existsSync(to)).toBe(false);
  });

  it("says the same next moments as the scheduler, also over both changes of the clock", async () => {
    const program = (await import(pathToFileURL(join(folder, "entry.mjs")).href)) as {
      run: (input: unknown) => Promise<{ says: string }> | { says: string };
    };
    const { expression } = offered().when;
    const trigger = { kind: "cron_expression", expression } as const;
    const start = Date.now();
    // Every 40 hours and a bit for more than a year, so every hour of the day comes.
    for (let index = 0; index < 230; index += 1) {
      const after = Math.floor((start + index * 40.3 * 3_600_000) / 1_000) * 1_000;
      const next = nextMoment(trigger, zoneOf(ZONE), after);
      const asked = { about: "next", after: new Date(after).toISOString().replace(".000Z", "Z") };
      const { says: moment } = await program.run({ tool: "about_the_job", args: asked });
      expect(Date.parse(moment), JSON.stringify(asked)).toBe(next);
    }
  });

  it.each([
    [["--mode", "worktree"], "--mode"],
    [["--scope", "docs"], "--scope"],
    [["--tools", "read"], "--tools"],
    [["--deadline", "10"], "--deadline"],
    [["--ready", "left-open"], "--ready"],
    [["κάθε μέρα στις 8", "Σβήσε τα όλα"], "GOAL"],
  ])("takes no %j, because its words and its rights are fixed", async (more, what) => {
    const said = await shop.cli(["cron", "task", "--offer", part, ...more, "--yes"], greek);
    expect([said.exit, said.err]).toEqual([
      2,
      expect.stringContaining(`οπότε το ${what} δεν πάει`),
    ]);
    expect(await jobs()).toEqual([]);
  });

  it("is not made for another project, or for a model that the runs did not tell", async () => {
    const other = join(shop.at.home, "..", "other");
    mkdirSync(other, { recursive: true });
    const said = await shop.cli(["cron", "task", "--offer", part, "-C", other, "--yes"], greek);
    expect([said.exit, said.err]).toEqual([2, expect.stringContaining("αφορά άλλο έργο")]);
    const words = taskWordsOf("en");
    const cloud = { isLocal: false, name: "cloud/big", provider: { id: "cloud" } } as KnownModel;
    const open = { ...offered(), privacy: { local_only: false, allowed_providers: ["cloud"] } };
    expect(() => mustFit(offered(), cloud, words)).toThrow("cloud/big");
    expect(() =>
      mustFit({ ...open, privacy: { ...open.privacy, allowed_providers: [] } }, cloud, words),
    ).toThrow();
    expect(() => mustFit(open, cloud, words)).not.toThrow();
    expect(lowerOf({ max_tokens: 5, max_turns: 9 }, { max_tokens: 7, max_cost_usd: 1 })).toEqual({
      ...{ max_tokens: 5, max_turns: 9, max_cost_usd: 1 },
    });
    expect(await jobs()).toEqual([]);
  });

  it("becomes a job after a second yes, with the words, the time and the rights of the offer", async () => {
    const ask = ["cron", "task", "--offer", part];
    // From another folder: the offer knows its project.
    const elsewhere = { ...greek, cwd: join(shop.at.home, ".."), isTerminal: true };
    const question = "Να αποθηκευτεί η δουλειά;";
    const no = await shop.cli(ask, { ...elsewhere, replies: [[question, "όχι"]] });
    for (const words of [
      `Εργασία: ${GOAL}`,
      `Έργο: ${shop.root}`,
      "09:00",
      "Επόμενα:",
      "Δεν αλλάζει τίποτα",
    ])
      expect(no.screen).toContain(words);
    expect(await jobs()).toEqual([]);

    const yes = await shop.cli(ask, { ...elsewhere, replies: [[question, "ναι"]] });
    expect(yes.exit, yes.screen).toBe(0);
    const [job, ...others] = await jobs();
    if (job === undefined) throw new Error("no job was made");
    expect(others).toEqual([]);
    const { when, goal, tool_classes, caps } = offered();
    expect(job).toMatchObject({
      ...{ name: goal, origin_kind: "grown_blueprint", timezone: when.timezone, enabled: true },
      trigger: { kind: "cron_expression", expression: when.expression },
    });
    const does = await doesOf(job);
    expect(does).toMatchObject({
      ...{ kind: "task", goal, mode: "plan", editable_scope: [], deadline_minutes: 120 },
      ...{ project: { root: shop.root }, privacy: { local_only: true } },
    });
    if (does.kind !== "task") throw new Error("it is a task");
    expect([tool_classes, does.tool_classes]).toEqual([
      ["read", "search"],
      ["read", "search"],
    ]);
    for (const [name, most] of Object.entries(caps))
      expect(does.caps[name as keyof typeof caps]).toBeLessThanOrEqual(Number(most));
  });

  it("is offered no more: the list has the job, and the look finds it", async () => {
    const lines = (await shop.cli(["cron", "--json"])).json() as { job_id: string }[];
    expect(lines.map(({ job_id }) => job_id)).toEqual((await jobs()).map(({ job_id }) => job_id));
    const again = await shop.cli(["grow", "--job"], greek);
    expect([again.exit, again.out]).toEqual([0, expect.stringContaining("έχεις ήδη μια δουλειά")]);
  });

  it("goes with plugin off, and the job of the person stays", async () => {
    const off = await shop.cli(["plugin", "off", part], greek);
    expect(off.exit, off.err).toBe(0);
    expect(await jobs()).toHaveLength(1);
    expect(await changes.live(part)).toBeNull();
  });
});
