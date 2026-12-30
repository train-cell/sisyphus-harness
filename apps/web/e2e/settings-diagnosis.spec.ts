/** The diagnosis (plan §14, H13) through the real command, kernel and doctor. The page reads and changes nothing: no request of it
 * writes, and every check the doctor gives is listed with its state in words. */
import type { CodeFileWhy, DoctorFine, DoctorLacks, NetworkWhy } from "@harness/bff/wire";
import { BRAND } from "@harness/protocol";
import type { Page } from "@playwright/test";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

const at_once = { runs: 71, sandboxes: 72, test_jobs: 73, cron_jobs: 74 };
const commands = ["first typed --so", "second typed --so"];
const [place, above, part] = ["/a place/of it", "/a place", "skill.of-somebody"];
const level = { level: 1, held_by: ["exact_edit", "repair"] };
const known = { models: 81, providers: 82 };
const proxy = { proxy: "proxy.example:3128", has_certificates: true };

/** The values of every sentence. A new sentence of the doctor does not compile without a line here. */
const FINE_SAMPLES: DoctorFine = {
  "node.ok": { version: "26.1.2" },
  "git.ok": { version: "2.50.1" },
  "kernel.first_run": { version: "kernel 0.7.9" },
  "kernel.answers": { version: "0.7.9", protocol: "4.5", own: "4.6" },
  "sandbox.works": { program: "/usr/bin/a-wall" },
  "programs.ok": null,
  "home.first_run": { place },
  "home.private": { place },
  "space.ok": { gb: "917" },
  "measured.ok": { at_once, days: 12 },
  "switches.off_first": null,
  "switches.on_off": { changes: true, parts: false },
  "own_parts.none": null,
  "own_parts.in_order": null,
  "network.password": proxy,
  "network.proxy": { ...proxy, takes_names: true },
  "network.certificates": null,
  "models.chosen": { ...known, model: "far/of-them" },
  "ability.no_model": null,
  "ability.not_looked": { commands },
  "ability.measured": { ...level, reason: "measured" },
  "keys.none_needed": null,
  "keys.stored": { keys: 83 },
};
const LACKS_SAMPLES: DoctorLacks = {
  "node.too_old": { version: "18.0.1" },
  "git.missing": null,
  "git.late": { seconds: 91 },
  "kernel.not_built": { commands },
  "kernel.late": { seconds: 92 },
  "kernel.not_start": { place },
  "kernel.older": { commands, version: "0.6.1" },
  "sandbox.none": { system: "a-system" },
  "sandbox.late": { seconds: 93 },
  "sandbox.not_working": { program: "bwrap", system: "linux" },
  "programs.hidden": { commands, programs: ["pnpm", "cargo"] },
  "home.only_reads": { part: "state", place },
  "home.closed": { part: "", place, commands },
  "home.not_folder": { place },
  "home.no_place": { place, above },
  "home.above_closed": { place, above, commands },
  "home.open_to_others": { place, commands },
  "space.low": { gb: "3" },
  "measured.none": { at_once: null, commands },
  "measured.damaged": { at_once, commands },
  "measured.old_system": { at_once, commands },
  "measured.other_computer": { at_once, commands },
  "measured.clock": { at_once, commands },
  "measured.old": { at_once, commands, days: 200 },
  "switches.fault": { fault: "not_json" },
  "own_parts.missing": { part, others: 84, commands },
  "own_parts.kept": { part, others: 0, commands },
  "own_parts.trouble": { part, others: 85, commands, detail: "what the kernel has said" },
  "code.wrong": { why: { kind: "wrong_word", word: "argv", server: 88 } },
  "code.folder": { why: { kind: "others_change", whose: "config_folder" } },
  "servers.npx": { servers: ["rain", "notes"], programs: ["npx", "npm"], option: "--prefix=/" },
  "network.wrong": { why: null, detail: "it cannot be read" },
  "network.key": { commands },
  "network.environment": { variables: ["HTTPS_PROXY", "ALL_PROXY"] },
  "models.none_chosen": { ...known, commands },
  "models.none": { commands },
  "models.no_server": { commands },
  "models.server_answers": {
    servers: [
      { port: 7101, models: 86, needs_key: false },
      { port: 7102, models: 0, needs_key: true },
    ],
    commands,
  },
  "ability.unmeasured": { commands },
  "ability.level": { ...level, reason: "too_old", commands },
  "tokens.worth_it": { times: 87, commands },
  "keys.none_stored": { commands },
  "keys.missing": { keys: [{ name: "a-key", provider: "far" }], commands },
};
/** Every reason for which a settings file does not count, each one once more under its sentence. */
const CODE_WHYS: readonly CodeFileWhy[] = [
  ...(["config_link", "link", "folder", "no_file", "closed", "no_utf8", "no_json"] as const).map(
    (kind) => ({ kind }),
  ),
  { kind: "foreign", whose: "app_folder" },
  { kind: "others_change", whose: "file" },
  { kind: "too_long", kib: 64 },
  { kind: "no_object", server: 89 },
  { kind: "unknown_word", word: "a-strange-word", server: null },
];
const NETWORK_WHYS: readonly NetworkWhy[] = [
  ...(["names", "user_and_key", "user", "key_name", "proxy", "certificates"] as const).map(
    (kind) => ({ kind }),
  ),
  ...(["missing", "others_change", "too_large", "none"] as const).map((one) => ({
    kind: `certificates_${one}` as const,
  })),
  { kind: "unknown_word", word: "a-strange-word" },
];
const SAMPLES: readonly (readonly [string, object | null])[] = [
  ...Object.entries({ ...FINE_SAMPLES, ...LACKS_SAMPLES }),
  ...CODE_WHYS.map((why) => ["code.wrong", { why }] as const),
  ...NETWORK_WHYS.map((why) => ["network.wrong", { why }] as const),
];

/** What has to stand in a sentence. A name of a list, such as a reason, and a zero stand there in words. */
function leavesOf(value: unknown): readonly string[] {
  if (typeof value !== "object" || value === null)
    return typeof value === "boolean" || value === null || value === 0 || value === ""
      ? []
      : [`${value}`];
  return Object.entries(value).flatMap(([name, one]) =>
    ["reason", "held_by", "fault", "kind", "whose"].includes(name) || one === "linux"
      ? []
      : leavesOf(one),
  );
}

/** Waits until the page has its data, not the loading words of the frame: a picture of the loading state proves nothing. */
async function settled(page: Page): Promise<void> {
  await expect(page.getByText(/^(?:Loading…|Φορτώνει…)$/)).toHaveCount(0);
}

test.describe("the diagnosis", () => {
  let stage: Stage;
  let web: Web;

  test.beforeAll(async () => {
    stage = await Stage.open();
    await stage.shop.scene([says(text("Γεια."))]);
    web = await stage.web();
  });
  test.afterAll(() => stage.close());

  const open = async (page: Page) => {
    await signIn(page, `${new URL(web.url).origin}/settings/diagnosis`, await web.anotherCode());
  };

  test("lists each check of the doctor with its state in words", async ({ page, context }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    const checks = page.getByRole("main").getByRole("listitem");
    await expect(checks.first()).toBeVisible();
    expect(await checks.count()).toBeGreaterThan(5);
    // The name and the state are two elements of one item, so their text runs together: the state word is found inside it.
    for (const check of await checks.all()) await expect(check).toContainText(/OK|Limited|Missing/);
    await expect(page.getByRole("main").getByText("Node.js", { exact: true })).toBeVisible();
  });

  test("changes nothing: the page sends no write, and reads again on request", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    // Listens only once the page has its data: the sign-in of the test is a write of its own, and is not the page's.
    const writes: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/api/v1/") && request.method() !== "GET")
        writes.push(`${request.method()} ${request.url()}`);
    });
    const again = page.waitForResponse((answer) => answer.url().includes("/api/v1/doctor"));
    await page.getByRole("button", { name: "Read again" }).click();
    expect((await again).status()).toBe(200);
    expect(writes).toEqual([]);
  });

  test("in Greek nothing of the doctor is left in English, and its values stand in the Greek sentences", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "el" });
    await open(page);
    await settled(page);
    const main = page.getByRole("main");
    const of = (name: string) => main.getByRole("listitem").filter({ hasText: name });
    await expect(of("Node.js")).toContainText(
      `Η έκδοση ${process.versions.node} είναι αρκετά νέα.`,
    );
    await expect(of("Φάκελος του harness")).toContainText(
      `Το ${stage.shop.at.home} είναι μόνο για σένα.`,
    );
    await expect(of("Τα δικά του κομμάτια")).toContainText("Είναι σε τάξη.");
    // The next step is Greek, and what one types stands below it as one types it.
    const room = of("Τι αντέχει ο υπολογιστής");
    await expect(room).toContainText("Μέτρησέ τον με αυτή την εντολή.");
    await expect(room.locator("code")).toHaveText(`${BRAND.command} bench hardware`);
    await expect(main.locator('[lang="en"]')).toHaveCount(0);
  });

  test("every sentence that the doctor can say has its Greek words, with every value in them", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "el" });
    // What the page cannot say in Greek: the message of an error, and a sentence of a doctor that is newer than the page.
    const strange = ["node.failed", "later.on"].map((key) => [key, null] as const);
    const all = [...SAMPLES, ...strange].map(([key, values], at) => ({ key, values, at }));
    await page.route(/\/api\/v1\/doctor$/, (route) =>
      route.fulfill({
        json: {
          ok: true,
          data: {
            is_ready: false,
            checks: all.map(({ key, values, at }) => ({
              ...{
                id: `${at}`,
                name: `row ${at}`,
                state: "limited",
                says: `English of ${key}`,
                key,
              },
              ...(key in FINE_SAMPLES ? {} : { next: `next of ${key}`, next_key: `${key}.next` }),
              ...(values === null ? {} : { values }),
            })),
          },
        },
      }),
    );
    await open(page);
    const rowOf = (at: number) =>
      page.getByRole("listitem").filter({ has: page.getByText(`row ${at}`, { exact: true }) });
    await expect(rowOf(all.length - 1)).toBeVisible();
    const wrong: string[] = [];
    for (const { key, values, at } of all.slice(0, SAMPLES.length)) {
      const row = rowOf(at);
      const said = (await row.innerText()).replaceAll("\u00a0", " ");
      const detail = values !== null && "detail" in values ? 1 : 0;
      if ((await row.locator('[lang="en"]').count()) !== detail) wrong.push(`${key}: English`);
      if (/undefined|null|\[object|=>|English of|next of/.test(said)) wrong.push(`${key}: ${said}`);
      for (const value of leavesOf(values))
        if (!said.includes(value)) wrong.push(`${key}: without ${value}`);
    }
    expect(wrong).toEqual([]);
    const [failed, later] = [rowOf(SAMPLES.length), rowOf(SAMPLES.length + 1)];
    await expect(failed.locator('[lang="en"]')).toHaveText("English of node.failed");
    await expect(failed).toContainText("Αυτός ο έλεγχος δεν τελείωσε.");
    await expect(later.locator('[lang="en"]')).toHaveText([
      "English of later.on",
      "next of later.on",
    ]);
  });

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
        await open(page);
        await settled(page);
        await expect(
          page.getByRole("heading", { level: 1, name: /^(?:Diagnosis|Διάγνωση)$/ }),
        ).toBeVisible();
        await isAccessible(page);
        await fitsIn(page);
        await picture(page, `settings-diagnosis-${size}-${theme}-${language}`, true);
      });
});
