/**
 * The learn pages show words that others wrote: a gap signature, the summary and the source of an idea, the reason of a refusal, the name of a
 * plugin, and a change whose path, reason and line are hostile (plan §10; M7.4 R31). Each one holds markup that would act if it were read as
 * markup. What this test shows: at 320 px, in Greek and English, the gaps, ideas, refused and parts pages show that text as text. No picture and
 * no link comes from it, no dialog opens, the console is quiet, and nothing runs out sideways. The refused page gets a change of one file with
 * hostile path, reason and line, and that page neither breaks nor grows wider with it. The paths themselves are shown on `/learn/change`, which
 * is tested with that page in build/M7.4-pages, not here. The reads are answered here with fixed words, so each check is about the exact text.
 */
import type { Page } from "@playwright/test";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, prefers, signIn, test } from "./support/pages.ts";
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

/** Each page, with the reads that answer it. The words of the answers are the hostile ones. */
const PAGES = ["gaps", "ideas", "refused", "parts"] as const;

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
    route.fulfill({ json: { ok: true, data: { items: [change], next_cursor: null } } }),
  );
  await page.route(/\/api\/v1\/evolve\/candidates\/[^/?]+(?:\?|$)/, (route) =>
    route.fulfill({ json: { ok: true, data: { story: { reason: HOSTILE } } } }),
  );
  // stands in: the lines of the change, which a kernel reads from the store; this test's change has one file, and every text of that file is hostile.
  await page.route(/\/api\/v1\/evolve\/candidates\/[^/?]+\/change(?:\?|$)/, (route) =>
    route.fulfill({
      json: {
        ok: true,
        data: {
          candidate_id: CANDIDATE,
          files: [
            {
              path: HOSTILE,
              how: "changed",
              added: 1,
              removed: 0,
              lines: [{ sign: "+", old: null, now: 1, text: HOSTILE }],
              why: HOSTILE,
              missing: 0,
            },
          ],
        },
      },
    }),
  );
  await page.route(/\/api\/v1\/organs/, (route) =>
    route.fulfill({ json: { ok: true, data: { plugins: { kind: "answered", organs: [organ] } } } }),
  );
}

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
    }
  });
}
