/**
 * Away mode in the Studio (plan §13, Appendix C `POST /away`) through the real server and the real kernel. A debug build of the kernel has no
 * program that keeps a computer awake unless it is told one, so nothing here keeps the computer of whoever runs the tests awake, and the page
 * has to say so.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SiteDaemon } from "@harness/bff/wire";
import type { Page } from "@playwright/test";
import { submit } from "../../../packages/runtime/test/support/kernel-run.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

const HOUR_MS = 3_600_000;

test.describe("away mode", () => {
  let stage: Stage;
  let web: Web;

  test.beforeAll(async () => {
    stage = await Stage.open();
    web = await stage.web();
  });
  test.afterEach(() => stage.shop.at.owner.call("kernel.away_mode_set", { until_utc: null }));
  test.afterAll(() => stage.close());

  const mode = () => stage.shop.at.owner.call("kernel.away_mode_status", {});
  const open = async (page: Page) =>
    signIn(page, `${new URL(web.url).origin}/settings/away`, await web.anotherCode());

  test("is switched on after one question, with its end, its reason and its limits, and off with one press", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    const now = page.getByRole("region", { name: "Now" });
    await expect(now.getByText("Off", { exact: true })).toBeVisible();

    // Without a reason nothing is asked, and an amount that is none is said where it stands.
    const begin = page.getByRole("button", { name: "Switch it on" });
    await begin.click();
    await expect(page.getByText("Write one line first.")).toBeVisible();
    await page.getByLabel("Why").fill("at the office");
    await page.getByLabel("For how long").selectOption({ label: "4 hours" });
    const most = page.getByLabel("The most that this may cost, in dollars");
    await most.fill("a little");
    await expect(page.getByText("This is no amount.")).toBeVisible();
    await most.fill("0,50");

    await begin.click();
    const asks = page.getByRole("dialog", { name: /^Keep this computer awake until / });
    await expect(asks).toBeVisible();
    expect(await mode()).toMatchObject({ is_on: false });
    await isAccessible(page);
    await picture(page, "away-asks");
    const pressed = Date.now();
    await asks.getByRole("button", { name: "Switch away mode on" }).click();

    await expect(now.getByText(/^On, until /)).toBeVisible();
    const on = await mode();
    expect(on).toMatchObject({
      ...{ is_on: true, reason: "at the office", may_run: ["cron"], max_cost_usd: 0.5 },
    });
    const lasts = Date.parse(on.until_utc ?? "") - pressed;
    expect(lasts).toBeGreaterThan(3.9 * HOUR_MS);
    expect(lasts).toBeLessThan(4.2 * HOUR_MS);
    await expect(now.getByText("at the office")).toBeVisible();
    await expect(now.getByText("Scheduled jobs")).toBeVisible();
    await expect(now.getByText("$0.50")).toBeVisible();
    // The kernel of a test keeps nothing awake, and the page never says that it does.
    await expect(now.getByText(/^is not kept awake/)).toBeVisible();
    await expect(begin).toHaveCount(0);
    await isAccessible(page);
    await picture(page, "away-on");

    await now.getByRole("button", { name: "I am back: switch it off" }).click();
    await expect(now.getByText("Off", { exact: true })).toBeVisible();
    await expect(now.getByText("You have ended it.")).toBeVisible();
    expect(await mode()).toMatchObject({ is_on: false, ended: "person" });
  });

  test("shows in Greek what another program has switched on, and stands in the menu", async ({
    page,
    context,
  }) => {
    await stage.shop.at.owner.call("kernel.away_mode_set", {
      until_utc: new Date(Date.now() + HOUR_MS).toISOString(),
      may_run: ["cron", "trials"],
      max_tokens: 5_000,
      reason: "εκδρομή <b>δύο</b>",
    });
    await prefers(context, { language: "el", theme: "light" });
    await open(page);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Λειτουργία απουσίας");
    const now = page.getByRole("region", { name: "Τώρα" });
    await expect(now.getByText(/^Ανοιχτή, έως /)).toBeVisible();
    // The words of a person are words, whatever stands in them.
    await expect(now.getByText("εκδρομή <b>δύο</b>")).toBeVisible();
    await expect(
      now.getByText("Προγραμματισμένες δουλειές · Δοκιμές των δικών του αλλαγών"),
    ).toBeVisible();
    await expect(now.getByText("5.000")).toBeVisible();
    await isAccessible(page);
    await page.setViewportSize({ width: 320, height: 700 });
    await fitsIn(page);
    await picture(page, "away-on-greek-narrow", true);
  });

  test("says of the lasting program what daemon status says: whether it runs, which job was last and which is next, the night, and what waits", async ({
    page,
    context,
  }) => {
    const { shop } = stage;
    const { system } = shop.at;
    const add = ["cron", "add", "κάθε μέρα στις 8", "--does", "Πάρε τα χάπια", "--name", "Χάπια"];
    const saved = await shop.cli([...add, "--tz", "Europe/Athens", "--yes", "--json"]);
    const { job_id } = saved.json() as { job_id: string };
    await shop.scene([says(text("Εντάξει."))]);
    const command = ["cron", "command", "κάθε μέρα στις 7", "--name", "Δες", "--", "git status"];
    const yes = { isTerminal: true, replies: [["Save this job?", "y"]] } as const;
    expect((await shop.cli(command, yes)).exit).toBe(0);
    const { items } = await system.call("cron.list", { limit: 10 });
    const looks = items.find(({ name }) => name === "Δες")?.job_id ?? "";
    const project = { project_id: "demo", root: shop.root, display_name: "Έργο" };
    const wish = { project, mode: "ask", tool_classes: ["shell"] } as const;
    const { grant } = await submit(system, "run-asks", { ...wish, tool_classes: ["shell"] });
    await system.call("trust.approval_create", {
      ...{ run_id: "run-asks", lease_epoch: grant.run.lease_epoch },
      request: {
        ...{ permission: "process_exec", tool_class: "shell" },
        command: { shell: "rm -r build" },
      },
    });

    await prefers(context, { language: "en" });
    await open(page);
    const program = page.getByRole("region", { name: "What works without you" });
    await expect(program.getByText("Does not run: no job begins by itself")).toBeVisible();
    await expect(program.getByRole("code").filter({ hasText: / daemon start$/ })).toBeVisible();
    await expect(program.getByText("None has run yet")).toBeVisible();
    await expect(program.getByText("1 question of a run")).toBeVisible();
    await isAccessible(page);

    try {
      expect((await shop.cli(["daemon", "start"])).exit).toBe(0);
      expect((await shop.cli(["cron", "run", looks])).exit).toBe(0);
      // The run that asks is the person's, and it goes first. Only a reminder, which starts no program, goes out beside it.
      await page.reload();
      await expect(program.getByText("It waits: a run of yours is at work")).toBeVisible();
      await isAccessible(page);
      expect((await shop.cli(["cron", "pause", looks])).exit).toBe(0);
      expect((await shop.cli(["cron", "run", job_id])).exit).toBe(0);
      expect((await shop.cli(["cancel", "run-asks"])).exit).toBe(0);
      await expect
        .poll(async () => (await system.call("cron.history", { job_id, limit: 1 }))[0]?.status)
        .toBe("succeeded");
      await prefers(context, { language: "el", theme: "light" });
      await page.reload();
      const greek = page.getByRole("region", { name: "Τι δουλεύει χωρίς εσένα" });
      await expect(greek.getByText(/^Τρέχει από /)).toBeVisible();
      await expect(
        greek.getByText(/^Χάπια: ολοκληρώθηκε, \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/),
      ).toBeVisible();
      await expect(greek.getByText(/^Χάπια, \d{4}-\d{2}-\d{2} 08:00/)).toBeVisible();
      await expect(greek.getByText("Τίποτα", { exact: true })).toBeVisible();
      await expect(greek.getByText("Νυχτερινή δουλειά", { exact: true })).toBeVisible();
      await isAccessible(page);
      await page.setViewportSize({ width: 320, height: 700 });
      await fitsIn(page);
      await picture(page, "away-program-greek-narrow", true);
      // The terminal and the page have one answer.
      const said = (await shop.cli(["daemon", "status", "--json"])).json() as SiteDaemon;
      expect(said).toMatchObject({
        running: true,
        scheduler: { last: { job_id, run_path: null }, next: { job_id } },
        waiting: { count: 0 },
      });
      // The job has no channel, so the first page says its words, on a narrow window too.
      await page.goto(`${new URL(web.url).origin}/`);
      const reminders = page.getByRole("region", { name: "Υπενθυμίσεις" });
      await expect(reminders.getByText("Πάρε τα χάπια", { exact: true })).toBeVisible();
      await isAccessible(page);
      await fitsIn(page);
      await picture(page, "start-reminder-greek-narrow", true);
    } finally {
      await shop.cli(["daemon", "stop"]);
    }
  });

  test("shows what the harness tried for itself at night: one sentence, and each step with its time, its tokens and its end", async ({
    page,
    context,
  }) => {
    // stands in: the engine, which needs hours for such a night. It is the file that it writes (`python/harness_evolve/night/book.py`).
    const step = { began_utc: "2026-12-27T01:00:00.000Z", cost_usd: 0, why: null };
    const part = "context.for-local-small";
    const night = {
      ...{ format: "night/1", night: "2026-12-27", began_utc: step.began_utc },
      ...{ ended_utc: "2026-12-27T04:00:00.000Z", code: "rejected" },
      said: {
        en: `A change of ${part} was tried and refused: 129 attempts.`,
        el: `Μια αλλαγή στο ${part} δοκιμάστηκε και απορρίφθηκε: 129 δοκιμές.`,
      },
      steps: [
        {
          ...{ ...step, what: "reproduce", about: "case-1", result: "shown" },
          ...{ seconds: 61, tokens: 2_640 },
        },
        {
          ...{ ...step, what: "prove", about: "cand-1", artifact_id: part, result: "reject" },
          ...{ why: "REJECT_NOT_FIXED", seconds: 7_260, tokens: 412_800, attempts: 129 },
          ...{ model: "here/small", critic: "here/small", critic_is_another: false },
        },
      ],
    };
    const folder = join(stage.shop.at.home, "evals", "nights");
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeFileSync(join(folder, "2026-12-27.json"), JSON.stringify(night));

    await prefers(context, { language: "en" });
    await open(page);
    const program = page.getByRole("region", { name: "What works without you" });
    await expect(program.getByText(night.said.en)).toBeVisible();
    await expect(
      program.getByText(/^Showed the weakness again \(case-1\): it is there · /),
    ).toContainText("2,640 tokens");
    const proof = program.getByText(
      /^Proof \(context\.for-local-small\): refused, REJECT_NOT_FIXED/,
    );
    await expect(proof).toContainText("129 attempts");
    await expect(proof).toContainText("judged by the same model");
    // A model on this computer has cost no money, and that is not worth a word.
    await expect(proof).not.toContainText("$");
    await isAccessible(page);

    await prefers(context, { language: "el", theme: "dark" });
    await page.reload();
    const greek = page.getByRole("region", { name: "Τι δουλεύει χωρίς εσένα" });
    await expect(greek.getByText(night.said.el)).toBeVisible();
    await expect(
      greek.getByText(/^Απόδειξη \(context\.for-local-small\): απορρίφθηκε/),
    ).toBeVisible();
    await isAccessible(page);
    await page.setViewportSize({ width: 320, height: 700 });
    await fitsIn(page);
    await picture(page, "away-night-greek-narrow", true);
  });

  test("a refusal of the kernel is said, and nothing is shown as done", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await page.getByLabel("Why").fill("a clock that is wrong");
    // The page believes that it is a month later, so the end that it asks for is too far away for the kernel.
    await page.clock.setFixedTime(Date.now() + 30 * 24 * HOUR_MS);
    await page.getByLabel("For how long").selectOption({ label: "1 hour" });
    await page.getByRole("button", { name: "Switch it on" }).click();
    const asks = page.getByRole("dialog", { name: /^Keep this computer awake until / });
    await asks.getByRole("button", { name: "Switch away mode on" }).click();
    await expect(asks.getByRole("alert")).toBeVisible();
    expect(await mode()).toMatchObject({ is_on: false });
    await expect(page.getByText(/^On, until /)).toHaveCount(0);
  });
});
