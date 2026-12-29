/** `sessions export --html`: a conversation as one web page with no script and nothing from outside (extras §2). The kernel and the runs are real; the model is played. */
import { readFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { plainLook } from "../src/show/look.ts";
import type { Talk } from "../src/show/talk.ts";
import { escapeHtml, POLICY, talkHtml } from "../src/show/talk-html.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

/** Has the form of a key and is none. */
const KEY = `sk-ant-api03-${"aB3dE6gH9k".repeat(9)}`;
const LOOK = plainLook(400, "en");

const talk: Talk = {
  session_id: "session-page-1",
  project_id: "demo",
  began_at: "2026-12-28T09:00:00.000Z",
  tasks: [
    {
      run_id: "run-page-1",
      at: "2026-12-28T09:00:01.000Z",
      said: "<img src=x onerror=alert(1)>",
      steps: [
        { kind: "call", tool: "read", text: "<b>a.txt</b>" },
        {
          kind: "answer",
          text: `Tom & Jerry say "ok" 'yes' </script><script>alert(2)</script>`,
        },
      ],
      state: "succeeded",
      receipt: null,
    },
  ],
};

describe("the web page of a conversation", () => {
  it("shows the words as text, with every special character escaped", () => {
    const page = talkHtml(talk, "en", LOOK);
    expect(page).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(page).toContain("&lt;b&gt;a.txt&lt;/b&gt;");
    expect(page).toContain("Tom &amp; Jerry say &quot;ok&quot; &#39;yes&#39; &lt;/script&gt;");
    expect(page).not.toContain("<img");
    expect(page).not.toContain("<b>a.txt");
    expect(page).not.toContain("<script");
    expect(escapeHtml(`&<>"'`)).toBe("&amp;&lt;&gt;&quot;&#39;");
    expect(escapeHtml("Καλημέρα")).toBe("Καλημέρα");
  });

  it("loads nothing from outside, runs no script, and says so in its Content-Security-Policy", () => {
    const page = talkHtml(talk, "en", LOOK);
    expect(POLICY).toContain("default-src 'none'");
    expect(page).toContain(`content="${POLICY}"`);
    // The words of the person are escaped, so `src=` in them is text. Only a tag can load or run something.
    expect(page).not.toMatch(/<(script|link|iframe|form|img|object|embed|base)\b/iu);
    expect(page).not.toMatch(/<[^>]*\s(src|href|action)=/iu);
    expect(page).not.toMatch(/https?:\/\//u);
  });

  it("is light and dark with the computer, and its headings say where each task begins", () => {
    const page = talkHtml(talk, "en", LOOK);
    expect(page).toContain("color-scheme: light dark");
    expect(page).toContain("<h1>Conversation session-page-1</h1>");
    expect(page).toContain('<section aria-labelledby="task-1">');
    expect(page).toContain('<h2 id="task-1">You · ');
    expect(page).toContain("<h3>Answer</h3>");
  });

  it("says where a task without a receipt stands, or that nobody knows it, as the Markdown does", () => {
    expect(talkHtml(talk, "en", LOOK)).toContain('<p class="receipt">State: succeeded</p>');
    const tasks = talk.tasks.map((task) => ({ ...task, state: null }));
    const page = talkHtml({ ...talk, tasks }, "el", LOOK);
    expect(page).toContain('<p class="receipt">Κατάσταση: δεν είναι γνωστή</p>');
  });

  it("says the same words in Greek when the computer speaks Greek", () => {
    const page = talkHtml(talk, "el", LOOK);
    expect(page).toContain('<html lang="el">');
    expect(page).toContain("Συνομιλία session-page-1");
    expect(page).toContain("Εσύ");
    expect(page).toContain("<h3>Απάντηση</h3>");
  });
});

describe("sessions export --html", () => {
  it("writes one page with the words of the Markdown, and no stored key", async () => {
    await shop.scene([says(text(`Το <b>κλειδί</b> είναι ${KEY}.`))]);
    expect((await shop.cli(["run", "Γράψε <i>κάτι</i>"])).exit).toBe(0);
    const shown = await shop.cli(["sessions", "export", "last", "σελίδα.html", "--html"]);
    expect(shown.exit).toBe(0);
    const page = readFileSync(shop.inProject("σελίδα.html"), "utf8");
    expect(page.startsWith("<!doctype html>")).toBe(true);
    expect(page).toContain("&lt;i&gt;κάτι&lt;/i&gt;");
    expect(page).toContain("&lt;b&gt;κλειδί&lt;/b&gt;");
    expect(page).not.toContain(KEY);
    expect(page).not.toMatch(/<script|https?:\/\//);
  });

  it("needs a FILE, and never writes over one", async () => {
    const bare = await shop.cli(["sessions", "export", "last", "--html"]);
    expect(bare.exit).toBe(2);
    const again = await shop.cli(["sessions", "export", "last", "σελίδα.html", "--html"]);
    expect(again.exit).not.toBe(0);
  });
});
