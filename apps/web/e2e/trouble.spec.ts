/** What the page does when something goes wrong on the way: it says so, it loses nothing, and it never claims an answer (plan C, H13). */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { DecisionBody, RunView } from "@harness/bff/wire";
import type { Page } from "@playwright/test";
import { Lab, type Worker } from "../../../packages/bff/test/support/lab.ts";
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
const card = (page: Page) => page.getByRole("article");
const allow = (page: Page) => card(page).getByRole("button", { name: "Allow once" });
const live = (page: Page) => page.getByText(/^Live/);
const entries = (page: Page) => page.getByText(/^read \d+\.txt$/).allTextContents();
const names = (length: number) => Array.from({ length }, (_, at) => `read ${at + 1}.txt`);

/** A run with a question, and the page at it. */
async function asked(page: Page, run: string): Promise<Worker> {
  const worker = await lab.run(run);
  await lab.question(run, `git push origin ${run}`);
  await signIn(page, `${origin()}/runs/${run}`, await web.anotherCode());
  await expect(card(page)).toContainText(`git push origin ${run}`);
  return worker;
}
async function reads(worker: Worker, first: number, last: number): Promise<void> {
  for (let call = first; call <= last; call += 1) {
    const payload = { turn: 1, call, tool: "read", summary: `read ${call}.txt` };
    await worker.event({ event_type: "tool_start", payload });
  }
}
/** The answer that the kernel has kept. */
const kept = async (run: string) =>
  (await stage.shop.at.owner.call("run.review", { run_id: run })).approvals.answers.map(
    ({ status, surface }) => [status, surface],
  );

test.describe("an answer", () => {
  test("to something that has changed meanwhile is not taken, and the page shows how it is now", async ({
    page,
  }) => {
    const worker = await asked(page, "run-stale");
    await page.route(
      "**/approve",
      async (route) => {
        const body = route.request().postDataJSON() as DecisionBody;
        await route.continue({ postData: { ...body, payload_sha256: "0".repeat(64) } });
      },
      { times: 1 },
    );
    await allow(page).click();
    await expect(page.getByRole("alert")).toHaveText(/^The question has changed/);
    expect(await kept("run-stale")).toEqual([]);
    await isAccessible(page);
    await allow(page).click();
    await expect(page.getByText("Allowed once.")).toBeVisible();
    expect(await kept("run-stale")).toEqual([["approved", "studio"]]);
    await worker.ends();
  });

  test("that has arrived counts, also when the word about it was lost", async ({ page }) => {
    const worker = await asked(page, "run-word-lost");
    let isGone = true;
    // The server takes the answer, and then nothing comes back from it for a while.
    await page.route("**/approve", async (route) => {
      await route.fetch();
      await route.abort();
    });
    await page.route("**/api/v1/runs/run-word-lost", (route) =>
      isGone ? route.abort() : route.continue(),
    );
    await allow(page).click();
    await expect(page.getByRole("alert")).toContainText("nobody knows yet");
    await expect(page.getByText(/^Allowed once/)).toHaveCount(0);
    await expect(allow(page)).toBeDisabled();
    await isAccessible(page);
    isGone = false;
    await page.getByRole("button", { name: "Look at how it stands" }).click();
    await expect(page.getByText("Allowed once.")).toBeVisible();
    expect(await kept("run-word-lost")).toEqual([["approved", "studio"]]);
    await worker.ends();
  });

  test("that has never arrived can be given again, and has the same number", async ({ page }) => {
    const worker = await asked(page, "run-never-arrived");
    const numbers: string[] = [];
    await page.route("**/approve", async (route) => {
      numbers.push((route.request().postDataJSON() as DecisionBody).command_id);
      await (numbers.length === 1 ? route.abort() : route.continue());
    });
    await allow(page).click();
    await expect(page.getByRole("alert")).toHaveText(/^Your answer has not arrived/);
    expect(await kept("run-never-arrived")).toEqual([]);
    await allow(page).click();
    await expect(page.getByText("Allowed once.")).toBeVisible();
    expect(numbers).toHaveLength(2);
    expect(new Set(numbers).size).toBe(1);
    await worker.ends();
  });

  test("is not possible after the time of the question", async ({ page }) => {
    const until = new Date(Date.now() + 9_000).toISOString();
    await page.route("**/api/v1/runs/run-late", async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as { data: RunView };
      const { approvals } = body.data;
      const questions = approvals.questions.map((one) => ({ ...one, expires_at_utc: until }));
      await route.fulfill({
        response,
        json: { ...body, data: { ...body.data, approvals: { ...approvals, questions } } },
      });
    });
    const worker = await asked(page, "run-late");
    await expect(allow(page)).toBeEnabled();
    await expect(page.getByRole("alert")).toHaveText(/^The question was too old/);
    await expect(allow(page)).toBeDisabled();
    await expect(card(page).getByRole("button", { name: "Do not allow" })).toBeDisabled();
    await worker.ends();
  });
});

test.describe("a connection", () => {
  test("that breaks again and again while the page reads leaves nothing out and nothing twice", async ({
    page,
  }) => {
    const worker = await lab.run("run-broken");
    await reads(worker, 1, 40);
    await worker.ends();
    const marks: number[] = [];
    // The first three connections break after a few events.
    await page.routeWebSocket("**/ws/v1/stream", (socket) => {
      const server = socket.connectToServer();
      const isGood = marks.length >= 3;
      let left = 9;
      socket.onMessage((message) => {
        marks.push((JSON.parse(String(message)) as { after: number }).after);
        server.send(message);
      });
      server.onMessage((message) => {
        if (isGood || left > 0) socket.send(message);
        left -= 1;
        if (!isGood && left === 0) void socket.close();
      });
    });
    await signIn(page, `${origin()}/runs/run-broken`, await web.anotherCode());
    await expect(page.getByText("Complete", { exact: true })).toBeVisible();
    expect(await entries(page)).toEqual(names(40));
    expect(marks).toHaveLength(4);
    expect(marks).toEqual(marks.toSorted((a, b) => a - b));
    expect(new Set(marks).size).toBe(4);
  });

  test("that is not there when the run is opened is tried again by itself", async ({ page }) => {
    const worker = await lab.run("run-later");
    await reads(worker, 1, 2);
    let isGone = true;
    for (const path of ["**/api/v1/runs/run-later**", "**/auth/ws-ticket"])
      await page.route(path, (route) => (isGone ? route.abort() : route.continue()));
    await signIn(page, `${origin()}/runs/run-later`, await web.anotherCode());
    await expect(page.getByRole("alert")).toBeVisible();
    await expect(page.getByText(/start it again: \S+ web$/)).toBeVisible();
    await isAccessible(page);
    isGone = false;
    await expect(live(page)).toBeVisible();
    expect(await entries(page)).toEqual(names(2));
    await worker.ends();
  });

  test("to a server that was started again goes on after a new code", async ({ page }) => {
    const own = await stage.web();
    /** After which event the page asks, each time that it follows. */
    const marks: number[] = [];
    page.on("websocket", (socket) =>
      socket.on("framesent", ({ payload }) => {
        marks.push((JSON.parse(String(payload)) as { after: number }).after);
      }),
    );
    const worker = await lab.run("run-server");
    await reads(worker, 1, 3);
    const address = `${new URL(own.url).origin}/runs/run-server`;
    await signIn(page, address, own.code);
    await expect(live(page)).toBeVisible();
    await own.stop();
    // The line about the connection. A part of the page that was read just now says for itself that it has no answer.
    await expect(
      page.getByText(/^The server does not answer\. The page tries again/),
    ).toBeVisible();
    await isAccessible(page);
    await reads(worker, 4, 6);
    const next = await stage.web("--port", new URL(own.url).port);
    // Another server knows none of the old sessions.
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Sign in");
    await page.getByRole("textbox").fill(next.code);
    await page.keyboard.press("Enter");
    await expect(live(page)).toBeVisible();
    expect(await entries(page)).toEqual(names(6));
    // A loss of power can end a server too, and then the numbers after the last event are given a second time (decision 0002).
    expect(marks).toEqual([0, 0]);
    await worker.ends();
    await next.stop();
  });

  test("shows the end of a session, and signing out in one window ends the others", async ({
    page,
    context,
  }) => {
    const worker = await asked(page, "run-signed-out");
    const other = await context.newPage();
    await other.goto(origin());
    await other.getByRole("button", { name: "Sign out" }).click();
    await expect(other.getByRole("heading", { level: 1 })).toHaveText("Sign in");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Sign in");
    // Nothing of the run is left for the next person.
    expect(await page.locator("body").textContent()).not.toContain("git push");
    expect(await context.cookies()).toEqual([]);
    await worker.ends();
  });
});

test.describe("the way in", () => {
  test("names a wrong code, a used one and too many tries", async ({ page }) => {
    const field = page.getByRole("textbox");
    const alert = page.getByRole("alert");
    const tries = async (code: string) => {
      await field.fill(code);
      await page.keyboard.press("Enter");
    };
    await page.goto(origin());
    await tries("");
    await expect(alert).toHaveText("Type the code first.");
    const code = await web.anotherCode();
    await tries("AAAA-AAAA");
    await expect(alert).toHaveText(/^This code is not right/);
    await expect(field).toBeFocused();
    await expect(field).toHaveValue("");
    await isAccessible(page);
    for (let at = 0; at < 4; at += 1) {
      await tries(`BBBB-BBB${at + 2}`);
      await expect(field).toHaveValue(at < 3 ? "" : /./);
    }
    await expect(alert).toHaveText(/^Too many tries/);
    // The right one is worth nothing any more.
    await tries(code);
    await expect(alert).toHaveText(/^This code is not right/);
    const next = await web.anotherCode();
    // Small letters and no line, as somebody types it.
    await tries(next.toLowerCase().replace("-", " "));
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  });

  test("is closed to a page of somebody else, also with a session in the same browser", async ({
    page,
    context,
    complaints,
  }) => {
    const worker = await asked(page, "run-others");
    const evil = createServer((_, response) => {
      response.setHeader("content-type", "text/html");
      response.end(`<title>other</title><iframe src="${origin()}/"></iframe>`);
    });
    await new Promise<void>((done) => evil.listen(0, "127.0.0.1", done));
    try {
      const theirs = await context.newPage();
      await theirs.goto(`http://127.0.0.1:${(evil.address() as AddressInfo).port}/`);
      const { questions } = await stage.shop.at.owner.call("trust.approval_list", {});
      const [question] = questions;
      const tried = await theirs.evaluate(
        async ({ api, id, body }) => {
          const ask = async (path: string, options: RequestInit) => {
            try {
              const signal = AbortSignal.timeout(5_000);
              const answer = await fetch(api + path, {
                credentials: "include",
                signal,
                ...options,
              });
              return `${answer.type} ${answer.status}`;
            } catch (error) {
              return (error as Error).name;
            }
          };
          const socket = new WebSocket(`${api.replace("http", "ws")}/ws/v1/stream`);
          const opened = new Promise((done) => {
            socket.onopen = () => done("open");
            socket.onerror = () => done("refused");
          });
          return [
            await ask("/api/v1/runs/run-others", {}),
            await ask("/api/v1/runs/run-others", { mode: "no-cors" }),
            await ask(`/api/v1/approvals/${id}/approve`, { method: "POST", mode: "no-cors", body }),
            await opened,
          ];
        },
        {
          api: origin(),
          id: question?.approval.approval_id ?? "",
          body: JSON.stringify({
            command_id: "00000000-0000-4000-8000-000000000001",
            expected_revision: question?.approval.decision_revision,
            payload_sha256: question?.approval.payload_sha256,
          }),
        },
      );
      expect(tried).toEqual(["TypeError", "TypeError", "TypeError", "refused"]);
      expect(await kept("run-others")).toEqual([]);
      // The browser shows its own words in the place of the page.
      expect(theirs.frames()[1]?.url()).toMatch(/^chrome-error:/);
      // The browser says what it has refused, and says nothing else.
      expect(complaints.length).toBeGreaterThan(0);
      for (const one of complaints.splice(0)) expect(one).toMatch(/frame|CORS|403/i);
    } finally {
      evil.closeAllConnections();
      evil.close();
    }
    await worker.ends();
  });

  test("runs no code that somebody has put into the page", async ({ page, complaints }) => {
    await page.goto(origin());
    const result = await page.evaluate(() => {
      const script = document.createElement("script");
      const tried: string[] = [];
      for (const way of [
        () => {
          script.textContent = "window.hacked = 1";
          document.body.append(script);
        },
        () => {
          document.body.innerHTML = "<img src=x onerror='window.hacked = 2'>";
        },
        () => {
          const other = document.createElement("script");
          other.src = "data:text/javascript,window.hacked = 3";
          document.body.append(other);
        },
      ])
        try {
          way();
          tried.push("done");
        } catch (error) {
          tried.push((error as Error).name);
        }
      return { tried, hacked: (window as unknown as { hacked?: number }).hacked };
    });
    expect(result.hacked).toBeUndefined();
    expect(result.tried).toEqual(["TypeError", "TypeError", "TypeError"]);
    expect(complaints.splice(0).join("\n")).toMatch(/TrustedScript/);
  });
});

test.describe("a kernel", () => {
  // The last one, because the connection of the tests ends with the first kernel.
  test("that has crashed comes back, and the page goes on where it was", async ({ page }) => {
    const worker = await lab.run("run-crash");
    await reads(worker, 1, 5);
    await signIn(page, `${origin()}/runs/run-crash`, await web.anotherCode());
    await expect(live(page)).toBeVisible();
    expect(await entries(page)).toEqual(names(5));
    const seen: string[] = [];
    await page.exposeFunction("sees", (text: string) => seen.push(text));
    await page.evaluate(() => {
      const told = () => {
        const text = document.querySelector("main")?.textContent ?? "";
        if (/kernel does not answer/.test(text))
          (window as unknown as { sees: (text: string) => void }).sees("lost");
      };
      new MutationObserver(told).observe(document.body, { subtree: true, childList: true });
    });
    await lab.crash();
    // The server starts another one by itself, as every command does.
    await expect.poll(() => seen.length).toBeGreaterThan(0);
    await expect(page.getByText(/^The kernel does not answer/)).toHaveCount(0);
    await expect(live(page)).toBeVisible();
    expect(await entries(page)).toEqual(names(5));
    expect((await stage.shop.cli(["cancel", "run-crash"])).exit).toBe(0);
    await expect(page.getByText("Complete", { exact: true })).toBeVisible();
    expect(await entries(page)).toEqual(names(5));
  });
});
