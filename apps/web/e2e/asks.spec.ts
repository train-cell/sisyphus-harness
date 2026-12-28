/**
 * A question of the model in the page and on the phone (plan §7.6, §14, H15 "Mobile"): it is answered with a press or in own words, the answer is a
 * message for the run, and it allows nothing. In the first part the kernel, the command and the run are real. stands in: the replay server, for
 * a real model, which would cost money.
 */
import type { Page } from "@playwright/test";
import { PAGE_FOLDER, readPage } from "../../../packages/bff/src/page.ts";
import { testCertificate } from "../../../packages/bff/test/support/home.ts";
import { Lab } from "../../../packages/bff/test/support/lab.ts";
import { closeServers } from "../../../packages/bff/test/support/web.ts";
import { Workshop } from "../../../packages/cli/test/support/workshop.ts";
import { args, call, calls, says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { phoneIn } from "./support/phone.ts";
import { Stage, type Web } from "./support/stage.ts";

const WHICH = { question: "Ποια βάση θέλεις;", choices: ["SQLite", "PostgreSQL"] };

test.describe("in the page", () => {
  let stage: Stage;
  let web: Web;
  test.beforeAll(async () => {
    const shop = await Workshop.open();
    stage = Stage.in(shop);
    await shop.scene([says(text("Έτοιμο."))]);
    expect((await shop.cli(["flags", "set", "tools.ask", "on"])).exit).toBe(0);
    web = await stage.web();
  });
  test.afterAll(() => stage.close());

  async function asked(page: Page) {
    const ask = calls(call("a1", "ask"), args(WHICH));
    const model = await stage.shop.modelSays([ask, says(text("Εντάξει."))]);
    const run = await stage.begins("Διάλεξε βάση", "--mode", "accept-edits");
    await signIn(page, `${new URL(web.url).origin}/runs/${run}`, await web.anotherCode());
    const line = page.getByRole("listitem").filter({ hasText: "The model asks you" });
    await expect(line.getByText(WHICH.question)).toBeVisible();
    const heard = () => JSON.stringify(model.player.requests[1]?.request.messages.at(-1) ?? null);
    return { line, heard };
  }

  test("a press on a choice is the answer, and the question stays without its buttons", async ({
    page,
  }) => {
    const { line, heard } = await asked(page);
    await isAccessible(page);
    await picture(page, "asks-wide-dark-en");
    await line.getByRole("button", { name: "PostgreSQL" }).click();
    await expect(page.getByText("Εντάξει.")).toBeVisible();
    expect(heard()).toContain("PostgreSQL");
    await expect(line.getByRole("button")).toHaveCount(0);
    await expect(line.getByText("SQLite")).toBeVisible();
  });

  test("own words go through the line below", async ({ page }) => {
    const { heard } = await asked(page);
    await page.getByRole("textbox", { name: "Tell the run something" }).fill("Όποια θες");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByText("Εντάξει.")).toBeVisible();
    expect(heard()).toContain("Όποια θες");
  });

  test("no answer is one too, and the run goes on", async ({ page }) => {
    const { line, heard } = await asked(page);
    await line.getByRole("button", { name: "No answer" }).click();
    await expect(page.getByText("Εντάξει.")).toBeVisible();
    expect(heard()).toContain("I give no answer to this question");
  });
});

test.describe("on a phone", () => {
  test.use({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 } });
  let lab: Lab;
  let server: Awaited<ReturnType<Lab["serve"]>>;
  const said: { readonly run_id: string; readonly text: string }[] = [];
  test.beforeAll(async () => {
    lab = await Lab.open();
    const { cert, key } = testCertificate();
    // stands in: the way of the command to a run that works. The first part of this file has the real one.
    const steer = async ({ run_id, text: words }: { run_id: string; text: string }) => {
      said.push({ run_id, text: words });
      return true;
    };
    const talk = { steer } as never;
    const project = { id: "demo", name: "demo", branch: async () => "main" };
    server = await lab.serve({
      page: await readPage(PAGE_FOLDER),
      ports: { ...lab.ports, project, talk },
      home: { address: "127.0.0.1", port: 0, cert, key },
    });
  });
  test.afterAll(async () => {
    await closeServers();
    await lab.close();
  });

  test("a phone that may act answers with a press, once, and hears when the run has gone on", async ({
    context,
  }) => {
    await prefers(context, { language: "en" });
    const worker = await lab.run("run-asks-acts");
    const phone = await phoneIn(context, server, "Phone");
    await phone.getByRole("button", { name: "Chat" }).click();
    await worker.event({ event_type: "status", payload: { phase: "asks", ...WHICH } });
    const line = phone.getByRole("listitem").filter({ hasText: "The model asks you" });
    await expect(line.getByText(WHICH.question)).toBeVisible();
    await expect(
      phone.getByText("The model asks you something in this conversation."),
    ).toBeAttached();
    await fitsIn(phone);
    await isAccessible(phone);
    await line.getByRole("button", { name: "SQLite" }).click();
    await expect(line.getByText("Sent. The run goes on with it.")).toBeVisible();
    await expect(line.getByRole("button", { name: "PostgreSQL" })).toBeDisabled();
    expect(said).toEqual([{ run_id: "run-asks-acts", text: "SQLite" }]);
    await worker.event({
      event_type: "status",
      payload: { phase: "asks_over", answer: "answered" },
    });
    const over = { turn: 1, call: 0, tool: "ask", ok: true };
    await worker.event({ event_type: "tool_result", payload: over });
    await expect(line.getByRole("button")).toHaveCount(0);
    await worker.ends();
  });

  test("a phone that only reads sees the question and no button for it", async ({ context }) => {
    await prefers(context, { language: "en" });
    const worker = await lab.run("run-asks-reads");
    await worker.event({ event_type: "status", payload: { phase: "asks", ...WHICH } });
    const phone = await phoneIn(context, server, "Reader", false);
    await phone.getByRole("button", { name: "Chat" }).click();
    const line = phone.getByRole("listitem").filter({ hasText: "The model asks you" });
    await expect(line.getByText("This phone only reads. Answer on the computer.")).toBeVisible();
    await expect(line.getByText("PostgreSQL")).toBeVisible();
    await expect(line.getByRole("button")).toHaveCount(0);
    await worker.ends();
  });
});
