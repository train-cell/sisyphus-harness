/**
 * The picture for `/screenshot` as the program takes it (plan §13 function 6, H15, D241): the owner's word at the computer, what is hidden before
 * the page is made, and the page in the real browser. The `gateway` program, the kernel, the runs and Chromium are real; the channel is the
 * played one, and no screen of a person is looked at. stands in: the replay server, for a real model, which would cost money.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { REPLY_PREFIX } from "../../gateways/src/core/echo.ts";
import { say } from "../../gateways/src/whatsapp/words.ts";
import { says, text } from "../../runtime/test/support/replay.ts";
import { nowOf, pictureOf } from "../src/gateway/screen.ts";
import { pageOfNow, type ShownNow } from "../src/gateway/screen-page.ts";
import { projectId } from "../src/work/project.ts";
import { OWNER, OwnerPhone } from "./support/owner-phone.ts";
import { bash } from "./support/workshop.ts";

vi.setConfig({ testTimeout: 240_000, hookTimeout: 60_000 });

let phone: OwnerPhone;
const at = { isTerminal: true, columns: 200 };
const QUESTION = "Send such pictures when your phone asks for one";
const command = (action: string, more = {}) =>
  phone.shop.cli(["gateway", "whatsapp", action], more);
const answered = (word: string) => ({
  ...at,
  replies: [[QUESTION, word]] as [string, string][],
});
const ownerFile = () => join(phone.shop.at.home, "gateways", "whatsapp", "owner.json");
const NOTHING: ShownNow = { at: "now", waiting: 0, memoryFree: null, load: null, runs: [] };
/** The width and the height that a PNG says of itself. */
const sizeOf = (png: Uint8Array) => {
  const bytes = Buffer.from(png);
  expect(bytes.subarray(1, 4).toString("latin1")).toBe("PNG");
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
};

beforeEach(async () => {
  phone = await OwnerPhone.open();
});

describe("the owner's word for pictures", () => {
  it("is no by itself, needs a person at a terminal, and a no changes nothing", async () => {
    expect((await command("status")).out).toContain("screenshots: off");
    const alone = await command("allow-screenshots");
    expect(alone.exit).toBe(3);
    expect(`${alone.out}${alone.err}`).toContain("only you can allow pictures");
    expect((await command("allow-screenshots", answered("n"))).exit).toBe(3);
    expect(existsSync(ownerFile())).toBe(false);
  });

  it("is kept beside the other lines of the file, says whether one can be drawn, and is taken back", async () => {
    mkdirSync(dirname(ownerFile()), { recursive: true, mode: 0o700 });
    writeFileSync(ownerFile(), JSON.stringify({ timezone: "Europe/Athens" }), { mode: 0o600 });
    const said = await command("allow-screenshots", answered("y"));
    expect(said.exit, said.screen).toBe(0);
    expect(said.screen).toContain("the screen of the computer is never looked at");
    expect(said.screen).toContain("One was drawn now as a trial, and thrown away.");
    expect(JSON.parse(readFileSync(ownerFile(), "utf8"))).toEqual({
      ...{ timezone: "Europe/Athens", allow_screenshots: true },
    });
    expect((await command("status")).out).toContain("screenshots: on");
    expect((await command("deny-screenshots")).exit).toBe(0);
    expect(JSON.parse(readFileSync(ownerFile(), "utf8"))).toEqual({ timezone: "Europe/Athens" });
  });
});

describe("the picture", () => {
  it("comes from the program to the owner's chat, and none comes any more after the word is taken back", async () => {
    await command("allow-screenshots", answered("y"));
    await phone.gateway();
    expect(await phone.asks("/screenshot")).toBe(`${REPLY_PREFIX}${say("screenshot_sent", "en")}`);
    const [picture] = phone.channel.pictures();
    expect(picture?.chat_id).toBe(OWNER);
    expect(sizeOf(picture?.bytes ?? new Uint8Array())).toEqual([390, 844]);
    // The browser has left nothing behind.
    const folder = join(phone.shop.at.home, "gateways", "whatsapp", "tmp");
    expect(existsSync(folder) ? readdirSync(folder) : []).toEqual([]);

    await command("deny-screenshots");
    expect(await phone.asks("/οθόνη")).toContain("είναι κλειστές");
    expect(phone.channel.pictures()).toHaveLength(1);
  });

  it("knows how the tasks stand, and no word, command, file or folder of them", async () => {
    await phone.shop.scene([
      bash("echo secret-command > secret-file.txt"),
      says(text("secret-answer")),
    ]);
    const run = await phone.shop.cli(["run", "secret-goal", "-m", "accept-edits"]);
    expect(run.exit, run.screen).toBe(0);
    const { system } = phone.shop.at;
    const project_id = projectId(phone.shop.root);
    const known = await nowOf({
      system,
      projects: async () => [{ project_id, name: "shop", root: phone.shop.root }],
    });
    expect(known.runs[0]).toMatchObject({ state: "succeeded", project: "shop" });
    expect(known.runs[0]?.steps).toEqual([{ tool: "bash", state: "done" }]);
    const strange = await nowOf({ system, projects: async () => [] });
    expect(strange.runs[0]?.project).toBeNull();
    for (const language of ["en", "el"] as const) {
      const page = pageOfNow(strange, language);
      expect(page).not.toContain("secret");
      expect(page).not.toContain(phone.shop.root);
      expect(page).not.toContain(project_id);
      expect(page).toContain("bash");
    }
  });

  it("writes a name that looks like a part of a page as text", () => {
    const runs = [
      {
        state: "running",
        project: `<img src=x>"'&`,
        begun: "now",
        steps: [{ tool: null, state: "works" }],
      },
    ] as const;
    const page = pageOfNow({ ...NOTHING, waiting: 2, runs }, "en");
    expect(page).not.toContain("<img");
    expect(page).toContain("&#60;img src=x&#62;&#34;&#39;&#38;");
    expect(page).toContain("another tool");
    expect(page).toContain("2 questions wait");
  });

  it.each([
    [
      "shows something from it",
      (at: string) => `<img src="${at}/a.png"><link rel="stylesheet" href="${at}/a.css">`,
    ],
    ["leads there", (at: string) => `<meta http-equiv="refresh" content="0;url=${at}/">`],
  ])(
    "is drawn from this one page: another place is not reached when the page %s",
    async (_name, words) => {
      const folder = join(phone.shop.at.home, "drawn");
      let asked = 0;
      const { createServer } = await import("node:http");
      const other = createServer((_request, response) => {
        asked += 1;
        response.end("x");
      });
      await new Promise<void>((done) => other.listen(0, "127.0.0.1", done));
      const { port } = other.address() as { port: number };
      const page = `<!doctype html>${words(`http://127.0.0.1:${port}`)}`;
      const { bytes, mimetype } = await pictureOf(page, folder, AbortSignal.timeout(60_000));
      other.close();
      expect(mimetype).toBe("image/png");
      expect(sizeOf(bytes)).toEqual([390, 844]);
      expect(asked).toBe(0);
      expect(existsSync(folder)).toBe(false);
    },
  );
});
