/**
 * The status of the computer on a phone (plan H15 "Mobile"), and its switch of away mode (§13): each fact in words with its sign, a number that nobody measured said
 * so, and a part that cannot be read said for itself alone. The kernel, its calendar, its away mode and its switches are real.
 */
import type { BrowserContext, Page } from "@playwright/test";
import { PAGE_FOLDER, readPage } from "../../../packages/bff/src/page.ts";
import { API_VERSION, type PhoneStatus } from "../../../packages/bff/src/wire.ts";
import { testCertificate } from "../../../packages/bff/test/support/home.ts";
import { Lab } from "../../../packages/bff/test/support/lab.ts";
import { closeServers, dataOf, Browser as Signed } from "../../../packages/bff/test/support/web.ts";
import { proposeJobOf, saveJobOf } from "../../../packages/cli/src/work/jobs.ts";
import { batteryOf, homeWithBattery } from "../../../packages/cli/test/support/battery.ts";
import { SystemClock } from "../../../packages/cron/src/index.ts";
import { expect, fitsIn, isAccessible, prefers, test } from "./support/pages.ts";
import { phoneIn, smallControls, TRUSTING } from "./support/phone.ts";

const IN_TIME = { timeout: 20_000 };
type Site = NonNullable<Lab["ports"]["site"]>;

test.use({ ...TRUSTING, viewport: { width: 390, height: 844 } });

test.describe("the status on a phone", () => {
  let lab: Lab;
  /** What the setup of the person says now. The tests change it, as the person would. */
  let channel: () => ReturnType<NonNullable<Site["channelState"]>>;
  let models: readonly string[];
  const serve = async () => {
    const { cert, key } = testCertificate();
    // stands in: the setup of the person, which the command line reads: the model servers of this computer, and the messenger channel.
    const site = {
      answeringModels: async () => ({
        ports: [11434],
        servers: [{ port: 11434, needs_key: false, models }],
      }),
      channelState: () => channel(),
    } as unknown as Site;
    return lab.serve({
      page: await readPage(PAGE_FOLDER),
      ports: { ...lab.ports, site },
      home: { address: "127.0.0.1", port: 0, cert, key },
    });
  };
  test.beforeAll(async () => {
    lab = await Lab.open();
  });
  test.beforeEach(() => {
    channel = async () => "connected";
    models = ["qwen3-coder"];
  });
  test.afterAll(async () => {
    await closeServers();
    await lab.close();
  });
  const block = (phone: Page, title: string) =>
    phone
      .locator(".card")
      .filter({ has: phone.getByRole("heading", { name: title, exact: true }) });

  test("every part says how it is in words, with a sign, and a phone that only reads has nothing to press", async ({
    context,
  }) => {
    await prefers(context, { language: "en" });
    const wish = { name: "Pills", when: "every Monday at 9", text: "Take the pills" };
    const call = lab.at.owner.call.bind(lab.at.owner);
    const clock = new SystemClock();
    const zone = { timezone: "Europe/Athens" };
    const shown = await proposeJobOf(call, { ...wish, ...zone }, clock);
    await saveJobOf(
      call,
      { ...wish, ...zone, shown: shown.next.map((moment) => moment.utc) },
      clock,
    );
    const server = await serve();
    const phone = await phoneIn(context, server, "Status phone", false);
    await phone.getByRole("button", { name: "Status" }).click();
    await expect(block(phone, "Server")).toContainText("It answers this phone", IN_TIME);
    await expect(block(phone, "Away mode")).toContainText("Off");
    await expect(block(phone, "The harness changes itself (kill switch)")).toContainText(
      "Off: it changes nothing of itself",
    );
    await expect(phone.getByText("You can read the switch here.")).toBeVisible();
    await expect(block(phone, "Models that answer on this computer")).toContainText("qwen3-coder");
    await expect(block(phone, "Next scheduled jobs")).toContainText("Pills");
    // The program that begins the jobs does not run in this home, and a list without that word would promise what does not happen.
    await expect(block(phone, "Next scheduled jobs")).toContainText("None begins by itself now");
    // What the job says is for the page of the computer: a phone that somebody finds does not tell it.
    await expect(phone.getByText("Take the pills")).toHaveCount(0);
    await expect(block(phone, "Messaging channel")).toContainText("Connected");
    // The memory of this computer is measured by the kernel, and it is not the room on its disk.
    const machine = await lab.at.system.call("kernel.resource_status", {});
    const total = machine.machine.memory_total_bytes;
    if (total === null) throw new Error("the kernel measures the memory of this computer");
    await expect(block(phone, "Memory")).toContainText(
      `of ${(total / 1_073_741_824).toFixed(0)} GB`,
    );
    for (const title of [
      "Server",
      "Away mode",
      "The harness changes itself (kill switch)",
      "Messaging channel",
    ])
      await expect(block(phone, title).locator(".state svg"), title).toHaveCount(1);
    await isAccessible(phone);
    // Apart from the sections, the language and the way out, the page has no control.
    const controls = (await phone.getByRole("button").allInnerTexts()).map((one) => one.trim());
    expect(controls.sort()).toEqual(
      ["Approvals", "Chat", "Sign out", "Status", "Voice", "Ελληνικά"].sort(),
    );

    // The person turns away mode on at the computer. The phone hears of it by itself, and not why.
    const studio = await Signed.signIn(server);
    const until_utc = new Date(Date.now() + 3_600_000).toISOString();
    const away = { command_id: "status-away", enabled: true, until_utc, reason: "At the doctor" };
    expect((await studio.post("/away", away)).status).toBe(200);
    await expect(block(phone, "Away mode")).toContainText(/On, until \d/, IN_TIME);
    await expect(phone.getByText("At the doctor")).toHaveCount(0);
    // The kernel of this home knows no program that keeps the computer awake, as on Linux.
    await expect(block(phone, "Away mode")).toContainText("The computer is not kept awake");
    await phone.close();
  });

  test("a number that nobody has measured is said so, and never a nought, and a part that cannot be read leaves the others", async ({
    context,
  }) => {
    await prefers(context, { language: "en" });
    channel = () => Promise.reject(new Error("the setting cannot be read"));
    models = [];
    const phone = await phoneIn(context, await serve(), "Unmeasured phone", false);
    // stands in: a computer whose graphics and memory the kernel cannot measure. Every other field is the answer of the server.
    await phone.route("**/api/v1/mobile/status", async (route) => {
      const answer = await route.fetch();
      const body = (await answer.json()) as { data: PhoneStatus };
      const machine = {
        memory_free_percent: null,
        memory_total_bytes: null,
        gpu_busy_percent: null,
      };
      await route.fulfill({
        response: answer,
        json: { ...body, data: { ...body.data, machine } },
      });
    });
    await phone.getByRole("button", { name: "Status" }).click();
    await expect(block(phone, "Memory").locator("p")).toHaveText("not measured", IN_TIME);
    await expect(block(phone, "Graphics").locator("p")).toHaveText("not measured");
    await expect(block(phone, "Messaging channel")).toContainText(
      "This could not be read right now.",
    );
    await expect(block(phone, "Models that answer on this computer")).toContainText(
      "No model server answers now.",
    );
    await expect(block(phone, "Server")).toContainText("It answers this phone");
    // A phone begins no conversation. Where there is none it says where one is begun.
    await phone.getByRole("button", { name: "Chat" }).click();
    await expect(phone.getByText(/^No sessions yet\. Begin one on the computer/)).toBeVisible();
    await phone.close();
  });

  test("a slow line shows that the status loads and that the chat loads, and neither is shown as empty", async ({
    context,
  }) => {
    await prefers(context, { language: "en" });
    const server = await serve();
    const phone = await phoneIn(context, server, "Slow status phone");
    for (const path of ["**/api/v1/mobile/status", "**/api/v1/sessions?limit=20"])
      await phone.route(path, async (route) => {
        await new Promise((done) => setTimeout(done, 2_500));
        await route.continue();
      });
    await phone.getByRole("button", { name: "Status" }).click();
    await expect(phone.getByRole("status").filter({ hasText: "Loading" })).toBeVisible();
    await expect(phone.getByText("It answers this phone")).toHaveCount(0);
    await expect(phone.getByText("Nothing is scheduled.")).toHaveCount(0);
    await expect(phone.getByText("It answers this phone")).toBeVisible(IN_TIME);
    await phone.getByRole("button", { name: "Chat" }).click();
    await expect(phone.getByRole("status").filter({ hasText: "Loading" })).toBeVisible();
    await expect(phone.getByText("There is no session yet")).toHaveCount(0);
    await phone.unrouteAll({ behavior: "ignoreErrors" });
    await phone.close();
  });

  test("a refusal of the server is no broken line, and a refusal because of too many requests is waited out in silence", async ({
    context,
  }) => {
    await prefers(context, { language: "en" });
    const phone = await phoneIn(context, await serve(), "Refused status phone", false);
    const refuse = (status: number, code: string) =>
      phone.route("**/api/v1/mobile/status", (route) =>
        // stands in: a server whose kernel is away, and one that has answered this phone too often. Both have the form of the real refusal.
        route.fulfill({
          status,
          json: { v: API_VERSION, ok: false, error: { code, message: "not now", retry: "safe" } },
        }),
      );
    // Everything that the head of the page says about the line, also for a moment only: the next good answer would hide it.
    await phone.evaluate(() => {
      const said: string[] = [];
      Object.assign(window, { said });
      const look = () => said.push(document.querySelector("header .state")?.textContent ?? "");
      const head = document.querySelector("header");
      if (head === null) throw new Error("the page has a head");
      new MutationObserver(look).observe(head, {
        ...{ subtree: true, childList: true, characterData: true },
      });
    });
    await refuse(503, "ERR_UNAVAILABLE");
    await phone.getByRole("button", { name: "Status" }).click();
    await expect(block(phone, "Server")).toContainText(
      "This could not be read right now.",
      IN_TIME,
    );
    await expect(phone.locator("header .state")).toHaveText("Connected");
    await phone.unroute("**/api/v1/mobile/status");
    await expect(block(phone, "Server")).toContainText("It answers this phone", IN_TIME);
    await refuse(429, "ERR_TOO_MANY");
    const again = phone.waitForResponse(
      (one) => one.url().endsWith("/mobile/status") && one.status() === 429,
    );
    await again;
    await expect(block(phone, "Server")).toContainText("It answers this phone");
    await expect(phone.locator("header .state")).toHaveText("Connected");
    const said = await phone.evaluate(() => (window as unknown as { said: string[] }).said);
    expect(said.filter((one) => one !== "Connected")).toEqual([]);
    await phone.unrouteAll({ behavior: "ignoreErrors" });
    await phone.close();
  });

  test("the facts are the ones that the server gave, and not of another look", async ({
    context,
  }) => {
    await prefers(context, { language: "en" });
    const server = await serve();
    const phone = await phoneIn(context, server, "Honest phone", false);
    await phone.getByRole("button", { name: "Status" }).click();
    await expect(block(phone, "Messaging channel")).toContainText("Connected", IN_TIME);
    // The line breaks: what stands there is from before, and the page says so.
    await phone.route("**/api/v1/mobile/status", (route) => route.abort("failed"));
    await expect(block(phone, "Server")).toContainText(
      "The server does not answer. Whatever stands here is from before.",
      { timeout: 25_000 },
    );
    channel = async () => "off";
    await phone.unrouteAll({ behavior: "ignoreErrors" });
    await expect(block(phone, "Messaging channel")).toContainText("Switched off", {
      timeout: 25_000,
    });
    const asked = dataOf<PhoneStatus>(await (await Signed.signIn(server)).get("/mobile/status"));
    expect(asked.channel).toBe("off");
    await phone.close();
  });
});

test.describe("the switch of away mode on a phone", () => {
  let lab: Lab;
  const card = (phone: Page) =>
    phone
      .locator(".card")
      .filter({ has: phone.getByRole("heading", { name: /^(?:Away mode|Λειτουργία απουσίας)$/ }) });
  const says = () => lab.at.owner.call("kernel.away_mode_status", {});
  const opened = async (context: BrowserContext, name: string, acting = true) => {
    const { cert, key } = testCertificate();
    const home = { address: "127.0.0.1", port: 0, cert, key };
    const server = await lab.serve({ page: await readPage(PAGE_FOLDER), home });
    const phone = await phoneIn(context, server, name, acting);
    await phone.getByRole("button", { name: "Status" }).click();
    await expect(card(phone)).toContainText("Off", IN_TIME);
    return phone;
  };
  test.beforeAll(async () => {
    lab = Lab.in((await homeWithBattery()).at);
  });
  test.beforeEach(async ({ context }) => {
    await prefers(context, { language: "en" });
    await batteryOf(lab.at, 80);
    await lab.at.owner.call("kernel.away_mode_set", { until_utc: null });
  });
  test.afterAll(async () => {
    await closeServers();
    await lab.close();
  });

  test("turns it on with one press, and off after a question, with the keyboard too", async ({
    context,
  }) => {
    const phone = await opened(context, "Away phone");
    const box = card(phone);
    await expect(box).toContainText("It gives no right to anything");
    await isAccessible(phone);
    await box.getByRole("button", { name: "Turn it on for ten hours" }).click();
    await expect(box.getByRole("status")).toHaveText("Away mode is on.", IN_TIME);
    await expect(box).toContainText(/On, until \d/);
    expect((await says()).may_run).toEqual(["cron"]);

    const off = box.getByRole("button", { name: "Turn it off", exact: true });
    await off.focus();
    await phone.keyboard.press("Enter");
    // The question asks before anything ends, and what lies under the finger is the answer that changes nothing.
    await expect(box.getByRole("button", { name: "Leave it on" })).toBeFocused();
    await isAccessible(phone);
    await phone.keyboard.press("Enter");
    await expect(off).toBeFocused();
    expect((await says()).is_on).toBe(true);
    await off.click();
    await box.getByRole("button", { name: "Yes, turn it off" }).click();
    await expect(box.getByRole("status")).toHaveText("Away mode is off.", IN_TIME);
    await expect(box.getByRole("button", { name: "Turn it on for ten hours" })).toBeFocused();
    expect((await says()).is_on).toBe(false);
    await phone.close();
  });

  test("says why it did not begin, and what nobody knows after a line that broke", async ({
    context,
  }) => {
    await batteryOf(lab.at, 19);
    const phone = await opened(context, "Low phone");
    const box = card(phone);
    const on = box.getByRole("button", { name: "Turn it on for ten hours" });
    await on.click();
    await expect(box.getByRole("status")).toContainText("the battery has 19 %", IN_TIME);
    await batteryOf(lab.at, 80);
    // The computer has done it, and its answer is lost on the way.
    await phone.route("**/api/v1/mobile/away", async (route) => {
      await route.fetch();
      await route.abort();
    });
    await on.click();
    await expect(box.getByRole("status")).toContainText(
      "Nobody knows whether it was done",
      IN_TIME,
    );
    await expect(box).toContainText(/On, until \d/, IN_TIME);
    await phone.unrouteAll({ behavior: "ignoreErrors" });
    await phone.close();
  });

  test("is not there on a phone that only reads, which says where it is, and it fits 320 pixels in Greek", async ({
    context,
  }) => {
    const reader = await opened(context, "Reading phone", false);
    await expect(card(reader)).toContainText("This phone only reads.");
    await expect(card(reader).getByRole("button")).toHaveCount(0);
    await reader.close();
    const phone = await opened(context, "Narrow phone");
    await phone.setViewportSize({ width: 320, height: 640 });
    await phone.getByRole("button", { name: "Ελληνικά" }).click();
    await card(phone).getByRole("button", { name: "Άνοιξέ την για δέκα ώρες" }).click();
    await expect(card(phone).getByRole("status")).toHaveText(
      "Η λειτουργία απουσίας είναι ανοιχτή.",
      IN_TIME,
    );
    await card(phone).getByRole("button", { name: "Κλείσε την", exact: true }).click();
    await expect(card(phone)).toContainText("Ο υπολογιστής μπορεί τότε να κοιμηθεί.");
    await isAccessible(phone);
    await fitsIn(phone);
    await phone.close();
  });

  test("keeps the place of the keyboard, and its words never say something else than the state above them", async ({
    context,
  }) => {
    const phone = await opened(context, "Keys phone");
    const box = card(phone);
    const on = box.getByRole("button", { name: "Turn it on for ten hours" });
    await on.focus();
    await phone.keyboard.press("Enter");
    await expect(box.getByRole("status")).toHaveText("Away mode is on.", IN_TIME);
    await expect(box.getByRole("button", { name: "Turn it off", exact: true })).toBeFocused();
    // Somebody ends it at the computer. What the press has said is over then.
    await lab.at.owner.call("kernel.away_mode_set", { until_utc: null });
    await expect(on).toBeVisible(IN_TIME);
    await expect(box.getByRole("status")).toHaveText("");
    // The question was about a mode that is over, so it does not stand there by itself when another one begins.
    const later = { until_utc: new Date(Date.now() + 3_600_000).toISOString(), may_run: [] };
    await on.click();
    await box.getByRole("button", { name: "Turn it off", exact: true }).click(IN_TIME);
    await lab.at.owner.call("kernel.away_mode_set", { until_utc: null });
    await expect(on).toBeVisible(IN_TIME);
    await lab.at.owner.call("kernel.away_mode_set", later);
    await expect(box.getByRole("button", { name: "Turn it off", exact: true })).toBeVisible(
      IN_TIME,
    );
    // The person has chosen at the computer that nothing begins. The phone does not let anybody believe something else.
    await expect(box).toContainText("Your scheduled jobs wait meanwhile");
    await phone.close();
  });

  test("says that no job begins without the lasting program, and that the mode can end before its time then", async ({
    context,
  }) => {
    const phone = await opened(context, "Honest phone");
    const box = card(phone);
    await expect(box).toContainText("away mode can end before its time: daemon start");
    await box.getByRole("button", { name: "Turn it on for ten hours" }).click();
    await expect(box).toContainText(/On, until \d/, IN_TIME);
    await expect(box).toContainText("no scheduled job begins");
    await expect(box).not.toContainText("The computer is not kept awake");
    const lock = { locks: [{ kind: "resource" as const, name: "daemon" }], owner: "the-program" };
    await lab.at.system.call("guards.acquire_lock", { ...lock, wait_ms: 0 });
    try {
      await expect(box).not.toContainText("daemon start", IN_TIME);
    } finally {
      await lab.at.system.call("guards.release_lock", lock);
    }
    await phone.close();
  });

  test("fits 320 pixels with text at 200 percent in Greek, and no word of a button is torn", async ({
    context,
  }) => {
    const phone = await opened(context, "Large phone");
    await phone.setViewportSize({ width: 320, height: 640 });
    await phone.getByRole("button", { name: "Ελληνικά" }).click();
    await phone.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    const whole = async () => {
      await fitsIn(phone);
      expect(await smallControls(phone)).toEqual([]);
      const torn = await card(phone).evaluate((box) =>
        [...box.querySelectorAll("button")].flatMap((button) => {
          const node = button.firstChild as Text;
          return [...node.data.matchAll(/\S+/g)].flatMap((word) => {
            const range = document.createRange();
            range.setStart(node, word.index);
            range.setEnd(node, word.index + word[0].length);
            return range.getClientRects().length > 1 ? [word[0]] : [];
          });
        }),
      );
      expect(torn).toEqual([]);
      await isAccessible(phone);
    };
    await whole();
    await card(phone).getByRole("button", { name: "Άνοιξέ την για δέκα ώρες" }).click();
    await card(phone).getByRole("button", { name: "Κλείσε την", exact: true }).click(IN_TIME);
    await expect(card(phone).getByRole("button", { name: "Άφησέ την ανοιχτή" })).toBeFocused();
    await whole();
    await phone.close();
  });
});
