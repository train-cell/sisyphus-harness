/**
 * A tool that a person asks for on /learn/gaps (plan §10.7, H3; Appendix C `POST /evolve/grow`): from the row of what was missing to the page of
 * the change that waits for a yes. The runs, the engine, the kit and the sandbox are real; only the model is played.
 */
import {
  candidatesOf,
  growing,
  measuredModel,
  missed,
  observed,
  packText,
} from "../../../packages/cli/test/grow/played.ts";
import { untilNobodyAsks } from "../../../packages/cli/test/support/cut-off.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

/** A whole pack is made: the kit asks it each wrong input in the sandbox. */
const LONG = { timeout: 200_000 };
let stage: Stage;
let web: Web;
test.beforeAll(async () => {
  stage = await Stage.open();
  const { shop } = stage;
  shop.limits({ trials: { max_per_cluster: 20, cooldown_hours: 24, max_per_day: 20 } });
  await shop.scene([says(text("Γεια."))]);
  await growing(shop);
  await missed(shop, "count_lines", ["count the lines", "count the lines of a letter"]);
  observed(shop);
  await measuredModel(shop);
  web = await stage.web();
});
test.afterAll(() => stage.close());

const pageUrl = () => `${new URL(web.url).origin}/learn/gaps`;

test("a row becomes a tool that waits, step by step, and leads to the page where the yes is said", async ({
  page,
  context,
}) => {
  test.slow();
  await prefers(context, { language: "en" });
  await signIn(page, pageUrl(), await web.anotherCode());
  await stage.shop.modelSays([says(text(packText()))]);
  await page.getByRole("button", { name: "Ask for this tool" }).click();
  const field = page.getByRole("textbox", { name: "What is missing" });
  await expect(field).toHaveValue("count lines");
  await expect(field).toBeFocused();
  await picture(page, "learn-grow-asked", true);
  await page.getByRole("button", { name: "Make it" }).click();
  const question = page.getByRole("dialog", { name: "Ask your model for a new tool?" });
  await expect(question).toContainText("It is made for: count lines");
  expect(await candidatesOf(stage.shop)).toEqual([]);
  await question.getByRole("button", { name: "Yes, begin" }).click();
  const work = page.getByRole("region", { name: "Make a tool for it" });
  await expect(work.getByRole("status").first()).toContainText("It is being made");
  await expect(work).toContainText("count lines");
  await expect(work.getByRole("status").first()).toContainText("The tool is there and waits", LONG);
  await expect(work.getByRole("list", { name: "What was done so far" })).toContainText("asking");
  await fitsIn(page);
  await isAccessible(page);
  await picture(page, "learn-grow-made", true);

  const [made] = await candidatesOf(stage.shop);
  await work.getByRole("link", { name: "Look at the change" }).click();
  await expect(page).toHaveURL(new RegExp(`/learn/change/${made?.candidate.candidate_id}$`));
  await expect(page.getByRole("main")).toContainText("count_lines");
});

test("in Greek on a narrow window it can be stopped, and nothing is made", async ({
  page,
  context,
}) => {
  await prefers(context, { language: "el" });
  await page.setViewportSize({ width: 320, height: 700 });
  await signIn(page, pageUrl(), await web.anotherCode());
  await stage.shop.modelSays([says(text("Ποτέ.", 1))], { sleep: untilNobodyAsks });
  const before = await candidatesOf(stage.shop);
  await page.getByRole("textbox", { name: "Τι λείπει" }).fill("μέτρησε τις σφραγίδες");
  await page.getByRole("button", { name: "Φτιάξ' το" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Ναι, ξεκίνα" }).click();
  const work = page.getByRole("region", { name: "Φτιάξε ένα εργαλείο γι' αυτό" });
  await expect(work.getByRole("list", { name: "Τι έγινε ως τώρα" })).toContainText(
    "replay-model",
    LONG,
  );
  await fitsIn(page);
  await isAccessible(page);
  await picture(page, "learn-grow-works-320-el", true);
  await work.getByRole("button", { name: "Σταμάτα" }).click();
  await expect(work.getByRole("status").first()).toContainText("Σταμάτησε", LONG);
  expect(await candidatesOf(stage.shop)).toHaveLength(before.length);
  // The field is there again.
  await expect(page.getByRole("textbox", { name: "Τι λείπει" })).toBeVisible();
});
