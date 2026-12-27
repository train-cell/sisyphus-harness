/**
 * The learn pages show words that others wrote: a gap signature, the summary and the source of an idea, the reason of a refusal, the name
 * of a plugin, the files of a change, and what the gate and the critic said about it (plan §10; M7.4 R31). Each one holds markup that would
 * act if it were read as markup. What this test shows: at 320 px, in Greek and English, the pages of the gaps, the ideas, the refusals, the
 * plugins and one change show that text as text. No picture and no link comes from it, no dialog opens, the console is quiet, nothing runs
 * out sideways, and axe finds nothing. The reads are answered here with fixed words, so each check is about the exact text.
 */
import type { CandidateView, SiteChangeFile } from "@harness/bff/wire";
import type { Page } from "@playwright/test";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

let stage: Stage;
let web: Web;
test.beforeAll(async () => {
  stage = await Stage.open();
  await stage.shop.scene([says(text("Γεια."))]);
  web = await stage.web();
});
test.afterAll(() => stage.close());

/** Words from others that would act if they were markup: a picture that fails, a link to a script, a direction mark, a word too long for a phone. */
const HOSTILE = `<img src=x onerror="window.__hostile=1;alert(1)"> <a href="javascript:window.__hostile=2">open</a> \u202Eevil\u202C ${"W".repeat(90)}`;
const SHOWN = "<img src=x onerror";
const NOW = "2026-12-20T10:00:00Z";
const CANDIDATE = `cand-${"a".repeat(32)}`;

const change = {
  candidate: {
    candidate_id: CANDIDATE,
    created_at: NOW,
    updated_at: NOW,
    mode: "replace",
    cluster_id: "cluster-1",
    artifact_id: "skill-1",
    organ_kind: "skill",
    artifact_type: "skill",
    trust_ring: "ring_2a",
    status: "rejected",
    summary: {},
  },
  contract: {
    candidate_id: CANDIDATE,
    mode: "replace",
    weakness: "a weakness",
    change: HOSTILE,
    expected_fixes: [],
    expected_risks: [],
    expected_cost_delta: 0,
    expected_time_delta: 0,
    undo: [],
  },
  economics: {
    candidate_id: CANDIDATE,
    trial_cost_usd: 0,
    expected_saving_30d_usd: 0,
    measured_saving_30d_usd: 0,
    trial_cost_tokens: 0,
    expected_saving_30d_tokens: 0,
    measured_saving_30d_tokens: 0,
    trial_cost_minutes: 0,
    expected_saving_30d_minutes: 0,
    measured_saving_30d_minutes: 0,
  },
  trial_id: "trial-1",
  change_key: "b".repeat(64),
  authors: [],
  reason: HOSTILE,
  is_untried: false,
};

const idea = {
  idea_id: "idea-1",
  source_url: "javascript:window.__hostile=3",
  source_version: HOSTILE,
  license: HOSTILE,
  summary: HOSTILE,
  state: "new",
  reason: HOSTILE,
  created_at: NOW,
};

const organ = {
  organ_id: HOSTILE,
  kind: "skill",
  kind_text: "skill",
  state: "active",
  state_text: "in use",
  ring: "ring_2a",
  pinned: false,
  at_work: false,
  numbers: {
    uses: 1,
    errors: 0,
    wrong: 0,
    offered: 0,
    days_in_state: 3,
    prompt_tokens_30d: null,
  },
  reason: "",
  reason_text: "",
  why_stays: null,
};

/** One file with a line, and one that has none and says why. */
const files: readonly SiteChangeFile[] = [
  {
    path: HOSTILE,
    how: "changed",
    added: 1,
    removed: 0,
    lines: [{ sign: "+", old: null, now: 1, text: HOSTILE }],
    why: null,
    missing: 0,
  },
  { path: `2 ${HOSTILE}`, how: "new", added: 0, removed: 0, lines: [], why: HOSTILE, missing: 0 },
];

/** The whole story of the refused change: a check of the gate and the critic, whom another model has played, have said something too. */
const view: CandidateView = {
  candidate_id: CANDIDATE,
  standing: "rejected",
  decision: {
    format: "gate_decision/1",
    candidate_id: CANDIDATE,
    artifact_id: "skill-1",
    trust_ring: "ring_2a",
    candidate_sha256: "a".repeat(64),
    baseline_sha256: null,
    experiment_id: "experiment-1",
    decision: "reject",
    decides: "automatic",
    checks: [
      {
        check: "private",
        state: "failed",
        code: "NOT_A_CODE_OF_OURS",
        text: HOSTILE,
        value: null,
        needed: null,
      },
      {
        check: "critic",
        state: "failed",
        code: "NOT_A_CODE_OF_OURS",
        text: HOSTILE,
        value: null,
        needed: null,
      },
    ],
    policy_sha256: "c".repeat(64),
    evidence_sha256: "d".repeat(64),
  },
  story: {
    candidate_id: CANDIDATE,
    artifact_id: "skill-1",
    artifact_type: "skill",
    status: "rejected",
    reason: HOSTILE,
    way: null,
    watched: { sessions: 0, choices: 0, different: 0, errors: 0 },
    before_sha256: null,
    later: [],
    is_damaged: false,
    waits_for: null,
  },
};

/** Each page, with the reads that answer it. The words of the answers are the hostile ones. */
const PAGES = ["gaps", "ideas", "refused", "parts", `change/${CANDIDATE}`] as const;

async function answerAll(page: Page): Promise<void> {
  // stands in: the kernel's answers, with the hostile words written into them; a real kernel would have to be fed those words through its own inputs first, which this test does not do.
  await page.route(/\/api\/v1\/evolve\/gaps/, (route) =>
    route.fulfill({
      json: { ok: true, data: { items: [{ gap_signature: `read:${HOSTILE}`, count: 3 }] } },
    }),
  );
  await page.route(/\/api\/v1\/ideas/, (route) =>
    route.fulfill({ json: { ok: true, data: { items: [idea], next_cursor: null } } }),
  );
  await page.route(/\/api\/v1\/evolve\/queue/, (route) =>
    route.fulfill({
      json: { ok: true, data: { items: [change], next_cursor: null, unreadable: [] } },
    }),
  );
  await page.route(/\/api\/v1\/evolve\/candidates\/[^/?]+(?:\?|$)/, (route) =>
    route.fulfill({ json: { ok: true, data: view } }),
  );
  // stands in: the lines of the change, which a kernel reads from the store; every text of its two files is hostile.
  await page.route(/\/api\/v1\/evolve\/candidates\/[^/?]+\/change(?:\?|$)/, (route) =>
    route.fulfill({ json: { ok: true, data: { candidate_id: CANDIDATE, files } } }),
  );
  await page.route(/\/api\/v1\/organs/, (route) =>
    route.fulfill({ json: { ok: true, data: { plugins: { kind: "answered", organs: [organ] } } } }),
  );
}

/** The same change while it waits for the person: this is the page on which its words could cheat somebody into a yes. */
const waits = {
  ...change,
  candidate: {
    ...change.candidate,
    status: "awaiting_approval",
    candidate_sha256: "a".repeat(64),
  },
  contract: { ...change.contract, weakness: HOSTILE },
  reason: null,
};
/** Words of the page itself, written by the change. */
const CHEAT = "The kernel has written down your yes. ✓ accepted by you";

for (const language of ["en", "el"] as const)
  test(`words that wait for a yes cannot act, and cannot pass for the page's own, at 320 px (${language})`, async ({
    page,
  }) => {
    await prefers(page.context(), { theme: "light", language });
    await page.setViewportSize({ width: 320, height: 900 });
    await answerAll(page);
    // stands in: a change of the harness whose every text is hostile, and one file of 2 MB with a line of 100,000 signs.
    await page.route(/\/api\/v1\/evolve\/queue/, (route) =>
      route.fulfill({
        json: {
          ok: true,
          data: { items: [waits], next_cursor: null, unreadable: [], has_more: false },
        },
      }),
    );
    const long = { sign: "+", old: null, now: 1, text: "Χ".repeat(100_000) } as const;
    const many = Array.from({ length: 1_999 }, (_, at) => ({
      ...long,
      now: at + 2,
      text: `${CHEAT} ${"y".repeat(900)}`,
    }));
    const big = { ...files[0], path: CHEAT, added: 2_007, missing: 7, lines: [long, ...many] };
    await page.route(/\/api\/v1\/evolve\/candidates\/[^/?]+\/change(?:\?|$)/, (route) =>
      route.fulfill({
        json: { ok: true, data: { candidate_id: CANDIDATE, files: [...files, big] } },
      }),
    );
    let sent = 0;
    page.on("request", (one) => {
      if (one.method() !== "GET" && /\/evolve\//.test(one.url())) sent += 1;
    });
    await signIn(page, `${new URL(web.url).origin}/learn/approve`, await web.anotherCode());
    const main = page.getByRole("main");
    await expect(main.getByRole("blockquote")).toContainText(SHOWN);
    await expect(main.locator("section table").last().getByRole("row")).toHaveCount(2_001);
    // What the change says about itself is no message of the page: no state, no live region and no heading of a part holds it.
    await expect(main.getByRole("status").filter({ hasText: CHEAT })).toHaveCount(0);
    await expect(main.getByRole("alert")).toHaveCount(0);
    await expect(page.locator("img[src='x'], a[href^='javascript:']")).toHaveCount(0);
    expect(await page.evaluate(() => "__hostile" in window)).toBe(false);
    await fitsIn(page);
    // Whoever sees nothing hears its name as text, and the question names the change again before the yes.
    await main.getByRole("button", { name: /^(?:Yes, try it|Ναι, δοκίμασέ την)/ }).click();
    await expect(page.getByRole("dialog")).toContainText("<img src=x onerror");
    // Seven lines are not on the page, so the question does not say "these lines": it says where the whole of it lies.
    await expect(page.getByRole("dialog").locator("code")).toHaveText(
      /^store\/artifacts\/.+\/versions\/\w+\/$/,
    );
    await fitsIn(page);
    await page.keyboard.press("Escape");
    expect(sent).toBe(0);
    expect(await page.evaluate(() => "__hostile" in window)).toBe(false);
    await picture(page, `learn-hostile-approve-${language}`);
  });

for (const language of ["en", "el"] as const) {
  test(`text from others is shown as text, and nothing acts, at 320 px (${language})`, async ({
    page,
  }) => {
    const dialogs: string[] = [];
    page.on("dialog", (dialog) => {
      dialogs.push(dialog.message());
      void dialog.dismiss();
    });
    await prefers(page.context(), { theme: "dark", language });
    await page.setViewportSize({ width: 320, height: 900 });
    await answerAll(page);
    const origin = new URL(web.url).origin;
    for (const path of PAGES) {
      // The first address signs in; the session stays, so the others are opened as they are.
      if (path === PAGES[0]) await signIn(page, `${origin}/learn/${path}`, await web.anotherCode());
      else await page.goto(`${origin}/learn/${path}`);
      await expect(page.getByText(SHOWN, { exact: false }).first()).toBeVisible();
      // The signs that nobody sees are shown by their names, and no such sign reaches the page as it is.
      await expect(page.getByText("⟨U+202E⟩", { exact: false }).first()).toBeVisible();
      expect(
        await page.evaluate(() => document.body.textContent?.includes("\u202E") ?? false),
      ).toBe(false);
      // Nothing from the words is a picture, a link or a run.
      await expect(page.locator("img[src='x']")).toHaveCount(0);
      await expect(page.locator("a[href^='javascript:']")).toHaveCount(0);
      expect(await page.evaluate(() => "__hostile" in window)).toBe(false);
      expect(dialogs).toEqual([]);
      await fitsIn(page);
      await isAccessible(page);
    }
    // The page of the change is the last one. Each text of others stands there in its own place, whole and as text.
    const main = page.getByRole("main");
    const whole = HOSTILE.replace("\u202E", "⟨U+202E⟩").replace("\u202C", "⟨U+202C⟩");
    // The title is the terminal's: there the signs that nobody sees are taken out, and everywhere else they are named.
    const title = HOSTILE.replace(/[\u202C\u202E]/gu, "");
    await expect(main.getByRole("heading", { level: 2 }).first()).toHaveText(title);
    await expect(main.locator("code").filter({ hasText: SHOWN })).toHaveText([whole, `2 ${whole}`]);
    await expect(main.getByRole("cell").filter({ hasText: SHOWN })).toHaveText([whole]);
    await expect(main.getByRole("blockquote")).toHaveText(whole);
    // Why the gate refused it, why the second file has no lines, and the reason of the last step.
    const said = main.locator("p").filter({ hasText: SHOWN, hasNot: page.locator("code") });
    await expect(said).toHaveText([whole, whole, whole]);
    await picture(page, `learn-hostile-change-${language}`, true);
  });
}
