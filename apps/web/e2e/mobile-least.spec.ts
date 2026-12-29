/**
 * The phone's page beside the things that go wrong for a person, and that no other test of it has: names in place of IDs also on a bad line,
 * words that the server does not give to a phone, a failure of which nobody knows what it has done, and a right that comes later. The kernel
 * is real, and the phone is a browser at the home-network address.
 */
import { realpathSync } from "node:fs";
import type { BrowserContext, Page } from "@playwright/test";
import { PAGE_FOLDER, type PageFile, readPage } from "../../../packages/bff/src/page.ts";
import type { WebServer } from "../../../packages/bff/src/server.ts";
import { testCertificate } from "../../../packages/bff/test/support/home.ts";
import { Lab } from "../../../packages/bff/test/support/lab.ts";
import { closeServers, Browser as Signed } from "../../../packages/bff/test/support/web.ts";
import { contractOf } from "../../../packages/runtime/test/support/contract.ts";
import { expect, prefers, test } from "./support/pages.ts";
import { phoneIn, TRUSTING } from "./support/phone.ts";

const IN_TIME = { timeout: 20_000 };
/** The name that the owner knows, and the ID that is made for the kernel. */
const NAME = "Σημειώσεις";
const ID = "p-7f3a9c21";

test.describe("the phone when something is missing", () => {
  test.use({ ...TRUSTING, viewport: { width: 390, height: 844 } });

  let lab: Lab;
  let server: WebServer;
  let begun: string[];
  /** What the terminal says after it was asked to begin the run of a message. */
  let after: () => void;
  /** The files of the page, which a newer build changes while the server runs. */
  let files: Map<string, PageFile>;
  test.beforeAll(async () => {
    lab = await Lab.open();
    files = new Map(await readPage(PAGE_FOLDER));
    const { cert, key } = testCertificate();
    // stands in: the terminal that begins the run of a message. It counts them, and can fail when the run is already there.
    const continueRun = async ({ session_id, goal }: { session_id: string; goal: string }) => {
      begun.push(goal);
      after();
      return { run_id: "run-least-begun", session_id };
    };
    // stands in: the reading of the model servers of the owner, which the command line gives.
    const modelsNow = async () => ({
      holds_background: false,
      read_at: Date.now(),
      providers: [
        {
          provider_id: "mine",
          server: "answers" as const,
          loaded: [{ name: "gemma3:27b", memory_bytes: 17_179_869_184, until_ms: null }],
          requests: { open: 1, waiting: 0 },
          models: [{ model_id: "gemma3:27b", last_call: null }],
        },
      ],
    });
    server = await lab.serve({
      page: files,
      ports: { ...lab.ports, continueRun, modelsNow },
      home: { address: "127.0.0.1", port: 0, cert, key },
    });
    // A folder with a repository is there once a run has worked in it.
    const first = await lab.run("run-least-first");
    await first.ends();
    first.leaves();
  });
  test.beforeEach(() => {
    begun = [];
    after = () => undefined;
  });
  test.afterAll(async () => {
    await closeServers();
    await lab.close();
  });

  /** A run in a project whose name is not its ID, as every project with a Greek name is. */
  async function runNamed(run_id: string): Promise<string> {
    const root = realpathSync(lab.root);
    const { session_id } = await lab.at.system.call("ledger.session_create", {
      ...{ surface: "tui", mode: "ask", model_profile: "replay", project_id: ID },
      ...{ repo_root: root, git_branch: "main" },
    });
    await lab.at.system.call("run.submit", {
      contract: contractOf({
        ...{ run_id, session_id, mode: "ask", tool_classes: ["read"] },
        project: { project_id: ID, root, display_name: NAME },
      }),
    });
    return session_id;
  }
  async function open(context: BrowserContext, name: string, acting = true): Promise<Page> {
    await prefers(context, { language: "en" });
    return phoneIn(context, server, name, acting);
  }
  const textOf = (phone: Page) => phone.locator("body").evaluate((body) => body.textContent);

  test("a project has the name that its owner knows, also when nothing but the list of the conversations can be read", async ({
    context,
  }) => {
    await runNamed("run-least-named");
    await prefers(context, { language: "en" });
    // stands in: a line that breaks after the first answer. The runs do not come, so nobody but the list can say the name.
    await context.route("**/api/v1/runs**", (route) => route.abort());
    const phone = await phoneIn(context, server, "Named phone", false);
    const project = phone.locator("dt", { hasText: "Project and branch" }).locator("+ dd");
    await expect(project).toHaveText(`${NAME} · main`, IN_TIME);
    expect(await textOf(phone)).not.toContain(ID);
    await phone.getByRole("button", { name: "Chat" }).click();
    await expect(phone.getByRole("button", { name: /^Conversation/ })).toContainText(NAME, IN_TIME);
    expect(await textOf(phone)).not.toContain(ID);
    await phone.close();
  });

  test("after a failure of the server nobody says that nothing was sent, and the next press begins no second run", async ({
    context,
  }) => {
    await runNamed("run-least-fails");
    const phone = await open(context, "Failing phone");
    await phone.getByRole("button", { name: "Chat" }).click();
    after = () => {
      throw new Error("the run is there, and what comes after it has failed");
    };
    await phone.getByLabel("Message").fill("Begin once.");
    const send = phone.getByRole("button", { name: "Send", exact: true });
    await send.click();
    await expect(
      phone.getByText("The message may or may not have reached the server."),
    ).toBeVisible(IN_TIME);
    after = () => undefined;
    await send.click();
    await expect(
      phone.getByText("The message may or may not have reached the server."),
    ).toBeVisible(IN_TIME);
    expect(begun).toEqual(["Begin once."]);
    await phone.close();
  });

  test("words to a run that works, and an answer that is not kept any more, are said so and shown as no number", async ({
    context,
  }) => {
    const worker = await lab.run("run-least-words");
    await worker.event({
      event_type: "status",
      payload: { phase: "input", turn: 1, role: "steer", delivers: "message-1" },
      message: { content: JSON.stringify({ role: "user", content: "Use the other file." }) },
    });
    await worker.says("An old answer.");
    await worker.event({ event_type: "status", payload: { phase: "answer", turn: 1 } });
    await worker.ends();
    worker.leaves();
    // The kernel takes the pieces of an old answer away after its time and leaves this in their place.
    lab.ledger(
      "UPDATE stream_events SET payload_json = json_set(payload_json, '$.payload', json('{\"pruned\":true}')) WHERE run_id = ? AND event_type = 'token_delta'",
      "run-least-words",
    );
    const phone = await open(context, "Late phone", false);
    await phone.getByRole("button", { name: "Chat" }).click();
    const [steered, old] = [
      phone.getByText("You wrote to the run while it worked. The words stand on the computer."),
      phone.getByText("This answer is not kept here any more. It stands on the computer."),
    ];
    await expect(steered).toBeVisible(IN_TIME);
    await expect(old).toBeVisible();
    expect(await textOf(phone)).not.toMatch(/[0-9a-f]{32}/);
    await phone.close();
  });

  test("a page that is older than the server says so when it cannot begin to record, and blames no microphone", async ({
    context,
  }) => {
    await runNamed("run-least-voice");
    await context.grantPermissions(["microphone"]);
    const phone = await open(context, "Old phone");
    // stands in: a newer build, in which the part of the old page that records has another name.
    const recorder = [...files.keys()].find((path) => path.includes("recorder-worklet")) ?? "";
    expect(files.delete(recorder)).toBe(true);
    // stands in: the microphone of the phone. The browser of the tests has none here, so the page gets a sound without one.
    await phone.evaluate(() => {
      navigator.mediaDevices.getUserMedia = async () =>
        new AudioContext().createMediaStreamDestination().stream;
    });
    await phone.getByRole("button", { name: "Voice" }).click();
    await phone.getByRole("button", { name: "Hold to speak" }).click();
    await expect(
      phone.getByText("This page is older than the computer. Load it again, or write the message."),
    ).toBeVisible(IN_TIME);
    await expect(phone.getByText("No microphone was found.")).toHaveCount(0);
    await phone.close();
  });

  test("the chat opens at its end: the field for a message is in view, and no button leads to newer words that are not there", async ({
    context,
  }) => {
    const worker = await lab.run("run-least-end");
    await worker.says(...Array.from({ length: 60 }, (_, at) => `Line ${at} of a long answer.\n`));
    await worker.ends();
    worker.leaves();
    const phone = await open(context, "Reading phone");
    const send = phone.getByRole("button", { name: "Send", exact: true });
    // What the run has proved comes after its words, with an answer of its own: once at once, and once late.
    for (const wait of [0, 0, 0, 700]) {
      await context.unrouteAll();
      await context.route("**/api/v1/runs/run-least-end", async (route) => {
        await new Promise((done) => setTimeout(done, wait));
        await route.continue();
      });
      // The person comes from the end of another section.
      await phone.getByRole("button", { name: "Status" }).click();
      await phone
        .getByRole("heading", { name: "Messaging channel" })
        .scrollIntoViewIfNeeded(IN_TIME);
      await phone.getByRole("button", { name: "Chat" }).click();
      await expect(phone.getByRole("button", { name: "Show the changes" })).toBeVisible(IN_TIME);
      await phone.waitForTimeout(500);
      const room = await phone.evaluate(
        () => document.documentElement.scrollHeight - window.innerHeight - window.scrollY,
      );
      expect(room, `after ${wait} ms`).toBeLessThan(2);
      await expect(send).toBeInViewport({ ratio: 1 });
      await expect(phone.getByRole("button", { name: "Go to the newest" })).toHaveCount(0);
    }
    await phone.close();
  });

  test("the page stays at its end when it grows faster than the screen is drawn, and lets go of whoever scrolls up", async ({
    context,
  }) => {
    const worker = await lab.run("run-least-fast");
    await worker.says(...Array.from({ length: 60 }, (_, at) => `Line ${at} of an answer.\n`));
    await worker.ends();
    worker.leaves();
    const phone = await open(context, "Following phone");
    await phone.getByRole("button", { name: "Chat" }).click();
    await expect(phone.getByRole("button", { name: "Show the changes" })).toBeVisible(IN_TIME);
    // The page grows twice for each picture: once before it is drawn, and once before the page hears that it was moved.
    const grow = () =>
      phone.evaluate(async () => {
        const box = document.querySelector("section[aria-labelledby=conversation-title]");
        const more = (): void => {
          const one = document.createElement("div");
          one.style.height = "300px";
          box?.append(one);
        };
        for (let at = 0; at < 20; at += 1) {
          await new Promise((drawn) => requestAnimationFrame(drawn));
          more();
          await new Promise((done) => setTimeout(done, 0));
          more();
        }
        await new Promise((drawn) => setTimeout(drawn, 300));
        return document.documentElement.scrollHeight - window.innerHeight - window.scrollY;
      });
    const newest = phone.getByRole("button", { name: "Go to the newest" });
    expect(await grow()).toBeLessThan(2);
    await expect(newest).toHaveCount(0);
    await phone.evaluate(() => window.scrollBy(0, -900));
    await expect(newest).toBeVisible();
    expect(await grow()).toBeGreaterThan(900);
    await newest.click();
    await expect(newest).toHaveCount(0);
    await phone.close();
  });

  test("whoever takes a press back, or hears that an answer did not go out, is where they were and sees why", async ({
    context,
  }) => {
    const phone = await open(context, "Careful phone");
    const worker = await lab.run("run-least-careful");
    const lines = Array.from({ length: 40 }, (_, at) => `echo ${at} >> careful.txt`).join("\n");
    const first = await lab.question("run-least-careful", lines);
    await phone.getByRole("button", { name: "Approvals" }).click();
    const details = phone.getByRole("button", { name: "Open details" });
    // Several questions have the same button, so each says to a screen reader whose it is.
    await expect(details).toHaveAccessibleDescription(/careful\.txt/, IN_TIME);
    await details.click();
    const approve = phone.getByRole("button", { name: "Approve", exact: true });
    await approve.click();
    await phone.getByRole("button", { name: "Cancel" }).click();
    await expect(approve).toBeFocused();
    await phone.getByRole("button", { name: "Deny", exact: true }).click();
    await phone.getByRole("button", { name: "Cancel" }).click();
    await expect(phone.getByRole("button", { name: "Deny", exact: true })).toBeFocused();

    // The line breaks with the answer. The words about it stand above a long question, and the finger is at its end.
    await phone.route("**/approvals/*/approve", (route) => route.abort());
    await approve.click();
    await phone.getByRole("button", { name: "Yes, approve" }).click();
    const said = phone.getByRole("status").filter({ hasText: "may or may not have reached" });
    await expect(said).toBeInViewport(IN_TIME);
    await expect(said).toBeFocused();
    await lab.at.owner.call("trust.approval_resolve", {
      ...{ command_id: "cmd-least-careful", approval_id: first.approval_id, decision: "denied" },
      ...{ decided_by: { kind: "owner", id: "owner" }, decided_by_surface: "studio" },
      ...{ decision_revision: first.decision_revision, decided_utc: new Date().toISOString() },
    });
    await worker.ends();
    worker.leaves();
    await phone.close();
  });

  test("a question that asks for something else under the same ID is not answered, whichever of its two marks is another one", async ({
    context,
  }) => {
    const phone = await open(context, "Doubting phone");
    const worker = await lab.run("run-least-moved");
    const { approval_id, decision_revision } = await lab.question(
      "run-least-moved",
      "touch moved.txt",
    );
    await phone.getByRole("button", { name: "Approvals" }).click();
    const details = phone.getByRole("button", { name: "Open details" });
    const sent: string[] = [];
    phone.on("request", (request) => {
      if (request.method() === "POST") sent.push(new URL(request.url()).pathname);
    });
    for (const other of [
      { payload_sha256: "0".repeat(64) },
      { decision_revision: decision_revision + 1 },
    ]) {
      await details.click(IN_TIME);
      await phone.getByRole("button", { name: "Approve", exact: true }).click();
      const yes = phone.getByRole("button", { name: "Yes, approve" });
      await expect(yes).toBeVisible();
      // stands in: a question that was written anew behind the page. The kernel does not let that happen, and the page looks for itself.
      await phone.route("**/api/v1/approvals", async (route) => {
        const answer = await route.fetch();
        const body = await answer.json();
        for (const one of body.data.questions)
          if (one.approval_id === approval_id) Object.assign(one, other);
        await route.fulfill({ response: answer, json: body });
      });
      // The page can have looked by itself already, and has taken the button away then. So it is looked for and pressed in one step.
      await phone.evaluate(() => {
        const all = [...document.querySelectorAll("button")];
        all.find((one) => one.textContent === "Yes, approve")?.click();
      });
      await expect(
        phone.getByRole("status").filter({ hasText: "changed or was answered somewhere else" }),
      ).toBeVisible(IN_TIME);
      expect(sent, JSON.stringify(other)).toEqual([]);
      await phone.unrouteAll({ behavior: "wait" });
      await phone.reload();
      await phone.getByRole("button", { name: "Approvals" }).click();
    }
    await worker.ends();
    worker.leaves();
    await phone.close();
  });

  test("large text tears no word of the title of a sheet", async ({ context }) => {
    const worker = await lab.run("run-least-sheet");
    await worker.ends();
    worker.leaves();
    await prefers(context, { language: "en" });
    const phone = await phoneIn(context, server, "Large phone", false);
    await phone.setViewportSize({ width: 320, height: 700 });
    await phone.getByRole("button", { name: "Ελληνικά" }).click();
    await phone.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    await phone.getByRole("button", { name: "Συζήτηση" }).click();
    await phone.getByRole("button", { name: "Δείξε τις αλλαγές" }).click(IN_TIME);
    const torn = await phone
      .getByRole("dialog")
      .locator("h3")
      .evaluate((title) => {
        const node = title.firstChild as Text;
        return [...node.data.matchAll(/\S+/g)].flatMap((word) => {
          const range = document.createRange();
          range.setStart(node, word.index);
          range.setEnd(node, word.index + word[0].length);
          return new Set([...range.getClientRects()].map(({ top }) => top)).size > 1
            ? [word[0]]
            : [];
        });
      });
    expect(torn).toEqual([]);
    await phone.close();
  });

  test("no control that has the focus stands behind the tabs, with usual text and with large text, and neither does the way to the newest words", async ({
    context,
  }) => {
    const worker = await lab.run("run-least-behind");
    await worker.says(...Array.from({ length: 60 }, (_, at) => `Line ${at} of an answer.\n`));
    const phone = await open(context, "Keys phone");
    // Which phones may answer a question is said when it is asked, so the phone comes first.
    const question = await lab.question("run-least-behind", "touch behind.txt");
    await phone.setViewportSize({ width: 320, height: 640 });
    /** How many pixels of the control are behind the tabs. */
    const behind = () =>
      phone.evaluate(() => {
        const [one, tabs] = [document.activeElement, document.querySelector("nav.tabs")];
        if (one === null || tabs === null || one === document.body || tabs.contains(one))
          return null;
        const { bottom } = one.getBoundingClientRect();
        return { name: one.textContent, over: bottom - tabs.getBoundingClientRect().top };
      });
    for (const size of ["100%", "200%"]) {
      await phone.evaluate((to) => {
        document.documentElement.style.fontSize = to;
      }, size);
      for (const tab of ["Approvals", "Chat", "Voice", "Status"]) {
        await phone.getByRole("button", { name: tab, exact: true }).click();
        if (tab === "Approvals") {
          await expect(phone.getByText(question.summary)).toBeVisible(IN_TIME);
          await phone.getByRole("button", { name: "Open details" }).first().click();
        }
        await phone.waitForTimeout(400);
        await phone.evaluate(() => {
          window.scrollTo(0, 0);
          (document.activeElement as HTMLElement | null)?.blur();
        });
        let seen = 0;
        for (let at = 0; at < 30; at += 1) {
          await phone.keyboard.press("Tab");
          const found = await behind();
          if (found === null) {
            if (seen > 0) break;
            continue;
          }
          seen += 1;
          expect(found.over, `${size} ${tab}: ${found.name}`).toBeLessThanOrEqual(0);
        }
        expect(seen, tab).toBeGreaterThan(1);
        if (tab === "Chat") {
          await phone.evaluate(() => {
            const turn = document.querySelector("li.turn");
            window.scrollTo(0, (turn?.getBoundingClientRect().top ?? 0) + window.scrollY);
          });
          const newest = phone.getByRole("button", { name: "Go to the newest" });
          await expect(newest).toBeVisible();
          await newest.evaluate((one) => one.focus({ preventScroll: true }));
          expect((await behind())?.over, `${size}: the newest`).toBeLessThanOrEqual(0);
        }
      }
    }
    await worker.ends();
    worker.leaves();
    await phone.close();
  });

  test("a press on Sign out asks first, because the way back needs the computer", async ({
    context,
  }) => {
    const phone = await open(context, "Leaving phone", false);
    await phone.getByRole("button", { name: "Sign out" }).click();
    await expect(
      phone.getByText("To come back you need new words from the computer."),
    ).toBeVisible();
    await phone.getByRole("button", { name: "Stay" }).click();
    await expect(phone.getByRole("button", { name: "Sign out" })).toBeFocused();
    await phone.getByRole("button", { name: "Sign out" }).click();
    await phone.getByRole("button", { name: "Yes, sign out" }).click();
    await expect(phone.getByRole("heading", { name: "Pair this phone" })).toBeVisible();
    await phone.close();
  });

  test("a phone that the owner lets answer later gets its field and its questions by itself", async ({
    context,
  }) => {
    await runNamed("run-least-later");
    const phone = await open(context, "Promoted phone", false);
    await phone.getByRole("button", { name: "Chat" }).click();
    await expect(phone.getByText("This phone only reads, so it sends no message")).toBeVisible();
    const studio = await Signed.signIn(server);
    const { devices } = await studio.read<{ devices: { device_id: string; name: string }[] }>(
      "/devices",
    );
    const mine = devices.find((one) => one.name === "Promoted phone");
    if (mine === undefined) throw new Error("the phone is in the list");
    await lab.at.owner.call("trust.device_pair", {
      device_id: mine.device_id,
      acts_for_owner: true,
    });
    await expect(phone.getByLabel("Message")).toBeVisible(IN_TIME);
    await phone.close();
  });

  test("the status names the models that are in memory, and nothing else that is known of them", async ({
    context,
  }) => {
    const phone = await open(context, "Model phone", false);
    const answer = phone.waitForResponse("**/api/v1/mobile/status");
    await phone.getByRole("button", { name: "Status" }).click();
    const part = phone.locator(".card").filter({
      has: phone.getByRole("heading", { name: "Models in memory now", exact: true }),
    });
    await expect(part).toContainText("gemma3:27b", IN_TIME);
    expect(await (await answer).text()).not.toMatch(/17179869184|"requests"|provider_id/);
    await phone.close();
  });
});
