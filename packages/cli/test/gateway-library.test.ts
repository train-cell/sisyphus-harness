/**
 * The library mode of the gateway, as a process (plan §13, H14 P4). The library is the stand-in module of the tests, which speaks with a
 * server on this computer: nothing reaches WhatsApp, and no phone is paired. The session is written here as a paired one.
 */
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { REPLY_PREFIX } from "../../gateways/src/core/echo.ts";
import { installStandIn } from "../../gateways/test/support/standin-library.ts";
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
  writeFileSync(
    file,
    JSON.stringify({ registered: true, me: { id: `${ASSISTANT}:1@s.whatsapp.net` } }),
    {
      mode: 0o600,
    },
  );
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
    expect(JSON.parse(readFileSync(join(folder, "creds.json"), "utf8"))).toMatchObject({
      registered: true,
    });
    expect(await gateway.stop()).toBe(0);
  });
});
