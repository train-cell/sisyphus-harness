/** The command `web` as a process of its own: what it shows, what it refuses, and how it ends (plan Appendix C, H1). */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { shortId } from "../../../packages/cli/src/runs.ts";
import { bash } from "../../../packages/cli/test/support/workshop.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, signIn, test } from "./support/pages.ts";
import { Stage } from "./support/stage.ts";

let stage: Stage;
test.beforeAll(async () => {
  stage = await Stage.open();
  await stage.shop.scene([says(text("Γεια."))]);
});
test.afterAll(() => stage.close());

/** A run that waits for an answer. */
async function asks(word: string): Promise<string> {
  await stage.shop.modelSays([bash(`echo ${word} >> a.txt`, "c1"), says(text("Έτοιμο."))]);
  const run = await stage.begins(`Πρόσθεσε τη λέξη ${word}`, "--check", "true");
  await stage.shop.questionCode();
  return run;
}

test.describe("the command web", () => {
  test("shows the code only in the terminal, and ends with Ctrl-C without anything left behind", async ({
    page,
  }) => {
    const run = await asks("κανέλα");
    const own = await stage.web("last");
    expect(own.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\//);
    expect(new URL(own.url).pathname).toBe(`/runs/${run}`);
    const code = own.code;
    expect(own.out).not.toContain(code);
    const addresses: string[] = [];
    page.on("request", (request) => addresses.push(request.url()));
    await signIn(page, own.url, code);
    await expect.poll(() => own.err).toContain("a browser has signed in");
    await expect(page.getByRole("article")).toBeVisible();
    const second = await own.anotherCode();
    expect(second).not.toBe(code);
    for (const address of addresses) expect(address).not.toContain(code);
    // The key of the session is where no script can read it.
    expect(await page.evaluate(() => [document.cookie, JSON.stringify(localStorage)])).toEqual([
      "",
      expect.not.stringContaining(code),
    ]);
    const pressed = own.err;
    expect(await own.stop()).toBe(0);
    expect(() => process.kill(own.pid, 0)).toThrow(/ESRCH/);
    // Whoever closes the page learns which work goes on without it.
    const last = own.err.slice(pressed.length);
    expect(last).toContain("the page is closed. These runs go on:");
    expect(last).toContain(shortId({ run_id: run }));
    expect(last).toContain("Πρόσθεσε τη λέξη κανέλα");
    await expect(page.getByText(/^The server does not answer/)).toBeVisible();
    await expect(page.getByText(/start it again: \S+ web$/)).toBeVisible();
    // The run does not hang on the page: its question still waits, and the terminal answers it.
    expect((await stage.shop.cli(["cancel", run])).exit).toBe(0);
  });

  test("shows only one project when one was named", async ({ page }) => {
    const run = await asks("δάφνη");
    const elsewhere = join(stage.shop.root, "..", "άλλο έργο");
    mkdirSync(elsewhere);
    const own = await stage.web("--project", elsewhere);
    await signIn(page, `${new URL(own.url).origin}/runs/${run}`, own.code);
    await expect(
      page.getByText("There is no such run here, or this page may not see it."),
    ).toBeVisible();
    await page.getByRole("link", { name: /First page/ }).click();
    await expect(page.getByText("Nothing waits for an answer.")).toBeVisible();
    expect((await stage.shop.cli(["cancel", run])).exit).toBe(0);
  });

  test("gives a program the address and nothing else, and shows no code where nobody reads it", async () => {
    const silent = await stage.webWith("--port", "0", "--json");
    expect(JSON.parse(silent.out)).toEqual({ url: silent.url });
    expect(silent.err).toContain("nobody can read a code here");
    expect(silent.code).toBe("");
    const pressed = silent.err;
    expect(await silent.stop()).toBe(0);
    expect(silent.err.slice(pressed.length)).not.toMatch(/code for the page/);
    expect(silent.err.slice(pressed.length)).toContain("the page is closed. No run is at work");

    const asked = await stage.webWith("--port", "0", "--json", "--print-code");
    expect(JSON.parse(asked.out)).toEqual({ url: asked.url });
    expect(asked.code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(asked.out).not.toContain(asked.code);
  });

  test("refuses a port that is taken, a wrong one, and a run that does not exist", async () => {
    const own = await stage.web();
    const { port } = new URL(own.url);
    const taken = await stage.shop.cli(["web", "--port", port]);
    expect(taken.exit).not.toBe(0);
    expect(taken.screen).toContain(`port ${port} is not free`);
    for (const words of [
      ["--port", "70000"],
      ["--port", "x"],
      ["run-that-is-not-there"],
      ["--project", "/Users/example/not-there"],
    ]) {
      const said = await stage.shop.cli(["web", ...words]);
      expect([words, said.exit]).not.toEqual([words, 0]);
      expect(said.screen).not.toMatch(/code for the page|page is open/);
    }
  });
});
