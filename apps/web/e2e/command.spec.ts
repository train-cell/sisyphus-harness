/** The command `web` as a process of its own: what it shows, what it refuses, and how it ends (plan Appendix C, H1). */
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Lab, type Worker } from "../../../packages/bff/test/support/lab.ts";
import { shortId } from "../../../packages/cli/src/runs.ts";
import { bash, writes } from "../../../packages/cli/test/support/workshop.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, isAccessible, signIn, test } from "./support/pages.ts";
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

/** Programs of git that compare a file of this project, by what they were started with. */
const gits = () =>
  execFileSync("ps", ["-axo", "args="], { encoding: "utf8" })
    .split("\n")
    .filter((line) => line.includes("--no-index") && line.includes(stage.shop.root));

test.describe("the command web", () => {
  test("shows the changes of a run that has left a pipe behind, and leaves no git behind", async ({
    page,
  }) => {
    await stage.shop.modelSays([
      writes("pipe.txt", "x\n", "c1"),
      bash("rm pipe.txt && mkfifo pipe.txt && ln -s pipe.txt link.txt", "c2"),
      says(text("Έτοιμο.")),
    ]);
    const run = await stage.begins("Γράψε", "--mode", "accept-edits", "--check", "true");
    await stage.shop.cli(["approve", await stage.shop.questionCode(), "--yes"]);
    const own = await stage.web();
    await signIn(page, `${new URL(own.url).origin}/runs/${run}`, own.code);
    await expect(page.getByText(/^Done/).first()).toBeVisible();
    const changes = page.getByRole("tabpanel");
    for (const name of ["pipe.txt", "link.txt"])
      await expect(changes.getByRole("group").filter({ hasText: name })).toContainText(
        "it is no plain file",
      );
    expect(await own.stop()).toBe(0);
    expect(gits()).toEqual([]);
    for (const name of ["pipe.txt", "link.txt"]) rmSync(stage.shop.inProject(name));
  });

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
    // Whoever closes the page learns which work has not ended.
    const last = own.err.slice(pressed.length);
    expect(last).toContain("the page is closed. These runs have not ended:");
    expect(last).toContain(shortId({ run_id: run }));
    expect(last).toContain("Πρόσθεσε τη λέξη κανέλα");
    await expect(
      page.getByText(/^The server does not answer\. The page tries again/),
    ).toBeVisible();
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
    await expect(page.getByText("This is not here, or this page may not see it.")).toBeVisible();
    await page.getByRole("link", { name: /First page/ }).click();
    await expect(page.getByText("Nothing waits for an answer.")).toBeVisible();
    expect((await stage.shop.cli(["cancel", run])).exit).toBe(0);
  });

  test("says at a run of its project that a question was changed and cannot be answered here", async ({
    page,
  }) => {
    const run = await asks("θυμάρι");
    const own = await stage.web("--project", stage.shop.root);
    await signIn(page, `${new URL(own.url).origin}/runs/${run}`, own.code);
    await expect(page.getByRole("article")).toContainText("echo θυμάρι");
    // The record of the question is changed while the person looks at it.
    Lab.in(stage.shop.at).ledger(
      "UPDATE sealed_approvals SET record_json = json_set(record_json, '$.summary', ?)",
      "harmless",
    );
    await expect(page.getByRole("alert")).toContainText(
      "A question was changed after it was asked. It cannot be answered here",
    );
    await expect(page.getByRole("article")).toHaveCount(0);
    await isAccessible(page);
    expect((await stage.shop.cli(["cancel", run])).exit).toBe(0);
  });

  test("names the open run of its project at the end, however many others are open", async () => {
    const run = await asks("ρίγανη");
    const lab = Lab.in(stage.shop.at);
    const others: Worker[] = [];
    for (let at = 0; at < 51; at += 1) {
      const other = await lab.run(`run-x-${at}`);
      other.leaves();
      others.push(other);
    }
    const own = await stage.web("--project", stage.shop.root);
    const pressed = own.err.length;
    expect(await own.stop()).toBe(0);
    const last = own.err.slice(pressed);
    expect(last).toContain(shortId({ run_id: run }));
    expect(last).not.toContain("run-x-");
    for (const other of others) await other.ends();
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
    expect(silent.err.slice(pressed.length)).toContain(
      "the page is closed. Every run of yours has ended",
    );

    // With --print-code the program that asked gets the first code in its answer (the desktop shell, M7.7).
    const asked = await stage.webWith("--port", "0", "--json", "--print-code");
    expect(JSON.parse(asked.out)).toEqual({ url: asked.url, code: asked.code });
    expect(asked.code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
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
