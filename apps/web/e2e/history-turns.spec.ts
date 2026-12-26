/**
 * The turns of one run in the History (plan H13 "Turn inspector", §14): the turns at the side, one turn in the middle, what the model
 * had in it, its hooks, its compaction, what changed from the turn before, and who did it and why. The run is real; only the model is
 * played. A turn that the kernel did not keep says so, and is never shown as 0.
 */
import type { Page } from "@playwright/test";
import { bash } from "../../../packages/cli/test/support/workshop.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import {
  expect,
  fitsIn,
  isAccessible,
  picture,
  prefers,
  signIn,
  tabTo,
  test,
} from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

let stage: Stage;
let web: Web;
let run = "";

test.beforeAll(async () => {
  stage = await Stage.open();
  // Two turns: the first one calls a tool, the second one answers.
  await stage.shop.scene([bash("echo ένα", "c1"), says(text("Γεια σου."))]);
  run = await stage.begins("Πες γεια με μια εντολή", "--mode", "accept-edits");
  const { system } = stage.shop.at;
  await expect
    .poll(async () => (await system.call("run.get", { run_id: run })).state)
    .toBe("succeeded");
  web = await stage.web();
});
test.afterAll(() => stage.close());

const origin = () => new URL(web.url).origin;
const turnUrl = (hash = "") => `${origin()}/history/run/${run}${hash}`;
const turnHeading = (page: Page, number: number) =>
  page
    .getByRole("main")
    .getByRole("heading", { level: 2, name: new RegExp(`^(?:Turn|Γύρος) ${number}\\b`) });

test.describe("a turn of a run", () => {
  test("is listed with the other turns, and shows what the model had in it", async ({ page }) => {
    await signIn(page, turnUrl(), await web.anotherCode());
    const main = page.getByRole("main");
    await expect(
      main.getByRole("heading", { level: 1, name: /Turns of a run|Γύροι της εκτέλεσης/ }),
    ).toBeVisible();
    await expect(main.getByRole("link", { name: /^(?:Turn|Γύρος) 1$/ })).toBeVisible();
    await expect(main.getByRole("link", { name: /^(?:Turn|Γύρος) 2$/ })).toBeVisible();
    await expect(
      main.getByRole("table", { name: /Tokens by part|Τι είχε το μοντέλο/ }),
    ).toBeVisible();
    await expect(main.getByRole("row", { name: /System|Σύστημα/ })).toBeVisible();
    await expect(
      main.getByText(/Looking at a turn changes nothing|Η προβολή ενός γύρου/).first(),
    ).toBeVisible();
  });

  test("is kept in the address: a reload keeps it, and the change from the turn before is shown", async ({
    page,
  }) => {
    await signIn(page, turnUrl("#turn=2"), await web.anotherCode());
    await expect(page).toHaveURL(/#turn=2$/);
    await expect(turnHeading(page, 2)).toBeVisible();
    await page.reload();
    await expect(turnHeading(page, 2)).toBeVisible();
    await expect(
      page
        .getByRole("main")
        .getByText(/Compared with turn 1|Σε σύγκριση με τον γύρο 1/)
        .first(),
    ).toBeVisible();
  });

  test("the first turn of a run has nothing before it in that run, and says so", async ({
    page,
  }) => {
    await signIn(page, turnUrl("#turn=1"), await web.anotherCode());
    await expect(turnHeading(page, 1)).toBeVisible();
    await expect(
      page
        .getByRole("main")
        .getByText(/first turn of this run|πρώτος γύρος αυτής της εκτέλεσης/)
        .first(),
    ).toBeVisible();
  });

  test("a turn that was not kept says so, and no part is shown as 0", async ({ page }) => {
    // Stands in: the kernel keeps every snapshot of a real run; this answer is the one of a snapshot that is gone.
    await page.route("**/api/v1/sessions/*/snapshots/*", (route) =>
      route.fulfill({
        status: 404,
        json: {
          v: 1,
          ok: false,
          error: { code: "ERR_NOT_FOUND", message: "no such turn", retry: false },
        },
      }),
    );
    await signIn(page, turnUrl("#turn=2"), await web.anotherCode());
    const main = page.getByRole("main");
    await expect(
      main
        .getByText(/Nothing was kept of this turn|Δεν κρατήθηκε τίποτα από αυτόν τον γύρο/)
        .first(),
    ).toBeVisible();
    await expect(main.getByRole("cell", { name: "0", exact: true })).toHaveCount(0);
  });
});

const SIZES = [
  { width: 320, theme: "dark", language: "en" },
  { width: 390, theme: "light", language: "el" },
  { width: 768, theme: "light", language: "en" },
  { width: 1440, theme: "dark", language: "el" },
] as const;

test("the turn fits and is accessible at every size", async ({ browser }) => {
  for (const { width, theme, language } of SIZES) {
    const context = await browser.newContext();
    await prefers(context, { theme, language });
    const page = await context.newPage();
    await page.setViewportSize({ width, height: 900 });
    await signIn(page, turnUrl("#turn=2"), await web.anotherCode());
    await expect(turnHeading(page, 2)).toBeVisible();
    await fitsIn(page);
    await isAccessible(page);
    await picture(page, `history-turn-${width}-${theme}-${language}`, true);
    await context.close();
  }
});

test.describe("the four actions of a run", () => {
  test("each has its own name, and each says what it does not do", async ({ page }) => {
    await signIn(page, turnUrl("#turn=2"), await web.anotherCode());
    const main = page.getByRole("main");
    for (const name of [
      /^Look at$|^Κοίτα$/,
      /^Replay the recording$|^Ξαναπαίξε την καταγραφή$/,
      /^Fork from this turn$|^Διακλάδωσε από αυτόν τον γύρο$/,
      /^Run again$|^Τρέξ' το ξανά$/,
    ]) {
      await expect(main.getByRole("heading", { level: 3, name })).toBeVisible();
    }
    await expect(
      main
        .getByText(/changes nothing, and nothing runs|Δεν αλλάζει τίποτα και δεν τρέχει τίποτα/i)
        .first(),
    ).toBeVisible();
    await expect(
      main.getByText(
        /Nothing is sent and nothing changes|Δεν στέλνεται τίποτα και δεν αλλάζει τίποτα/,
      ),
    ).toBeVisible();
    await expect(
      main.getByText(/This run does not change|Αυτή η εκτέλεση δεν αλλάζει/),
    ).toBeVisible();
  });

  test("replay plays the recording in its order, says Recording, and sends no request that changes anything", async ({
    page,
  }) => {
    await signIn(page, turnUrl("#turn=2"), await web.anotherCode());
    const main = page.getByRole("main");
    await expect(main.getByRole("heading", { level: 2, name: /^(?:Turn|Γύρος) 2$/ })).toBeVisible();
    // Only the requests from here on count: signing in is a request of its own.
    const sent: string[] = [];
    page.on("request", (request) => {
      if (request.method() !== "GET") sent.push(`${request.method()} ${request.url()}`);
    });
    await main
      .getByRole("button", { name: /^Replay the recording$|^Ξαναπαίξε την καταγραφή$/ })
      .click();
    await expect(main.getByText(/^(?:Recording|Καταγραφή):/)).toBeVisible();
    await expect(
      main.getByRole("button", { name: /^Stop the replay$|^Σταμάτα την αναπαραγωγή$/ }),
    ).toBeVisible();
    await expect(
      main.getByRole("button", { name: /^Replay the recording$|^Ξαναπαίξε την καταγραφή$/ }),
    ).toBeVisible();
    await expect(
      main
        .getByRole("list", { name: /^Replay the recording$|^Ξαναπαίξε την καταγραφή$/ })
        .locator("li")
        .first(),
    ).toBeVisible();
    expect(sent).toEqual([]);
  });

  test("run again asks first: nothing is sent before the question is answered yes", async ({
    page,
  }) => {
    await signIn(page, turnUrl("#turn=2"), await web.anotherCode());
    const sent: string[] = [];
    page.on("request", (request) => {
      if (request.method() !== "GET") sent.push(`${request.method()} ${request.url()}`);
    });
    await page
      .getByRole("main")
      .getByRole("button", { name: /^Run again…$|^Τρέξ' το ξανά…$/ })
      .click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect(
      page
        .getByRole("dialog")
        .getByText(
          /A model may answer differently this time|Ένα μοντέλο μπορεί να απαντήσει αλλιώς/,
        ),
    ).toBeVisible();
    await expect(
      page.getByRole("dialog").getByText(/costs money or time|Κοστίζει χρήματα ή χρόνο/),
    ).toBeVisible();
    await picture(page, "again-question-1440-dark-en");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    // The page asks for a ticket to follow the run when it connects; only a new run counts here.
    expect(sent.filter((line) => /^POST \S*\/api\/v1\/runs$/.test(line))).toEqual([]);
  });
});

test.describe("the fork from a turn", () => {
  test("says what the fork does not have above the button, and makes the new conversation when it is said yes", async ({
    page,
  }) => {
    await signIn(page, turnUrl("#turn=2"), await web.anotherCode());
    const main = page.getByRole("main");
    const list = main.getByRole("list", {
      name: /^What the fork does not have$|^Τι δεν έχει η διακλάδωση$/,
    });
    await expect(list).toBeVisible();
    await expect(
      list.getByText(/tool versions were not kept|εκδόσεις των εργαλείων δεν κρατήθηκαν/i),
    ).toBeVisible();
    const button = main.getByRole("button", {
      name: /^Fork from this turn…$|^Διακλάδωσε από αυτόν τον γύρο…$/,
    });
    await expect(button).toBeVisible();
    const [listBox, buttonBox] = [await list.boundingBox(), await button.boundingBox()];
    expect(listBox !== null && buttonBox !== null && listBox.y < buttonBox.y).toBe(true);
    await button.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText(/its own budget|δικό της όριο κόστους/)).toBeVisible();
    await dialog
      .getByRole("button", { name: /^Make the new conversation$|^Φτιάξε τη νέα συνομιλία$/ })
      .click();
    await expect(
      page.getByText(/^The new conversation is made|^Η νέα συνομιλία φτιάχτηκε/),
    ).toBeVisible();
  });

  test("the next task of the fork begins in a copy of its own, in the new conversation", async ({
    page,
  }) => {
    const { system } = stage.shop.at;
    const original = (await system.call("run.get", { run_id: run })).session_id;
    await signIn(page, turnUrl("#turn=2"), await web.anotherCode());
    const main = page.getByRole("main");
    await main
      .getByRole("button", { name: /^Fork from this turn…$|^Διακλάδωσε από αυτόν τον γύρο…$/ })
      .click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: /^Make the new conversation$|^Φτιάξε τη νέα συνομιλία$/ })
      .click();
    await expect(
      page.getByText(/^The new conversation is made|^Η νέα συνομιλία φτιάχτηκε/),
    ).toBeVisible();

    // The fork card offers the next task in a copy of its own, and says what it does not change.
    await expect(
      main.getByRole("heading", {
        level: 4,
        name: /^The next task in a copy of its own$|^Η επόμενη εργασία σε δικό της αντίγραφο$/,
      }),
    ).toBeVisible();
    const goal = main.getByLabel(/^The task$|^Η εργασία$/);
    await goal.fill("Κάνε το αλλιώς σε αντίγραφο");
    await main
      .getByRole("button", {
        name: /^Begin in a copy of its own…$|^Ξεκίνα σε δικό της αντίγραφο…$/,
      })
      .click();
    await page
      .getByRole("dialog")
      .getByRole("button", {
        name: /^Begin the task in a copy of its own$|^Ξεκίνα την εργασία σε δικό της αντίγραφο$/,
      })
      .click();
    await expect(
      page.getByText(
        /^The task has begun in a copy of its own|^Η εργασία ξεκίνησε σε δικό της αντίγραφο/,
      ),
    ).toBeVisible();

    // The task is a run of the new conversation, and it works in a copy of its own: its mode says so.
    const runs = (await system.call("run.list", { limit: 50 })).runs as {
      run_id: string;
      session_id: string;
    }[];
    // The conversation that the fork made is the one that the page names, and the task is in it.
    const made = /session-[0-9a-f]+/.exec(
      await page.getByText(/^The new conversation is made|^Η νέα συνομιλία φτιάχτηκε/).innerText(),
    )?.[0];
    expect(made).toBeDefined();
    expect(made).not.toBe(original);
    const fresh = runs.filter((one) => one.session_id === made);
    expect(fresh).toHaveLength(1);
    const { contract } = await system.call("run.get", { run_id: fresh[0]?.run_id ?? "" });
    expect(contract.mode).toBe("worktree");
    await picture(page, "fork-worktree-1440-dark-en");
  });

  test("the next task of a fork fits and is accessible at every size", async ({ browser }) => {
    for (const { width, theme, language } of [
      { width: 320, theme: "dark", language: "en" },
      { width: 390, theme: "light", language: "el" },
      { width: 768, theme: "light", language: "en" },
    ] as const) {
      const context = await browser.newContext();
      await prefers(context, { theme, language });
      const page = await context.newPage();
      await page.setViewportSize({ width, height: 900 });
      await signIn(page, turnUrl("#turn=2"), await web.anotherCode());
      const main = page.getByRole("main");
      await main
        .getByRole("button", { name: /^Fork from this turn…$|^Διακλάδωσε από αυτόν τον γύρο…$/ })
        .click();
      await page
        .getByRole("dialog")
        .getByRole("button", { name: /^Make the new conversation$|^Φτιάξε τη νέα συνομιλία$/ })
        .click();
      await expect(
        main.getByRole("heading", {
          level: 4,
          name: /^The next task in a copy of its own$|^Η επόμενη εργασία σε δικό της αντίγραφο$/,
        }),
      ).toBeVisible();
      await main.getByLabel(/^The task$|^Η εργασία$/).fill("Κάνε το αλλιώς");
      await expect(
        main.getByRole("button", {
          name: /^Begin in a copy of its own…$|^Ξεκίνα σε δικό της αντίγραφο…$/,
        }),
      ).toBeVisible();
      await fitsIn(page);
      await isAccessible(page);
      await picture(page, `fork-task-${width}-${theme}-${language}`, true);
      await context.close();
    }
  });
});

test.describe("the change from the turn before", () => {
  test("shows what changed between turn 1 and turn 2 of the real run, and does not say that nothing changed", async ({
    page,
  }) => {
    await signIn(page, turnUrl("#turn=2"), await web.anotherCode());
    const main = page.getByRole("main");
    await expect(main.getByRole("heading", { level: 2, name: /^(?:Turn|Γύρος) 2$/ })).toBeVisible();
    await expect(
      main.getByText(
        /^Nothing changed from the turn before\.$|^Δεν άλλαξε τίποτα από τον γύρο πριν\.$/,
      ),
    ).toHaveCount(0);
    // The history of turn 2 holds what turn 1 said, so at least one part is named with its change in tokens.
    await expect(
      main
        .locator("li")
        .filter({ hasText: /: .*tokens$/ })
        .first(),
    ).toBeVisible();
  });
});

test.describe("run again starts a real run", () => {
  test("said yes, it starts one more run in the history, and the page says so", async ({
    page,
  }) => {
    await signIn(page, turnUrl("#turn=2"), await web.anotherCode());
    // The kernel is asked directly, as the setup of this file does: the runs before and after the yes.
    const countRuns = async () =>
      (await stage.shop.at.system.call("run.list", { limit: 200 })).runs.length;
    const before = await countRuns();
    await page
      .getByRole("main")
      .getByRole("button", { name: /^Run again…$|^Τρέξ' το ξανά…$/ })
      .click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: /^Start the new run$|^Ξεκίνα τη νέα εκτέλεση$/ })
      .click();
    await expect(page.getByText(/^The new run has begun|^Η νέα εκτέλεση ξεκίνησε/)).toBeVisible();
    expect(await countRuns()).toBe(before + 1);
  });
});

test("a turn is opened with the keys alone", async ({ page }) => {
  await signIn(page, turnUrl("#turn=1"), await web.anotherCode());
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { level: 2, name: /^(?:Turn|Γύρος) 1$/ })).toBeVisible();
  const second = main.getByRole("link", { name: /^(?:Turn|Γύρος) 2$/ });
  await tabTo(page, second);
  await page.keyboard.press("Enter");
  await expect(main.getByRole("heading", { level: 2, name: /^(?:Turn|Γύρος) 2$/ })).toBeVisible();
});

test("the turn is read at twice its text size, and nothing on it moves when reduced motion is asked", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page, turnUrl("#turn=2"), await web.anotherCode());
  await expect(
    page.getByRole("main").getByRole("heading", { level: 2, name: /^(?:Turn|Γύρος) 2$/ }),
  ).toBeVisible();
  const moving = await page.evaluate(
    () => document.getAnimations().filter((one) => one.playState === "running").length,
  );
  expect(moving).toBe(0);
  // The root text size is set in the page itself: the policy of the page forbids a stylesheet that the test would add.
  // The figures are read from the record after the page is shown: the table is measured once it is there.
  await expect(
    page.getByRole("region", { name: /^Tokens by part$|^Τι είχε το μοντέλο$/ }),
  ).toBeVisible();
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
  });
  await fitsIn(page);
  await picture(page, "turn-200-light-en");
});

test("the turn page leads to the monitor of this computer, and opens that one", async ({
  page,
}) => {
  await signIn(page, turnUrl("#turn=2"), await web.anotherCode());
  const name = /^This computer$|^Αυτός ο υπολογιστής$/;
  await page.getByRole("main").getByRole("button", { name }).click();
  const dialog = page.getByRole("dialog", { name });
  await expect(dialog).toBeVisible();
  // The monitor asks the kernel every two seconds while it is open. It is closed here, so that no question is left open for the teardown.
  await dialog.getByRole("button", { name: /^Close$|^Κλείσιμο$/ }).click();
  await expect(dialog).toBeHidden();
});
