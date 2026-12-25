/** Many windows at once, and a server that takes a request and never answers it (plan C, H13). */
import type { SocketRequest } from "@harness/bff/wire";
import type { Page } from "@playwright/test";
import { Lab } from "../../../packages/bff/test/support/lab.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, isAccessible, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

let stage: Stage;
let lab: Lab;
let web: Web;
test.beforeAll(async () => {
  stage = await Stage.open();
  await stage.shop.scene([says(text("Γεια."))]);
  lab = Lab.in(stage.shop.at);
  web = await stage.web();
});
test.afterAll(() => stage.close());

const origin = () => new URL(web.url).origin;
const allow = (page: Page) => page.getByRole("button", { name: "Allow once" });
const live = (page: Page) => page.getByText(/^Live/);
const review = (run_id: string) => stage.shop.at.owner.call("run.review", { run_id });
const stops = async (page: Page) => {
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Stop the run" }).click();
};

/** A page with a clock that a test can move on, at a run with a question. */
async function asked(page: Page, run: string): Promise<void> {
  await lab.run(run);
  await lab.question(run, `git push origin ${run}`);
  await page.clock.install();
  await signIn(page, `${origin()}/runs/${run}`, await web.anotherCode());
  await expect(live(page)).toBeVisible();
}

test.describe("many windows", () => {
  test("at a run that goes on can all be read, answered and stopped", async ({ page, context }) => {
    await lab.run("run-many");
    await lab.question("run-many", "git push origin main");
    await signIn(page, `${origin()}/runs/run-many`, await web.anotherCode());
    const pages = [page];
    // A browser keeps only six requests to one server open at a time, for all of its windows together.
    for (let at = 2; at <= 9; at += 1) {
      const one = await context.newPage();
      await one.goto(`${origin()}/runs/run-many`);
      pages.push(one);
    }
    for (const one of pages) await expect(live(one)).toBeVisible();
    await allow(page).click();
    await expect(page.getByText("Allowed once.")).toBeVisible();
    await stops(pages.at(-1) ?? page);
    for (const one of pages) await expect(one.getByText(/^Stopped/).first()).toBeVisible();
    const { run, approvals } = await review("run-many");
    expect([run.state, approvals.answers.map(({ status }) => status)]).toEqual([
      "cancelled",
      ["approved"],
    ]);
  });

  test("are told when they are too many, and that the server lives", async ({ page }) => {
    await lab.run("run-full");
    let isFull = true;
    await page.routeWebSocket("**/ws/v1/stream", (socket) => {
      if (!isFull) {
        socket.connectToServer();
        return;
      }
      const error = { code: "ERR_TOO_MANY_STREAMS", message: "too many", retry: "safe" };
      socket.onMessage(() =>
        socket.send(JSON.stringify({ type: "failure", run_id: "run-full", error })),
      );
    });
    await signIn(page, `${origin()}/runs/run-full`, await web.anotherCode());
    await expect(page.getByText(/^Too many windows of this page are open/)).toBeVisible();
    await expect(page.getByText(/^The server does not answer/)).toHaveCount(0);
    await isAccessible(page);
    isFull = false;
    await expect(live(page)).toBeVisible();
  });
});

test.describe("a server that never answers", () => {
  test("leaves a yes uncertain, and never allowed or refused", async ({ page }) => {
    await asked(page, "run-silent-yes");
    await page.route("**/approve", () => undefined, { times: 1 });
    await allow(page).click();
    await expect(page.getByRole("button", { name: "Allowing…" })).toBeVisible();
    await page.route("**/api/v1/runs/run-silent-yes", (route) => route.abort());
    await page.clock.fastForward(31_000);
    await expect(page.getByRole("alert")).toContainText("nobody knows yet");
    await expect(page.getByText(/^(?:Allowed once|Your answer was refused)/)).toHaveCount(0);
    await page.unroute("**/api/v1/runs/run-silent-yes");
    await page.getByRole("button", { name: "Look at how it stands" }).click();
    await expect(page.getByRole("alert")).toHaveText(/^Your answer has not arrived/);
    expect((await review("run-silent-yes")).approvals.answers).toEqual([]);
  });

  test("leaves a stop uncertain", async ({ page }) => {
    await asked(page, "run-silent-stop");
    await page.route("**/cancel", () => undefined);
    await stops(page);
    await expect(page.getByRole("button", { name: "Stopping…" })).toBeVisible();
    await page.clock.fastForward(31_000);
    await expect(page.getByRole("dialog").getByRole("status")).toHaveText(/^No answer came/);
    await expect(page.getByRole("main").getByText(/^Stopped/)).toHaveCount(0);
  });

  test("leaves the beginning of a run uncertain, and the same task begins once", async ({
    page,
  }) => {
    const numbers: string[] = [];
    await page.route("**/api/v1/runs", (route) => {
      numbers.push((route.request().postDataJSON() as { command_id: string }).command_id);
    });
    await page.clock.install();
    await signIn(page, origin(), await web.anotherCode());
    await page.getByRole("textbox", { name: "Task" }).fill("Κάτι");
    const begin = page.getByRole("button", { name: "Begin", exact: true });
    await begin.click();
    await page.clock.fastForward(61_000);
    await expect(page.getByText(/Nobody knows yet whether the run has begun/)).toBeVisible();
    await isAccessible(page);
    await begin.click();
    await expect.poll(() => numbers.length).toBe(2);
    expect(new Set(numbers).size).toBe(1);
  });

  test("is left by a page that follows a run, which comes back by itself", async ({ page }) => {
    const worker = await lab.run("run-dead-line");
    const asks: SocketRequest[] = [];
    await page.routeWebSocket("**/ws/v1/stream", (socket) => {
      const server = socket.connectToServer();
      socket.onMessage((message) => {
        asks.push(JSON.parse(String(message)) as SocketRequest);
        server.send(message);
      });
      // The first connection goes dead without an end, as after a computer has slept.
      const isFirst = asks.length === 0;
      server.onMessage((message) => {
        if (!isFirst || !String(message).includes("read 2.txt")) socket.send(message);
      });
    });
    await page.clock.install();
    await signIn(page, `${origin()}/runs/run-dead-line`, await web.anotherCode());
    await expect(live(page)).toBeVisible();
    const reads = (call: number) =>
      worker.event({
        event_type: "tool_start",
        payload: { turn: 1, call, tool: "read", summary: `read ${call}.txt` },
      });
    await reads(1);
    await expect(page.getByText("read 1.txt")).toBeVisible();
    await reads(2);
    await page.clock.fastForward(41_000);
    await expect(page.getByText("read 2.txt")).toBeVisible();
    expect(asks).toEqual([
      { type: "follow", run_id: "run-dead-line", after: 0 },
      { type: "follow", run_id: "run-dead-line", after: 1 },
    ]);
  });
});
