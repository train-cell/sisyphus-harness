/**
 * The gateway on the played library of the tests, in a workshop of its own (plan §13, H14 P4). The library is the stand-in module, which speaks
 * with a server on this computer: nothing reaches WhatsApp, and no phone is paired. The session is written here as a paired one.
 */
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SystemClock } from "@harness/cron";
import { onTestFinished } from "vitest";
import { answerQuestion, openQuestions } from "../../../gateways/src/core/questions.ts";
import { installStandIn } from "../../../gateways/test/support/standin-library.ts";
import { StandInServer } from "../../../gateways/test/support/whatsapp-server.ts";
import { setWhatsApp } from "../../../gateways/test/whatsapp/support.ts";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { Workshop } from "./workshop.ts";

export const OWNER = "15555550100";
export const ASSISTANT = "15555550199";
export const NUMBERS = { APP_WHATSAPP_OWNER: OWNER, APP_WHATSAPP_ACCOUNT: ASSISTANT };

export async function libraryScene() {
  const server = await StandInServer.start();
  const shop = await Workshop.open({ keepsSecrets: true });
  onTestFinished(async () => {
    await server.close();
    await shop.close();
    await closeReplays();
  });
  await shop.scene([says(text("Καλημέρα σου."))]);
  await setWhatsApp(shop.at.owner, true);
  const session = join(shop.at.home, "gateways", "whatsapp", "session");
  mkdirSync(session, { recursive: true, mode: 0o700 });
  const creds = { registered: true, me: { id: `${ASSISTANT}:1@s.whatsapp.net` } };
  writeFileSync(join(session, "creds.json"), JSON.stringify(creds), { mode: 0o600 });
  chmodSync(session, 0o700);
  installStandIn(shop.at.home, server.url);
  server.goOnline();
  return { shop, server, session, env: { APP_GATEWAY_MODE: "library", ...NUMBERS } };
}

/** How many messages with these words the account has sent. */
export const sentWith = (server: StandInServer, words: string): number =>
  server.sent.filter((one) => JSON.stringify(one.content).includes(words)).length;

/**
 * Does what the owner does after a stop in the middle of a send, when the server had not said yet that it has the message: looks at the phone,
 * and says at the computer whether the message is there. Nobody else can know it.
 */
export async function answerAsOwner(shop: Workshop, server: StandInServer): Promise<void> {
  for (const { outbox_id, begins } of await openQuestions(shop.at.system)) {
    const isThere = sentWith(server, begins.replace(/…$/u, "")) > 0;
    await answerQuestion(
      shop.at.system,
      outbox_id,
      isThere ? "arrived" : "again",
      new SystemClock(),
    );
  }
}
