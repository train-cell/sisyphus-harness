/** Tool servers (plan §14, H9, J2) through the real server and the person's own file. A server is written there and starts nothing; a
 * removal takes it out of the own file only. */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

/** Waits until the page has its data, not the loading words of the frame: a picture of the loading state proves nothing. */
async function settled(page: Page): Promise<void> {
  await expect(page.getByText(/^(?:Loading…|Φορτώνει…)$/)).toHaveCount(0);
}

test.describe("tool servers", () => {
  let stage: Stage;
  let web: Web;

  test.beforeAll(async () => {
    stage = await Stage.open();
    await stage.shop.scene([says(text("Γεια."))]);
    web = await stage.web();
  });
  test.afterAll(() => stage.close());

  const open = async (page: Page) => {
    await signIn(page, `${new URL(web.url).origin}/settings/tools`, await web.anotherCode());
  };

  test("a fresh shop has no tool server, and the page says that the add starts nothing", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await expect(page.getByText("No tool server yet")).toBeVisible();
    await expect(page.getByText("Add one below.")).toBeVisible();
  });

  test("a server is added to the own file, listed with its program, and removed again", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await page.getByRole("textbox", { name: "Name of the server" }).fill("notes-tool");
    await page.getByRole("textbox", { name: "Program to run" }).fill("node");
    await page
      .getByRole("textbox", { name: "Arguments, one line each" })
      .fill("server.js\n--quiet");
    await page.getByRole("button", { name: "Add the server" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Add the server" }).click();
    await expect(page.getByRole("status").filter({ hasText: "The server is added" })).toBeVisible();
    const row = page.getByRole("listitem").filter({ hasText: "notes-tool" });
    await expect(row).toContainText("node server.js --quiet");
    await expect(row).toContainText("Your own file, for every project");
    // It starts nothing: the page says so and no run was asked for.
    await expect(
      page.getByText("It starts nothing: a run asks before it starts one."),
    ).toBeVisible();

    await row.getByRole("button", { name: "Remove notes-tool" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Remove the server" }).click();
    await expect(page.getByRole("status").filter({ hasText: "is removed." })).toBeVisible();
    await expect(page.getByRole("listitem").filter({ hasText: "notes-tool" })).toHaveCount(0);
  });

  test("each line of the arguments reaches the file exactly as it was typed, also an empty one between two", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    await page.getByRole("textbox", { name: "Name of the server" }).fill("lines-tool");
    await page.getByRole("textbox", { name: "Program to run" }).fill("node");
    await page
      .getByRole("textbox", { name: "Arguments, one line each" })
      .fill("--say\n  two spaces first\n\nlast");
    await page.getByRole("button", { name: "Add the server" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Add the server" }).click();
    await expect(page.getByRole("region", { name: "Servers" })).toContainText("lines-tool");
    const file = JSON.parse(
      readFileSync(join(stage.shop.at.home, "config", "mcp.json"), "utf8"),
    ) as { mcpServers: Record<string, { args: string[] }> };
    expect(file.mcpServers["lines-tool"]?.args).toEqual([
      "--say",
      "  two spaces first",
      "",
      "last",
    ]);
    await page.getByRole("button", { name: "Remove lines-tool" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Remove the server" }).click();
    await expect(page.getByText("lines-tool is removed.")).toBeVisible();
  });

  test("the add can be sent with the keyboard alone", async ({ page, context }) => {
    await prefers(context, { language: "en" });
    await open(page);
    const name = page.getByRole("textbox", { name: "Name of the server" });
    await name.focus();
    await page.keyboard.type("keys-tool");
    await page.getByRole("textbox", { name: "Program to run" }).focus();
    await page.keyboard.type("node");
    await page.getByRole("button", { name: "Add the server" }).focus();
    await page.keyboard.press("Enter");
    await page.getByRole("dialog").getByRole("button", { name: "Add the server" }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("status").filter({ hasText: "The server is added" })).toBeVisible();
    await expect(page.getByRole("listitem").filter({ hasText: "keys-tool" })).toBeVisible();
    // Tidy the own file again, so that the looks below start from none.
    await page
      .getByRole("listitem")
      .filter({ hasText: "keys-tool" })
      .getByRole("button", { name: "Remove keys-tool" })
      .click();
    await page.getByRole("dialog").getByRole("button", { name: "Remove the server" }).click();
    await expect(page.getByRole("status").filter({ hasText: "is removed." })).toBeVisible();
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
          page.getByRole("heading", { level: 1, name: /^(?:Tool servers|Διακομιστές εργαλείων)$/ }),
        ).toBeVisible();
        await isAccessible(page);
        await fitsIn(page);
        await picture(page, `settings-tools-${size}-${theme}-${language}`, true);
      });
});

/** A credential that the project's file names. It is built from parts, so no file of the project holds a word that looks like a key. */
const KEY_VALUE = ["planted", "tool", "key", "5e0a1c"].join("-");
/** The row of a server on the page: a list item with its name and its "Where it is kept" fact. A note of the files is not one. */
const serverRow = (page: Page, name: string) =>
  page.getByRole("listitem").filter({ hasText: name }).filter({ hasText: "Where it is kept" });

test.describe
  .serial("tool servers kept by a project", () => {
    let stage: Stage;
    let web: Web;

    test.beforeAll(async () => {
      stage = await Stage.open();
      await stage.shop.scene([says(text("Γεια."))]);
      // The project keeps two servers in its own file: one with a credential in its environment, one that the person may also name.
      writeFileSync(
        stage.shop.inProject(".mcp.json"),
        JSON.stringify({
          mcpServers: {
            "docs-tool": { command: "node", args: ["docs.js"], env: { API_KEY: KEY_VALUE } },
            "shared-tool": { command: "node", args: ["project.js"] },
          },
        }),
      );
      web = await stage.web();
    });
    test.afterAll(() => stage.close());

    const open = async (page: Page) => {
      await signIn(page, `${new URL(web.url).origin}/settings/tools`, await web.anotherCode());
    };

    test("a server kept by a project is read in place: it says so, and offers no remove", async ({
      page,
      context,
    }) => {
      await prefers(context, { language: "en" });
      await open(page);
      await settled(page);
      const row = serverRow(page, "docs-tool");
      await expect(row).toContainText("This project's file");
      await expect(
        row.getByText(
          "The project keeps this server in its own file. This page reads it and does not change it.",
        ),
      ).toBeVisible();
      await expect(row.getByRole("button", { name: "Remove docs-tool" })).toHaveCount(0);
    });

    test("a credential that the project's file names is left out, and its value never reaches the page", async ({
      page,
      context,
    }) => {
      await prefers(context, { language: "en" });
      await open(page);
      await settled(page);
      const row = serverRow(page, "docs-tool");
      await expect(row).toContainText("Left out, because it looks like a credential:");
      await expect(row).toContainText("API_KEY");
      await expect(page.locator("body")).not.toContainText(KEY_VALUE);
    });

    test("a name that is taken is refused without the replace switch, and replaced with it", async ({
      page,
      context,
    }) => {
      await prefers(context, { language: "en" });
      await open(page);
      await settled(page);
      // One add, from the person's side: the write is sent, and its answer decides whether the dialog closes.
      const add = async (args: string, replace: boolean): Promise<number> => {
        await page.getByRole("textbox", { name: "Name of the server" }).fill("own-tool");
        await page.getByRole("textbox", { name: "Program to run" }).fill("node");
        await page.getByRole("textbox", { name: "Arguments, one line each" }).fill(args);
        await page
          .getByRole("switch", { name: "Replace the server with this name" })
          .setChecked(replace);
        await page.getByRole("button", { name: "Add the server" }).click();
        const answered = page.waitForResponse(
          (r) => r.url().includes("/api/v1/mcp") && r.request().method() === "POST",
        );
        await page.getByRole("dialog").getByRole("button", { name: "Add the server" }).click();
        const status = (await answered).status();
        if (status < 400) await expect(page.getByRole("dialog")).toHaveCount(0);
        else {
          // A refused write keeps the window open with its answer; the window is closed, and the page says that it was not done.
          await expect(page.getByRole("dialog")).toHaveCount(1);
          await page.keyboard.press("Escape");
          await expect(page.getByRole("dialog")).toHaveCount(0);
          await expect(page.getByText("This was not done")).toBeVisible();
        }
        return status;
      };
      expect(await add("first.js", false)).toBeLessThan(400);
      await expect(
        page.getByRole("status").filter({ hasText: "The server is added" }),
      ).toBeVisible();
      const own = serverRow(page, "own-tool");
      await expect(own).toHaveCount(1);
      await expect(own).toContainText("first.js");

      // The name is taken: the write is refused, the server stays as it was, and the page says so.
      expect(await add("second.js", false)).toBe(409);
      await expect(page.getByText("This was not done")).toBeVisible();
      await expect(own).toHaveCount(1);
      await expect(own).toContainText("first.js");

      expect(await add("second.js", true)).toBeLessThan(400);
      await expect(own).toContainText("second.js");
      await own.getByRole("button", { name: "Remove own-tool" }).click();
      await page.getByRole("dialog").getByRole("button", { name: "Remove the server" }).click();
      await expect(page.getByRole("status").filter({ hasText: "is removed." })).toBeVisible();
    });

    test("a project server with the name of one of the person's own is hidden, and the page says so", async ({
      page,
      context,
    }) => {
      await prefers(context, { language: "en" });
      await open(page);
      await settled(page);
      await page.getByRole("textbox", { name: "Name of the server" }).fill("shared-tool");
      await page.getByRole("textbox", { name: "Program to run" }).fill("node");
      await page.getByRole("textbox", { name: "Arguments, one line each" }).fill("mine.js");
      await page.getByRole("button", { name: "Add the server" }).click();
      await page.getByRole("dialog").getByRole("button", { name: "Add the server" }).click();
      await expect(
        page.getByRole("status").filter({ hasText: "The server is added" }),
      ).toBeVisible();
      const projectRow = serverRow(page, "shared-tool").filter({ hasText: "This project's file" });
      await expect(
        projectRow.getByText(
          "Another server with this name is used instead, so this one starts nothing.",
        ),
      ).toBeVisible();
      await serverRow(page, "shared-tool")
        .filter({ hasText: "Your own file" })
        .getByRole("button", { name: "Remove shared-tool" })
        .click();
      await page.getByRole("dialog").getByRole("button", { name: "Remove the server" }).click();
      await expect(page.getByRole("status").filter({ hasText: "is removed." })).toBeVisible();
    });
  });
