/** Scheduled jobs (plan §13, H9, §14) through the real server and the real cron package. The page makes a job only after the person has seen
 * its next moments and said yes; it starts a job only when asked, once per press; and it pauses and resumes a job. A fresh home has no run and
 * no missed moment, so those states are answered by the route in the tests that show them, and say so. No job is started here: the
 * scheduler does not run in a test, and every job lives in the temporary home of its stage. */
import type { Locator, Page } from "@playwright/test";
import { args, call, calls, says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

/** Waits until the page has its data, not the loading words of the frame: a picture of the loading state proves nothing. */
async function settled(page: Page): Promise<void> {
  await expect(page.getByText(/^(?:Loading…|Φορτώνει…)$/)).toHaveCount(0);
}

/** The next Mondays at nine in the zone, as the page writes a moment: "2026-12-28 09:00". Computed from the day on the clock of the zone. */
function nextMondays(zone: string, from: Date, count: number): string[] {
  const clock = new Intl.DateTimeFormat("sv-SE", {
    ...{ timeZone: zone, dateStyle: "short", timeStyle: "short" },
  }).format(from);
  const found: string[] = [];
  const cursor = new Date(`${clock.slice(0, 10)}T12:00:00Z`);
  for (let step = 0; found.length < count && step < 40; step++) {
    const moment = `${cursor.toISOString().slice(0, 10)} 09:00`;
    // On a Monday after nine the next one is in a week.
    if (cursor.getUTCDay() === 1 && moment > clock) found.push(moment);
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return found;
}

/** Presses Tab until the element has the focus. A keyboard user reaches each control this way; more than sixty presses is a control out of reach. */
async function tabTo(page: Page, target: Locator): Promise<void> {
  for (let press = 0; press < 60; press++) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error("the focus does not reach the control by Tab");
}

const NAME = "Pills";
const ZONE = "Europe/Athens";

/** One job as the view answers it, with the fields that the page reads. The mocked states are of a job that the kernel keeps. */
const job = (over: Record<string, unknown> = {}) => ({
  job_id: "job-pills",
  name: NAME,
  enabled: true,
  paused: null,
  over: null,
  schedule: "every Monday at 09:00",
  timezone: ZONE,
  next: [
    { local: "2026-12-28 09:00", utc: "2026-12-28T07:00:00.000Z" },
    { local: "2027-01-04 09:00", utc: "2027-01-04T07:00:00.000Z" },
  ],
  due_utc: null,
  asked_utc: null,
  consecutive_failures: 0,
  rights: [],
  rights_applied: true,
  last: null,
  history: [],
  missed: 0,
  missed_more: false,
  problem: null,
  ...over,
});

const view = (items: unknown[]) => ({ ok: true, data: { items, next_cursor: null } });

test.describe("scheduled jobs, in a fresh home", () => {
  // The steps build one job on one another: a new job, a start, a pause.
  test.describe.configure({ mode: "serial" });
  let stage: Stage;
  let web: Web;

  test.beforeAll(async () => {
    stage = await Stage.open();
    await stage.shop.scene([says(text("Γεια."))]);
    web = await stage.web();
  });
  test.afterAll(() => stage.close());

  const open = async (page: Page) => {
    await signIn(page, `${new URL(web.url).origin}/settings/jobs`, await web.anotherCode());
  };

  test("says that no job is there yet, and what this page does and does not do", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    await expect(page.getByRole("heading", { level: 1, name: "Scheduled jobs" })).toBeVisible();
    await expect(page.getByText("No scheduled job yet.")).toBeVisible();
    // The lasting program of this home does not run, so the page must not let a person wait for a job.
    await expect(page.getByText("Nothing starts by itself now")).toBeVisible();
    await expect(page.getByText(/ daemon start$/).first()).toBeVisible();
    await expect(page.getByText(/^A job is work with a time: /)).toBeVisible();
    await expect(
      page.getByText(
        "Background runs are a different thing: each run has its own page, and the last run of a job links to it.",
      ),
    ).toBeVisible();
  });

  test("a command that a run has left in the background stands below the jobs, with its end and its run", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    const part = page.getByRole("region", { name: "Commands in the background" });
    await expect(part).toContainText("No command has run in the background.");
    await stage.shop.modelSays([
      calls(call("c1", "bash"), args({ command: "echo from the background", background: true })),
      says(text("Τρέχει.")),
      // The model is asked once more only when the command ends after that answer.
      says(text("Τελείωσε.")),
    ]);
    // The rules let `echo` run without a question.
    const ran = await stage.shop.cli(["run", "Τρέξε το", "-m", "accept-edits"]);
    expect(ran.exit, ran.screen).toBe(0);
    // The page looks again by itself.
    await expect(part).toContainText("echo from the background", { timeout: 20_000 });
    await expect(part).toContainText("Ended, exit code 0", { timeout: 20_000 });
    await isAccessible(page);
    await fitsIn(page);
    await part.getByRole("link", { name: "Open the run that began it" }).click();
    await expect(page).toHaveURL(/\/runs\//);
  });

  test("a new job is shown with its next moments before it is saved, and saved only on the yes", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    const form = page.getByRole("region", { name: "New job" });
    await form.getByLabel("Name").fill(NAME);
    await form.getByLabel("When").fill("every Monday at 9");
    await form.getByLabel("What the job says").fill("Take the pills");
    await form.getByLabel("Time zone").fill(ZONE);
    await form.getByRole("button", { name: "Look at the next moments" }).click();

    const before = page.getByRole("region", { name: "Before you say yes" });
    await expect(before).toContainText("every Monday at 09:00");
    for (const moment of nextMondays(ZONE, new Date(), 3))
      await expect(before).toContainText(moment);
    // Nothing is saved before the yes.
    await expect(page.getByText("No scheduled job yet.")).toBeVisible();

    await before.getByRole("button", { name: "Save the job", exact: true }).click();
    await page.getByRole("button", { name: "Yes, save this job" }).click();
    await expect(page.getByText("Saved. The job is in the list.")).toBeVisible();
    const listed = page.getByRole("listitem").filter({ hasText: NAME });
    await expect(listed).toContainText("Active");
    await expect(listed).toContainText("every Monday at 09:00");
    await expect(page.getByText("No scheduled job yet.")).toHaveCount(0);
    await expect(listed).toContainText(`on the clock of ${ZONE}`);
  });

  test("the yes stands only under the moments of the wish that is on the page", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    const form = page.getByRole("region", { name: "New job" });
    await form.getByLabel("Name").fill("Water");
    await form.getByLabel("When").fill("every Monday at 9");
    await form.getByLabel("What the job says").fill("Water the plants");
    await form.getByLabel("Time zone").fill(ZONE);
    await form.getByRole("button", { name: "Look at the next moments" }).click();
    const before = page.getByRole("region", { name: "Before you say yes" });
    await expect(before).toBeVisible();
    // Another time, and nobody has looked at its moments.
    await form.getByLabel("When").fill("every Friday at 9");
    await expect(before).toHaveCount(0);
    // An answer that comes for a wish that has changed meanwhile is not shown under the new one.
    let answer: () => void = () => undefined;
    const held = new Promise<void>((done) => {
      answer = done;
    });
    await page.route("**/api/v1/cron/proposals", async (route) => {
      await held;
      await route.continue();
    });
    await form.getByRole("button", { name: "Look at the next moments" }).click();
    await form.getByLabel("When").fill("every Sunday at 9");
    const came = page.waitForResponse("**/api/v1/cron/proposals");
    answer();
    await came;
    await expect(form.getByRole("button", { name: "Look at the next moments" })).toBeEnabled();
    await expect(before).toHaveCount(0);
  });

  test("a press to start asks once, and the run that is asked waits for its free place", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    const listed = page.getByRole("listitem").filter({ hasText: NAME });
    await listed.getByRole("button", { name: "Start now" }).click();
    await page.getByRole("button", { name: "Yes, start it now" }).click();
    await expect(listed).toContainText(/A run is asked for since /);
    await expect(listed).toContainText("It starts when the job is free.");
    // A second press asks for the same run: the page says it once, with one time.
    await listed.getByRole("button", { name: "Start now" }).click();
    await page.getByRole("button", { name: "Yes, start it now" }).click();
    await expect(listed.getByText(/A run is asked for since /)).toHaveCount(1);
  });

  test("a paused job says who paused it, and cannot be started until resumed", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    const listed = page.getByRole("listitem").filter({ hasText: NAME });
    await listed.getByRole("button", { name: "Pause" }).click();
    await page.getByRole("button", { name: "Yes, pause it" }).click();
    await expect(listed).toContainText("Paused");
    await expect(listed).toContainText(
      /You paused it, \d{4}-\d\d-\d\d \d\d:\d\d\. It starts nothing/,
    );
    await expect(listed.getByRole("button", { name: "Start now" })).toHaveCount(0);
    await expect(listed).toContainText("Resume it first to start it now.");

    await listed.getByRole("button", { name: "Resume" }).click();
    await page.getByRole("button", { name: "Yes, resume it" }).click();
    await expect(listed).toContainText("Active");
    await expect(listed.getByRole("button", { name: "Start now" })).toBeVisible();
  });

  test("a resume goes on from now: a moment of the pause makes no run", async ({
    page,
    context,
  }) => {
    const { owner } = stage.shop.at;
    const find = async () => {
      const { items } = await owner.call("cron.list", {});
      const found = items.find(({ name }) => name === NAME);
      if (found === undefined) throw new Error("the job of the steps before is not there");
      return found;
    };
    const { job_id } = await find();
    // As after a pause of some weeks: the plan of the job lies in the past.
    const past = new Date(Date.now() - 20 * 24 * 3_600_000).toISOString();
    await owner.call("cron.resume", { job_id, next_run_utc: past });
    await owner.call("cron.pause", { job_id });
    await prefers(context, { language: "en" });
    await open(page);
    const listed = page.getByRole("listitem").filter({ hasText: NAME });
    await listed.getByRole("button", { name: "Resume" }).click();
    await page.getByRole("button", { name: "Yes, resume it" }).click();
    await expect(listed).toContainText("Active");
    await expect(listed).not.toContainText("Due since");
    expect(Date.parse((await find()).next_run_utc ?? "")).toBeGreaterThan(Date.now());
  });

  test("a moment that has come and that nothing has started is called due", async ({
    page,
    context,
  }) => {
    const { owner } = stage.shop.at;
    const { items } = await owner.call("cron.list", {});
    const past = new Date(Date.now() - 3_600_000).toISOString();
    const job_id = items.find(({ name }) => name === NAME)?.job_id ?? "";
    await owner.call("cron.resume", { job_id, next_run_utc: past });
    await prefers(context, { language: "en" });
    await open(page);
    const listed = page.getByRole("listitem").filter({ hasText: NAME });
    await expect(listed).toContainText(/Due since .+, and not started yet\./);
  });

  test("a job that the kernel refuses is not saved, and the page says the reason", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    const form = page.getByRole("region", { name: "New job" });
    await form.getByLabel("Name").fill(NAME);
    await form.getByLabel("When").fill("sometimes, whenever");
    await form.getByLabel("What the job says").fill("Take the pills");
    await form.getByLabel("Time zone").fill(ZONE);
    await form.getByRole("button", { name: "Look at the next moments" }).click();
    await expect(form.getByRole("alert")).not.toBeEmpty();
    await expect(page.getByRole("region", { name: "Before you say yes" })).toHaveCount(0);
  });

  test("the page says Greek words for its headings and sentences in Greek", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "el" });
    await open(page);
    await settled(page);
    await expect(
      page.getByRole("heading", { level: 1, name: "Προγραμματισμένες δουλειές" }),
    ).toBeVisible();
    // The jobs of the steps above are in this home: the state and the button of the job are in Greek too.
    const listed = page.getByRole("listitem").filter({ hasText: NAME });
    await expect(listed).toContainText("Ενεργή");
    await expect(listed.getByRole("button", { name: "Ξεκίνα τώρα" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Νέα δουλειά" })).toBeVisible();
  });
});

test.describe("scheduled jobs, with the states that a fresh home does not have", () => {
  let stage: Stage;
  let web: Web;

  test.beforeAll(async () => {
    stage = await Stage.open();
    await stage.shop.scene([says(text("Γεια."))]);
    web = await stage.web();
  });
  test.afterAll(() => stage.close());

  const open = async (page: Page) => {
    await signIn(page, `${new URL(web.url).origin}/settings/jobs`, await web.anotherCode());
  };

  test("the last run has its link, and a missed moment says what became of it", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await page.route(/\/api\/v1\/cron\/view(\?|$)/, (route) =>
      route.fulfill({
        json: view([
          job({
            last: {
              exec_id: "e2",
              status: "succeeded",
              scheduled: "2026-12-21 09:00",
              run_path: "/runs/run-e2",
              summary: "Done",
            },
            history: [
              {
                exec_id: "e3",
                status: "skipped_missed",
                scheduled: "2026-12-14 09:00",
                run_path: null,
                summary: null,
              },
              {
                exec_id: "e2",
                status: "succeeded",
                scheduled: "2026-12-21 09:00",
                run_path: "/runs/run-e2",
                summary: "Done",
              },
            ],
            missed: 1,
          }),
        ]),
      }),
    );
    await open(page);
    await settled(page);
    const listed = page.getByRole("listitem").filter({ hasText: NAME });
    await expect(listed.getByRole("link", { name: "Open the run" })).toHaveAttribute(
      "href",
      "/runs/run-e2",
    );
    await expect(listed).toContainText("Missed, not run");
    await expect(listed).toContainText("1 missed");
  });

  /** A job that this page does not make itself: the kernel gets it as the terminal would give it. */
  const register = (name: string, more: object = {}) =>
    stage.shop.at.owner.call("cron.register", {
      ...{ job_id: `job-${name.replaceAll(" ", "-")}`, name, timezone: ZONE, origin_kind: "human" },
      trigger: { kind: "cron_expression", expression: "0 3 * * *" },
      ...{ blueprint_sha256: "ab".repeat(32), missed_run_policy: "skip", permissions: [] },
      next_run_utc: new Date(Date.now() + 3_600_000).toISOString(),
      ...more,
    });

  test("the rights of a job are in plain words, and the page says that its runs are held to them", async ({
    page,
    context,
  }) => {
    await register("night look", {
      permissions: [{ permission: "fs_read", scopes: ["/work/notes"] }],
    });
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    const listed = page.getByRole("listitem").filter({ hasText: "night look" });
    await expect(listed).toContainText("Read files in /work/notes");
    await expect(listed).toContainText("Its runs can do nothing else.");
    await expect(page.locator("main")).not.toContainText("do not limit it");
  });

  test("a job that its failures have paused says so here and among what waits for the person", async ({
    page,
    context,
  }) => {
    const { system } = stage.shop.at;
    const { job_id } = await register("night build");
    // As the lasting program writes it, which does not run here.
    for (let time = 0; time < 5; time++) {
      const { asked_utc = null } = await system.call("cron.trigger_now", { job_id });
      const now = new Date().toISOString();
      const about = { job_id, scheduled_utc: now, at_utc: now, summary: {} };
      const { lease_epoch } = await system.call("cron.record_execution", {
        ...{ ...about, status: "running", answers_utc: asked_utc ?? now },
      });
      await system.call("cron.record_execution", { ...about, status: "failed", lease_epoch });
    }
    await prefers(context, { language: "el" });
    await open(page);
    await settled(page);
    const listed = page.getByRole("listitem").filter({ hasText: "night build" });
    await expect(listed).toContainText("μετά από πέντε αποτυχίες στη σειρά");
    await expect(listed.getByRole("button", { name: "Συνέχιση" })).toBeVisible();
    await page.goto(`${new URL(web.url).origin}/settings/away`);
    await expect(page.locator("main")).toContainText(
      "Μία δουλειά είναι σε παύση μετά από πέντε αποτυχίες στη σειρά: night build",
    );
    await page.getByRole("link", { name: "Πήγαινε στις δουλειές" }).click();
    await expect(page).toHaveURL(/\/settings\/jobs$/);
  });

  test("a one-time job whose moment has passed is over, and only a run now is left to ask for", async ({
    page,
    context,
  }) => {
    const at_utc = new Date(Date.now() - 3_600_000).toISOString();
    await register("one reminder", { trigger: { kind: "once", at_utc }, next_run_utc: null });
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    const listed = page.getByRole("listitem").filter({ hasText: "one reminder" });
    await expect(listed).toContainText("Over");
    await expect(listed).toContainText("Its one moment has passed.");
    await expect(listed).not.toContainText("Next moments");
    await expect(listed.getByRole("button", { name: "Pause" })).toHaveCount(0);
    await expect(listed.getByRole("button", { name: "Start now" })).toBeVisible();
  });

  test("a job that cannot be read is listed with its problem and no moments", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await page.route(/\/api\/v1\/cron\/view(\?|$)/, (route) =>
      route.fulfill({
        json: view([
          job({
            schedule: null,
            timezone: null,
            next: [],
            enabled: false,
            problem: "the schedule is not a schedule",
          }),
        ]),
      }),
    );
    await open(page);
    await settled(page);
    const listed = page.getByRole("listitem").filter({ hasText: NAME });
    await expect(listed).toContainText("This job cannot be read");
    await expect(listed).toContainText("the schedule is not a schedule");
    // Nothing of it was read, so the page does not say that it has no run and no rights.
    for (const unknown of ["Next moments", "Last run", "No run yet", "What it may do"])
      await expect(listed).not.toContainText(unknown);
  });

  test("more jobs than one page: the page says that there are more, and shows them", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await page.route(/\/api\/v1\/cron\/view(\?|$)/, (route) => {
      const isSecond = new URL(route.request().url()).searchParams.get("cursor") === "next";
      const items = Array.from({ length: isSecond ? 3 : 50 }, (_, at) =>
        job({ job_id: `${isSecond}-${at}`, name: `${isSecond ? "Second" : "First"} ${at}` }),
      );
      return route.fulfill({
        json: { ok: true, data: { items, next_cursor: isSecond ? null : "next" } },
      });
    });
    await open(page);
    const jobs = page.getByRole("button", { name: "Pause", exact: true });
    await expect(jobs).toHaveCount(50);
    await page.getByRole("button", { name: "Show more jobs" }).click();
    await expect(jobs).toHaveCount(53);
    await expect(page.getByText("Second 2")).toBeVisible();
    await expect(page.getByRole("button", { name: "Show more jobs" })).toHaveCount(0);
  });
});

test.describe("scheduled jobs, at every size, theme and language", () => {
  let stage: Stage;
  let web: Web;

  test.beforeAll(async () => {
    stage = await Stage.open();
    await stage.shop.scene([says(text("Γεια."))]);
    web = await stage.web();
  });
  test.afterAll(() => stage.close());

  for (const [size, [width, height]] of Object.entries({
    narrow: [320, 800],
    phone: [390, 844],
    middle: [768, 1024],
    wide: [1440, 900],
  } as const))
    for (const [theme, language] of [
      ["dark", "el"],
      ["light", "en"],
      ["dark", "en"],
      ["light", "el"],
    ] as const)
      test(`stands at ${width} pixels, ${theme}, ${language}`, async ({ page, context }) => {
        await page.setViewportSize({ width, height });
        await prefers(context, { theme, language });
        await signIn(page, `${new URL(web.url).origin}/settings/jobs`, await web.anotherCode());
        await settled(page);
        await expect(
          page.getByRole("heading", {
            level: 1,
            name: /^(?:Scheduled jobs|Προγραμματισμένες δουλειές)$/,
          }),
        ).toBeVisible();
        await isAccessible(page);
        await fitsIn(page);
        await picture(page, `settings-jobs-${size}-${theme}-${language}`, true);
      });

  test("a new job is looked at and saved with the keyboard alone", async ({ page, context }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await prefers(context, { language: "en" });
    await signIn(page, `${new URL(web.url).origin}/settings/jobs`, await web.anotherCode());
    await settled(page);
    await tabTo(page, page.getByLabel("Name"));
    await page.keyboard.type("Keys");
    await page.keyboard.press("Tab");
    await page.keyboard.type("every Monday at 9");
    await page.keyboard.press("Tab");
    await page.keyboard.type("Lock the door");
    await tabTo(page, page.getByRole("button", { name: "Look at the next moments" }));
    await page.keyboard.press("Enter");
    await expect(page.getByRole("region", { name: "Before you say yes" })).toBeVisible();
    await tabTo(page, page.getByRole("button", { name: "Save the job", exact: true }));
    await page.keyboard.press("Enter");
    await tabTo(page, page.getByRole("button", { name: "Yes, save this job" }));
    await page.keyboard.press("Enter");
    await expect(page.getByText("Saved. The job is in the list.")).toBeVisible();
  });

  test("at 200 per cent text the page does not spill sideways and keeps its heading", async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await prefers(context, { language: "en" });
    await signIn(page, `${new URL(web.url).origin}/settings/jobs`, await web.anotherCode());
    await settled(page);
    // After the page has come: a style of the page before it would be gone.
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    await expect
      .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).fontSize))
      .toBe("32px");
    await expect(page.getByRole("heading", { level: 1, name: "Scheduled jobs" })).toBeVisible();
    await fitsIn(page);
  });
});
