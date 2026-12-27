/**
 * The status of the computer on a phone (plan H15 "Mobile"), read only: each fact in words with its sign, a number that nobody measured said
 * so, and a part that cannot be read said for itself alone. The kernel, its calendar, its away mode and its switches are real.
 */
import type { Page } from "@playwright/test";
import { PAGE_FOLDER, readPage } from "../../../packages/bff/src/page.ts";
import { API_VERSION, type PhoneStatus } from "../../../packages/bff/src/wire.ts";
import { testCertificate } from "../../../packages/bff/test/support/home.ts";
import { Lab } from "../../../packages/bff/test/support/lab.ts";
import { closeServers, dataOf, Browser as Signed } from "../../../packages/bff/test/support/web.ts";
import { proposeJobOf, saveJobOf } from "../../../packages/cli/src/work/jobs.ts";
import { SystemClock } from "../../../packages/cron/src/index.ts";
import { expect, isAccessible, prefers, test } from "./support/pages.ts";
import { phoneIn } from "./support/phone.ts";

const IN_TIME = { timeout: 20_000 };
type Site = NonNullable<Lab["ports"]["site"]>;

test.use({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 } });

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

  test("every part says how it is in words, with a sign, and there is nothing to press", async ({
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
