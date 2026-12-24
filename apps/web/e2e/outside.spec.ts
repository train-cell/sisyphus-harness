/**
 * A program of somebody else starts only with the yes of a person at a terminal (plan §8.6). The page can say no to it, but not yes: a script can
 * read a code of `web --print-code` and press the button. stands in: the program itself, because no test may start a real one.
 */
import {
  allow,
  CHECK,
  GIVEN,
  OURS,
  onBranch,
  verdict,
  willDo,
  withOutsiders,
} from "../../../packages/cli/test/support/stand-ins.ts";
import { expect, signIn, test } from "./support/pages.ts";
import { Stage } from "./support/stage.ts";

let stage: Stage;
test.beforeAll(async () => {
  stage = Stage.in((await withOutsiders()).shop);
});
test.afterAll(() => stage.close());

test("the page cannot allow the start of a program of somebody else, and says who can", async ({
  page,
}) => {
  const { shop } = stage;
  await shop.scene([...OURS, verdict()]);
  willDo(shop, "mkdir -p one; echo καλό > one/x.txt");
  const running = shop.cli(["run", "Δύο φάκελοι", ...GIVEN, ...CHECK, "--wait-minutes", "2"]);
  const code = await shop.questionCode();
  const { questions } = await shop.at.owner.call("trust.approval_list", {});
  const run = questions[0]?.approval.run_id;
  const web = await stage.web();
  await signIn(page, `${new URL(web.url).origin}/runs/${run}`, web.code);
  await page.getByRole("button", { name: "Allow once" }).click();
  await expect(page.getByRole("alert")).toContainText("at a terminal");
  await expect(page.getByRole("alert")).toContainText(code);
  // Nothing was allowed: the question waits, and a person answers it where they can.
  const still = await shop.at.owner.call("trust.approval_list", {});
  expect(still.questions.map(({ short_code }) => short_code)).toEqual([code]);
  expect((await allow(shop, code)).exit).toBe(0);
  const ran = await running;
  expect(ran.exit, ran.screen).toBe(0);
  expect(onBranch(shop, "one/x.txt")).toBe("καλό\n");
});
