/**
 * The WhatsApp channel from the `gateway` command, in processes of their own (plan §13, H14, R48): the set-up that stops before the pairing,
 * the status, the mock mode of the channel with an owner's message in and an answer out, the exit when the library is missing, and the
 * removal that asks first. A real kernel is used, and the played transport runs on this computer: nothing leaves it.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { REPLY_PREFIX } from "../../gateways/src/core/echo.ts";
import { type FakeChannel, startFakeChannel } from "../../gateways/test/support/fake-channel.ts";
import { pairedCredentials } from "../../gateways/test/support/standin-library.ts";
import { setWhatsApp } from "../../gateways/test/whatsapp/support.ts";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { PROGRAM, startGatewayProcess } from "./support/gateway-process.ts";
import { Workshop } from "./support/workshop.ts";

const OWNER = "15555550100";
const ASSISTANT = "15555550199";
const OWNER_ID = `${OWNER}@s.whatsapp.net`;
const NUMBERS = { APP_WHATSAPP_OWNER: OWNER, APP_WHATSAPP_ACCOUNT: ASSISTANT };

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
  // A project folder of its own: the gateway starts in one, and its free text is a run there.
  await shop.scene([says(text("Γεια σου."))]);
});
afterAll(async () => {
  await shop.close();
  await closeReplays();
});

/**
 * One run of the program to its end: its code, and what it printed. A question of the program is answered with `answer` once the question
 * is on the screen: the answer that comes before it is lost, as it is at a terminal.
 */
function runCli(
  words: readonly string[],
  env: Record<string, string> = {},
  answer?: string,
): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((done) => {
    const child = spawn(process.execPath, [PROGRAM, ...words], {
      cwd: shop.root,
      env: { ...process.env, ...shop.env, ...env },
    });
    let out = "";
    let err = "";
    let answered = false;
    const onPiece = () => {
      if (answer === undefined || answered || !`${out}${err}`.includes("[y/N]")) return;
      answered = true;
      child.stdin.end(`${answer}\n`);
    };
    child.stdout.on("data", (piece) => {
      out += String(piece);
      onPiece();
    });
    child.stderr.on("data", (piece) => {
      err += String(piece);
      onPiece();
    });
    child.once("close", (code) => done({ code, out, err }));
    if (answer === undefined) child.stdin.end();
  });
}

let channel: FakeChannel;
const from = (text: string) => ({
  channel: "whatsapp",
  account: ASSISTANT,
  message_id: `WA-${text}`,
  sender_id: OWNER_ID,
  chat_id: OWNER_ID,
  chat_kind: "private",
  kind: "text",
  text,
  received_at: "2026-12-25T07:00:00Z",
});

describe("the WhatsApp channel of the owner, from the command", () => {
  it("setup says what is still to do, stops before the pairing, and creates no folder", async () => {
    const run = await runCli(["gateway", "whatsapp", "setup", "--json"]);
    expect(run.code).toBe(0);
    expect(JSON.parse(run.out)).toMatchObject({ stoppedAt: "pairing" });
    expect(existsSync(join(shop.at.home, "gateways", "whatsapp"))).toBe(false);
  });

  it("setup takes --wait SECONDS for the pairing, from 30 to 600: another value is refused, and 600 is taken", async () => {
    const refused = await runCli(["gateway", "whatsapp", "setup", "--wait", "5", "--json"]);
    expect(refused.code).not.toBe(0);
    expect(`${refused.out}${refused.err}`).toContain("30 to 600");
    const taken = await runCli(["gateway", "whatsapp", "setup", "--wait", "600", "--json"]);
    expect(taken.code).toBe(0);
    // With --json nothing is paired, whatever the time is.
    expect(JSON.parse(taken.out)).toMatchObject({ pairing: expect.any(String) });
  });

  it("status says the channel is off, that no numbers are given, and that the library is not checked, because the channel is off", async () => {
    const run = await runCli(["gateway", "whatsapp", "status", "--json"]);
    expect(run.code).toBe(0);
    // The library is not looked for while the channel is off: "not installed" would say a fact that nobody has checked.
    expect(JSON.parse(run.out)).toEqual({
      on: false,
      numbers: false,
      library: "not checked",
      version: null,
      paired: false,
      connected: false,
      answers_for_owner: false,
      waiting: 0,
      // Nobody has named a project for the phone, and no picture may leave.
      projects: [],
      screenshots: false,
    });
  });

  it("status reads the owner's number and the account from the owner's file when the environment gives none", async () => {
    await setWhatsApp(shop.at.owner, true);
    const folder = join(shop.at.home, "gateways", "whatsapp");
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeFileSync(
      join(folder, "owner.json"),
      JSON.stringify({ owner: "15555550101", account: "15555550102" }),
      {
        mode: 0o600,
      },
    );
    // The shop is shared by the tests of this file: the owner's file is taken away again, so the others start as before.
    onTestFinished(() => rmSync(join(folder, "owner.json"), { force: true }));
    const run = await runCli(["gateway", "whatsapp", "status", "--json"]);
    expect(run.code).toBe(0);
    expect(JSON.parse(run.out)).toMatchObject({ numbers: true });
  });

  it("status with the channel on says the library is not installed here, and that nothing is paired or connected", async () => {
    await setWhatsApp(shop.at.owner, true);
    const run = await runCli(["gateway", "whatsapp", "status", "--json"]);
    expect(run.code).toBe(0);
    expect(JSON.parse(run.out)).toMatchObject({
      on: true,
      library: "not installed",
      version: null,
      paired: false,
      connected: false,
    });
  });

  it("status says a session is paired when its credentials say so, and that it is not connected while no gateway runs", async () => {
    await setWhatsApp(shop.at.owner, true);
    const session = join(shop.at.home, "gateways", "whatsapp", "session");
    mkdirSync(session, { recursive: true, mode: 0o700 });
    writeFileSync(join(session, "creds.json"), JSON.stringify(pairedCredentials("15555550199")), {
      mode: 0o600,
    });
    const run = await runCli(["gateway", "whatsapp", "status", "--json"]);
    expect(run.code).toBe(0);
    expect(JSON.parse(run.out)).toMatchObject({ paired: true, connected: false });
  });

  it("in the mock mode, a message of the owner is answered, and SIGTERM ends the process cleanly", async () => {
    await setWhatsApp(shop.at.owner, true);
    channel = await startFakeChannel();
    onTestFinished(() => channel.close());
    const gateway = await startGatewayProcess(shop, {
      APP_GATEWAY_MODE: "mock",
      APP_WHATSAPP_MOCK_URL: channel.url,
      ...NUMBERS,
    });
    expect(await gateway.first).toMatchObject({ channels: ["whatsapp"] });
    channel.push(from("/status"));
    await expect.poll(() => channel.arrived().length, { timeout: 30_000 }).toBeGreaterThan(0);
    expect(channel.arrived()[0]?.text.startsWith(REPLY_PREFIX)).toBe(true);
    expect(await gateway.stop()).toBe(0);
    expect(gateway.said()).toContain("it is closed");
  });

  it("what the channel refuses is a line in the log of the plugin, for the owner alone, without a word or a number of the person", async () => {
    await setWhatsApp(shop.at.owner, true);
    channel = await startFakeChannel();
    onTestFinished(() => channel.close());
    const gateway = await startGatewayProcess(shop, {
      APP_GATEWAY_MODE: "mock",
      APP_WHATSAPP_MOCK_URL: channel.url,
      ...NUMBERS,
    });
    await gateway.first;
    const stranger = "15555550177@s.whatsapp.net";
    channel.push({
      ...from("καλημέρα από άγνωστο"),
      message_id: "WA-stranger",
      sender_id: stranger,
      chat_id: stranger,
    });
    const log = join(shop.at.home, "gateways", "whatsapp", "whatsapp.log");
    const written = () => (existsSync(log) ? readFileSync(log, "utf8") : "");
    await expect.poll(written, { timeout: 30_000 }).toContain("message_refused unknown_sender");
    expect(written()).not.toMatch(/καλημέρα|15555550177/);
    expect(statSync(log).mode & 0o777).toBe(0o600);
    expect(await gateway.stop()).toBe(0);
  });

  it("in the library mode without the library, the gateway says what is missing, with the next step, and ends with exit 6", async () => {
    await setWhatsApp(shop.at.owner, true);
    const run = await runCli(["gateway", "--json", "--port", "0", "--hooks-port", "0"], {
      APP_GATEWAY_MODE: "library",
      ...NUMBERS,
    });
    expect(run.code).toBe(6);
    expect(run.err).toContain("not installed");
    expect(run.err).toContain("gateway whatsapp status");
  });

  it("remove asks first: a no keeps the folder, and a yes takes the device back and deletes only that folder", async () => {
    const folder = join(shop.at.home, "gateways", "whatsapp");
    const other = join(shop.at.home, "gateways", "other");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "device.json"), "{}");
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, "keep.txt"), "kept");
    const remove = ["gateway", "whatsapp", "remove"];
    const answered = (answer: string) =>
      shop.cli(remove, { isTerminal: true, replies: [["Take the WhatsApp device back", answer]] });
    // A yes out of a pipe is nobody's: the question is not even asked there.
    expect((await runCli(remove, {}, "yes")).code).toBe(3);
    expect((await answered("no")).exit).toBe(0);
    expect(existsSync(join(folder, "device.json"))).toBe(true);
    const yes = await answered("yes");
    expect(yes.exit).toBe(0);
    expect(yes.out + yes.err).toContain("taken back");
    expect(existsSync(folder)).toBe(false);
    expect(readFileSync(join(other, "keep.txt"), "utf8")).toBe("kept");
  });
});
