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
import { phoneIn } from "./support/phone.ts";

const IN_TIME = { timeout: 20_000 };
/** The name that the owner knows, and the ID that is made for the kernel. */
const NAME = "Σημειώσεις";
const ID = "p-7f3a9c21";

test.describe("the phone when something is missing", () => {
  test.use({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 } });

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
