/**
 * The library mode of the gateway, as a process (plan §13, H14 P4). The library is the stand-in module of the tests, which speaks with a
 * server on this computer: nothing reaches WhatsApp, and no phone is paired. The session is written here as a paired one.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { REPLY_PREFIX } from "../../gateways/src/core/echo.ts";
import { QUESTIONS } from "../../gateways/src/core/questions.ts";
import { installStandIn, pairedCredentials } from "../../gateways/test/support/standin-library.ts";
import { StandInServer } from "../../gateways/test/support/whatsapp-server.ts";
import { setWhatsApp } from "../../gateways/test/whatsapp/support.ts";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { startGatewayProcess } from "./support/gateway-process.ts";
import { Workshop } from "./support/workshop.ts";

/** The fixed file of the stand-in: a test that names it in the environment must not get it loaded. */
const STANDIN_FILE = new URL("../../gateways/test/support/whatsapp-standin.mjs", import.meta.url);
const OWNER = "15555550100";
const ASSISTANT = "15555550199";
const NUMBERS = { APP_WHATSAPP_OWNER: OWNER, APP_WHATSAPP_ACCOUNT: ASSISTANT };

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Γεια σου."))]);
});
afterAll(async () => {
  await shop.close();
  await closeReplays();
});

/** The session of a device that is paired: its folder with the owner's rights, and its credentials, which the test writes as paired. */
function pairedSession(): string {
  const folder = join(shop.at.home, "gateways", "whatsapp", "session");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const file = join(folder, "creds.json");
  writeFileSync(file, JSON.stringify(pairedCredentials(ASSISTANT)), {
    mode: 0o600,
  });
  chmodSync(file, 0o600);
  // The session is taken away again when the test ends, so that the other tests of this file start without it.
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

/**
 * The library mode, started with the stand-in of the tests and the server that the test gives. The stand-in is put into the library folder of
 * the home, as the owner puts the library there; the environment names no file.
 */
function libraryGateway(server: StandInServer) {
  installStandIn(shop.at.home, server.url);
  return startGatewayProcess(shop, {
    APP_GATEWAY_MODE: "library",
    ...NUMBERS,
  });
}

/** How many replies of the channel still wait in the outbox: a reply that went out is closed, and one that did not stays. */
async function waitingReplies(workshop: Workshop): Promise<number> {
  const rows = (await workshop.at.system.call("ledger.outbox_pending", {
    target: "gateway/whatsapp",
    limit: 50,
  })) as unknown as unknown[];
  return rows.length;
}

/** How many questions of the channel wait for the owner: the owner is asked there, and nothing is sent to the chat by itself. */
async function waitingQuestions(workshop: Workshop): Promise<number> {
  const rows = (await workshop.at.system.call("ledger.outbox_pending", {
    target: QUESTIONS,
    limit: 50,
  })) as unknown as unknown[];
  return rows.length;
}

/** The answer that the channel has sent to the owner's chat, as text. */
function answerOf(server: StandInServer, index: number): string {
  const content = server.sent[index]?.content as { text?: string } | undefined;
  return content?.text ?? "";
}

describe("the library mode of the gateway, through the stand-in and the server", () => {
  it("an owner's message gets its answer through the library's socket, with the mode set to library", async () => {
    const server = await StandInServer.start();
    onTestFinished(() => server.close());
    await setWhatsApp(shop.at.owner, true);
    pairedSession();
    server.goOnline();
    const gateway = await libraryGateway(server);
    expect(await gateway.first).toMatchObject({ channels: ["whatsapp"] });
    server.receive("/status");
    await expect.poll(() => server.sent.length, { timeout: 30_000 }).toBeGreaterThan(0);
    expect(answerOf(server, 0).startsWith(REPLY_PREFIX)).toBe(true);
    expect(await gateway.stop()).toBe(0);
  });

  it("an owner whose phone writes under a `@lid` address learns from the log why no answer comes, and gets answers with the alias", async () => {
    const server = await StandInServer.start();
    onTestFinished(() => server.close());
    await setWhatsApp(shop.at.owner, true);
    pairedSession();
    server.goOnline();
    const plugin = join(shop.at.home, "gateways", "whatsapp");
    const log = join(plugin, "whatsapp.log");
    rmSync(log, { force: true });
    const key = { remoteJid: "200000000000001@lid", remoteJidAlt: `${OWNER}@s.whatsapp.net` };
    const before = await libraryGateway(server);
    expect(await before.first).toMatchObject({ channels: ["whatsapp"] });
    server.receive("/status", { key });
    server.receive("/status", { key: { ...key, participant: `${OWNER}@s.whatsapp.net` } });
    await expect
      .poll(() => (existsSync(log) ? readFileSync(log, "utf8") : ""), { timeout: 30_000 })
      .toMatch(/ERR_LID_WITHOUT_ALIAS\n[\s\S]*ERR_LID_WITHOUT_ALIAS\n/);
    expect(server.sent).toHaveLength(0);
    // The line and the terminal say why, and neither of them names a number.
    const lines = before
      .said()
      .split("\n")
      .filter((line) => line.includes("ERR_LID_WITHOUT_ALIAS"));
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join("\n")).toContain("aliases in owner.json");
    expect(`${lines.join("\n")}${readFileSync(log, "utf8")}`).not.toMatch(/\d{7}/u);
    expect(await before.stop()).toBe(0);

    const file = join(plugin, "owner.json");
    writeFileSync(file, JSON.stringify({ aliases: { "lid:200000000000001": OWNER } }), {
      mode: 0o600,
    });
    onTestFinished(() => rmSync(file, { force: true }));
    const after = await libraryGateway(server);
    expect(await after.first).toMatchObject({ channels: ["whatsapp"] });
    server.receive("/status", { key });
    await expect.poll(() => server.sent.length, { timeout: 30_000 }).toBe(1);
    expect(answerOf(server, 0).startsWith(REPLY_PREFIX)).toBe(true);
    expect(await after.stop()).toBe(0);
  });

  it("the environment names no library: a file named there is not loaded, and the owner is told where the library goes", async () => {
    const server = await StandInServer.start();
    onTestFinished(() => server.close());
    await setWhatsApp(shop.at.owner, true);
    pairedSession();
    server.goOnline();
    // The library is not in its place. The file that the environment names is the stand-in, and it must not be loaded from there.
    rmSync(join(shop.at.home, "gateways", "whatsapp", "library"), { recursive: true, force: true });
    onTestFinished(() => {
      installStandIn(shop.at.home, server.url);
    });
    const started = await startGatewayProcess(shop, {
      APP_GATEWAY_MODE: "library",
      APP_WHATSAPP_LIBRARY_MODULE: fileURLToPath(STANDIN_FILE),
      ...NUMBERS,
    });
    // The first line of the program's output is its answer: an error that names the library and its place, and no connection.
    expect(JSON.stringify(started.first)).toContain("not installed");
    expect(JSON.stringify(started.first)).toContain("library");
    expect(server.connections).toBe(0);
  });

  it("a connection that is cut is opened again, and the next message is answered", async () => {
    const server = await StandInServer.start();
    onTestFinished(() => server.close());
    await setWhatsApp(shop.at.owner, true);
    pairedSession();
    server.goOnline();
    const gateway = await libraryGateway(server);
    expect(await gateway.first).toMatchObject({ channels: ["whatsapp"] });
    server.receive("/status");
    await expect.poll(() => server.sent.length, { timeout: 30_000 }).toBe(1);
    server.cut();
    // The first pause after a cut is one second; the new connection then opens by itself. A message that comes before it is not
    // delivered to it: the test waits for the second connection, and only then sends.
    await expect.poll(() => server.connections, { timeout: 30_000 }).toBe(2);
    server.receive("/status");
    await expect.poll(() => server.sent.length, { timeout: 30_000 }).toBe(2);
    expect(answerOf(server, 1).startsWith(REPLY_PREFIX)).toBe(true);
    expect(await gateway.stop()).toBe(0);
  });

  it("a logged-out account is said so once, the connection stays closed, and the session is kept", async () => {
    const server = await StandInServer.start();
    onTestFinished(() => server.close());
    await setWhatsApp(shop.at.owner, true);
    const folder = pairedSession();
    server.goOnline();
    const gateway = await libraryGateway(server);
    expect(await gateway.first).toMatchObject({ channels: ["whatsapp"] });
    server.logout();
    await expect.poll(() => gateway.said(), { timeout: 30_000 }).toContain("logged out");
    server.receive("/status");
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(server.sent).toHaveLength(0);
    expect(JSON.parse(readFileSync(join(folder, "creds.json"), "utf8"))).toEqual(
      pairedCredentials(ASSISTANT),
    );
    expect(await gateway.stop()).toBe(0);
  });
  it("a session folder that others can open is refused in one sentence, before anything is read, and nothing in it is changed", async () => {
    const server = await StandInServer.start();
    onTestFinished(() => server.close());
    await setWhatsApp(shop.at.owner, true);
    const folder = pairedSession();
    const file = join(folder, "creds.json");
    chmodSync(folder, 0o755);
    const before = readFileSync(file, "utf8");
    installStandIn(shop.at.home, server.url);
    server.goOnline();
    const started = await startGatewayProcess(shop, { APP_GATEWAY_MODE: "library", ...NUMBERS });
    expect(JSON.stringify(started.first)).toContain("can be opened by others");
    expect(server.connections).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(before);
    expect((statSync(folder).mode & 0o777).toString(8)).toBe("755");
  });

  it("a session file that is cut in the middle is kept: one sentence says so, and nothing connects", async () => {
    const server = await StandInServer.start();
    onTestFinished(() => server.close());
    await setWhatsApp(shop.at.owner, true);
    const file = join(pairedSession(), "creds.json");
    const whole = readFileSync(file, "utf8");
    writeFileSync(file, whole.slice(0, Math.floor(whole.length / 2)), { mode: 0o600 });
    const cut = readFileSync(file, "utf8");
    installStandIn(shop.at.home, server.url);
    server.goOnline();
    const started = await startGatewayProcess(shop, { APP_GATEWAY_MODE: "library", ...NUMBERS });
    expect(JSON.stringify(started.first)).toContain(
      "the session file could not be read; pair again at the terminal",
    );
    expect(server.connections).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(cut);
  });

  it("our own answer that comes back as an echo is not answered again, and its confirmation closes the reply", async () => {
    const server = await StandInServer.start();
    onTestFinished(() => server.close());
    await setWhatsApp(shop.at.owner, true);
    pairedSession();
    server.goOnline();
    const gateway = await libraryGateway(server);
    expect(await gateway.first).toMatchObject({ channels: ["whatsapp"] });
    server.receive("/status");
    await expect.poll(() => server.sent.length, { timeout: 30_000 }).toBe(1);
    const answer = server.sent[0];
    // Two echoes: the first has the ID of the answer, the second has a new ID, so only the text of the reply, with its own marker, can
    // tell it is ours. The socket's own-message check (mapRaw) refuses both before the channel sees them.
    server.echo(answer?.id ?? "", answerOf(server, 0));
    server.echo("WA-echo-fresh", answerOf(server, 0));
    // The owner's next message comes after the echo on the same connection, and the channel takes the messages in their order: when its
    // answer is out, the echo has had its turn. A second answer to the echo would come before it, and would make three.
    server.receive("/status");
    await expect
      .poll(
        () =>
          server.sent.length >= 2 &&
          answerOf(server, server.sent.length - 1).includes("Connections"),
        { timeout: 30_000 },
      )
      .toBe(true);
    // Every reply has closed when no row waits: the send is recorded before its row closes. Only then is the count of sends final, so an
    // answer to the echo that goes out after the owner's answer is counted too.
    await expect.poll(() => waitingReplies(shop), { timeout: 30_000 }).toBe(0);
    expect(server.sent).toHaveLength(2);
    expect(await gateway.stop()).toBe(0);
  });

  it("a reply that the server refuses stays in the outbox, and after a restart the owner is asked instead of a second send", async () => {
    const server = await StandInServer.start();
    onTestFinished(() => server.close());
    await setWhatsApp(shop.at.owner, true);
    pairedSession();
    server.goOnline();
    server.refuseSends = true;
    const first = await libraryGateway(server);
    expect(await first.first).toMatchObject({ channels: ["whatsapp"] });
    server.receive("/status");
    // The server refuses the send. The reply must then still be in the outbox: a reply that is closed after a refusal is lost. The short
    // pause lets the worker finish the pass that met the refusal before the outbox is read.
    await expect.poll(() => server.refusals, { timeout: 60_000 }).toBeGreaterThanOrEqual(1);
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    expect(await waitingReplies(shop)).toBe(1);
    expect(server.sent).toHaveLength(0);
    expect(await first.stop()).toBe(0);
    server.refuseSends = false;
    const second = await libraryGateway(server);
    expect(await second.first).toMatchObject({ channels: ["whatsapp"] });
    // After a send that threw, the channel cannot say whether the answer arrived. So nothing is sent again by itself: the owner is asked
    // (a question that waits for the owner), and the reply stays in the outbox until the owner answers.
    await expect.poll(() => waitingQuestions(shop), { timeout: 60_000 }).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    expect(server.sent).toHaveLength(0);
    expect(await waitingReplies(shop)).toBe(1);
    expect(await second.stop()).toBe(0);
  });
});
