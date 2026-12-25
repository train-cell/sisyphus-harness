/**
 * The WhatsApp channel from the `gateway` command, in processes of their own (plan §13, H14, R48): the set-up that stops before the pairing,
 * the status, the mock mode of the channel with an owner's message in and an answer out, the exit when the library is missing, and the
 * removal that asks first. A real kernel is used, and the played transport runs on this computer: nothing leaves it.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { REPLY_PREFIX } from "../../gateways/src/core/echo.ts";
import { type FakeChannel, startFakeChannel } from "../../gateways/test/support/fake-channel.ts";
import { setWhatsApp } from "../../gateways/test/whatsapp/support.ts";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { Workshop } from "./support/workshop.ts";

const PROGRAM = resolve(import.meta.dirname, "../src/bin.ts");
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

/** The channel of the gateway, in a process until it is stopped. Its first line is its result. */
async function startGateway(env: Record<string, string>) {
  const child = spawn(
    process.execPath,
    [PROGRAM, "gateway", "--json", "--port", "0", "--hooks-port", "0", "--project", shop.root],
    { cwd: shop.root, env: { ...process.env, ...shop.env, ...env } },
  );
  const ended = new Promise<number | null>((done) => child.once("close", done));
  let all = "";
  child.stdout.on("data", (piece) => {
    all += String(piece);
  });
  child.stderr.on("data", (piece) => {
    all += String(piece);
  });
  const first = await Promise.race([
    new Promise<Record<string, unknown>>((done) =>
      createInterface({ input: child.stdout }).once("line", (line) =>
        done(JSON.parse(line) as Record<string, unknown>),
      ),
    ),
    ended.then((code) => Promise.reject(new Error(`it ended with ${code}: ${all}`))),
  ]);
  const stop = (): Promise<number | null> => {
    child.kill("SIGTERM");
    return ended;
  };
  onTestFinished(async () => {
    await stop();
  });
  return { first, stop, said: () => all };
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

  it("status says the channel is off, that no numbers are given, and that the library is not installed", async () => {
    const run = await runCli(["gateway", "whatsapp", "status", "--json"]);
    expect(run.code).toBe(0);
    expect(JSON.parse(run.out)).toEqual({ on: false, numbers: false, library: "not installed" });
  });

  it("in the mock mode, a message of the owner is answered, and SIGTERM ends the process cleanly", async () => {
    await setWhatsApp(shop.at.owner, true);
    channel = await startFakeChannel();
    onTestFinished(() => channel.close());
    const gateway = await startGateway({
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
    expect((await runCli(["gateway", "whatsapp", "remove"], {}, "no")).code).toBe(0);
    expect(existsSync(join(folder, "device.json"))).toBe(true);
    const yes = await runCli(["gateway", "whatsapp", "remove"], {}, "yes");
    expect(yes.code).toBe(0);
    expect(yes.out + yes.err).toContain("taken back");
    expect(existsSync(folder)).toBe(false);
    expect(readFileSync(join(other, "keep.txt"), "utf8")).toBe("kept");
  });
});
