/**
 * The channel to the owner's WhatsApp on its page (plan §13, Appendix C, H14 P4), with the real program: the switch, what has to be there first,
 * the pairing with the code that a camera reads, its stop, and the phone that takes it. stands in: the WhatsApp library with a server of this
 * computer, because only the owner may connect the real one. No phone is paired with WhatsApp, and nothing reaches it.
 */
import type { Locator, Page } from "@playwright/test";
import { codeOf } from "../../../packages/gateways/test/support/qr-code.ts";
import { installStandIn } from "../../../packages/gateways/test/support/standin-library.ts";
import { StandInServer } from "../../../packages/gateways/test/support/whatsapp-server.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { drawnIn } from "./support/qr-read.ts";
import { Stage, type Web } from "./support/stage.ts";

const SLOWLY = { timeout: 30_000 };
/** As long as a real one is, and with every sign that it has. */
const code = (name: string) =>
  `2@${name}${"aB3+/".repeat(12)}=,${"cD4".repeat(14)}=,${"eF5".repeat(14)}=`;

/** Whether the picture is the code of this text, square by square, with the light border that a camera needs. */
async function shows(drawn: Locator, text: string): Promise<boolean> {
  const { dark, side } = await drawnIn(drawn);
  const { size, dark: isDark } = codeOf(text);
  if (side !== size) return false;
  for (let row = 0; row < size; row += 1)
    for (let column = 0; column < size; column += 1)
      if (dark.has(`${row} ${column}`) !== isDark(row, column)) return false;
  return true;
}

test.describe("WhatsApp in the settings", () => {
  // Each step stands on the one before it, as for a person: off, on, the library, the pairing.
  test.describe.configure({ mode: "serial" });
  let stage: Stage;
  let web: Web;
  let server: StandInServer;
  test.beforeAll(async () => {
    stage = await Stage.open();
    await stage.shop.scene([says(text("Γεια."))]);
    server = await StandInServer.start();
    server.goOnline();
    web = await stage.web();
  });
  test.afterAll(async () => {
    await stage.close();
    await server.close();
  });
  const open = async (page: Page) => {
    await signIn(page, `${new URL(web.url).origin}/settings/channels`, await web.anotherCode());
    return page.getByRole("region", { name: "WhatsApp" });
  };

  test("the switch turns it on, and then the page says which program is missing and how to install it", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    const part = await open(page);
    await expect(part).toContainText("Nobody has looked, because WhatsApp is switched off");
    await part.getByRole("switch", { name: "Use WhatsApp" }).click();
    await expect(part.getByRole("switch", { name: "Use WhatsApp" })).toBeChecked();
    await expect(part).toContainText("On, and not paired with your phone yet");
    await expect(part).toContainText("To pair your phone, install the program first.");
    await expect(part.getByRole("button", { name: "Pair my phone" })).toHaveCount(0);
    await isAccessible(page);
    await fitsIn(page);
  });

  test("an account that is allowed to answer stands in the list of the devices with the phone that it still needs", async ({
    page,
    context,
  }) => {
    const allow = await stage.shop.cli(["gateway", "whatsapp", "allow-approvals"]);
    expect(allow.exit).toBe(0);
    await prefers(context, { language: "en" });
    await signIn(page, `${new URL(web.url).origin}/settings/devices`, await web.anotherCode());
    const row = page.getByRole("listitem").filter({ hasText: "WhatsApp account of the owner" });
    await expect(row).toContainText("no phone is paired with WhatsApp yet");
    await expect(row).not.toContainText("It can answer for you");
    await isAccessible(page);
  });

  test("a pairing begins after a yes, shows the newest code to the camera, and a stop leaves nothing", async ({
    page,
    context,
  }) => {
    installStandIn(stage.shop.at.home, server.url);
    await prefers(context, { language: "en" });
    const part = await open(page);
    await expect(part).toContainText("Installed (0.0.0-standin)");
    await part.getByRole("button", { name: "Pair my phone" }).click();
    const question = page.getByRole("dialog", { name: "Pair your phone with this computer?" });
    await expect(question).toContainText("It can read your messages from then on");
    await expect(question).toContainText("WhatsApp may restrict an account that uses one.");
    expect(server.connections).toBe(0);
    await question.getByRole("button", { name: "Pair it" }).click();
    await expect(part).toContainText("The code is on its way.");
    await expect.poll(() => server.connections, SLOWLY).toBe(1);
    const drawn = part.getByRole("img", { name: "The code that your phone reads" });
    server.showQr(code("first"));
    await expect(drawn).toBeVisible(SLOWLY);
    expect(await shows(drawn, code("first"))).toBe(true);
    server.showQr(code("second"));
    await expect.poll(() => shows(drawn, code("second")), SLOWLY).toBe(true);
    await isAccessible(page);
    await fitsIn(page);
    await picture(page, "whatsapp-code");
    await part.getByRole("button", { name: "Stop the pairing" }).click();
    await expect(part).toContainText("The pairing was stopped. Nothing is left of it.");
    await expect(drawn).toHaveCount(0);
  });

  test("a phone that takes the code is paired, and the page says it in Greek, with the way back", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "el", theme: "light" });
    await page.setViewportSize({ width: 390, height: 844 });
    const part = await open(page);
    await part.getByRole("button", { name: "Σύνδεσε το τηλέφωνό μου" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Σύνδεσέ το" }).click();
    await expect.poll(() => server.connections, SLOWLY).toBe(2);
    server.showQr(code("third"));
    const drawn = part.getByRole("img", { name: "Ο κωδικός που διαβάζει το τηλέφωνό σου" });
    await expect(drawn).toBeVisible(SLOWLY);
    await fitsIn(page);
    server.acceptPairing();
    await expect(part).toContainText("Το τηλέφωνό σου συνδέθηκε.", SLOWLY);
    await expect(drawn).toHaveCount(0);
    await expect(part).toContainText("gateway whatsapp remove");
    await expect(part.getByRole("button", { name: "Σύνδεσε το τηλέφωνό μου" })).toHaveCount(0);
    await isAccessible(page);
    await fitsIn(page);

    await page.goto(`${new URL(web.url).origin}/settings/devices`);
    await expect(page.getByText("Μπορεί να απαντά για σένα")).toBeVisible();
    await expect(page.getByText("δεν έχει συνδεθεί ακόμη τηλέφωνο")).toHaveCount(0);
  });
});
