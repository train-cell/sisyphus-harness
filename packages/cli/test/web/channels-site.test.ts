/**
 * The messenger channel and the voice on the page of this computer (plan §13, Appendix C), on their whole way: the page's server, the command
 * line's part, the kernel, and the programs that are started. stands in: the WhatsApp library with a server of this computer, and the speech
 * program that the owner installs. No phone is paired with WhatsApp, and nothing reaches it.
 */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { JobView, Spoken, WhatsAppPairing, WhatsAppStatus } from "@harness/bff/wire";
import { VOICE_FLAGS } from "@harness/gateways";
import { pluginFolder } from "@harness/gateways/whatsapp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { codeOf, dataOf } from "../../../bff/test/support/web.ts";
import { installStandIn } from "../../../gateways/test/support/standin-library.ts";
import { StandInServer } from "../../../gateways/test/support/whatsapp-server.ts";
import { setWhatsApp } from "../../../gateways/test/whatsapp/support.ts";
import {
  args,
  call,
  calls,
  closeReplays,
  says,
  text,
} from "../../../runtime/test/support/replay.ts";
import { type PageInside, pageInside } from "../support/page-inside.ts";
import { Workshop } from "../support/workshop.ts";

const SPEECH = fileURLToPath(
  new URL("../../../gateways/test/support/speech-stand-in.mjs", import.meta.url),
);
const SLOWLY = { timeout: 30_000 };
let shop: Workshop;
let page: PageInside;
let server: StandInServer;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Έτοιμο."))]);
  server = await StandInServer.start();
  const APP_VOICE_PROGRAM = JSON.stringify({ command: [process.execPath, SPEECH] });
  page = await pageInside(shop, { env: { APP_VOICE_PROGRAM } });
}, 60_000);
afterAll(async () => {
  await page.close();
  await server.close();
  await closeReplays();
  await shop.close();
});

describe("the messenger channel", () => {
  const status = () => page.owner.read<WhatsAppStatus>("/gateways/whatsapp/status");
  const pair = (more: object = {}) =>
    page.owner.post("/gateways/whatsapp/pair", { command_id: randomUUID(), ...more });

  it("is off, and a pairing is refused with the step that comes first: the switch, then the library", async () => {
    expect(await status()).toMatchObject({
      ...{ on: false, numbers: false, library: "not_checked", paired: false, connected: false },
      ...{ answers_for_owner: false, waiting: 0, pairing: null },
    });
    const off = await pair();
    expect([off.status, codeOf(off)]).toEqual([409, "ERR_PAIRING"]);
    expect(off.text).toContain("gateway.whatsapp on");
    await setWhatsApp(shop.at.owner, true);
    expect(await status()).toMatchObject({ on: true, library: "not_installed" });
    const { library_command } = await status();
    const bare = await pair();
    expect([bare.status, codeOf(bare)]).toEqual([409, "ERR_PAIRING"]);
    expect(JSON.parse(bare.text).error.message).toContain(library_command);
    // Nothing was begun, and no folder of a session was made.
    expect(existsSync(join(pluginFolder(shop.at.home), "session"))).toBe(false);
    expect((await status()).pairing).toBeNull();
  }, 60_000);

  it("shows the code of a pairing to the owner, ends it on their word, and says when a phone has taken it", async () => {
    server.goOnline();
    installStandIn(shop.at.home, server.url);
    expect(await status()).toMatchObject({ library: "installed", paired: false });
    const { pairing } = dataOf<{ pairing: WhatsAppPairing }>(await pair());
    expect(pairing).toMatchObject({ state: "waiting", code: null });
    await expect.poll(() => server.connections, SLOWLY).toBe(1);
    server.showQr("2@abcDEF+/=,ghi,jkl");
    await expect
      .poll(async () => (await status()).pairing?.code, SLOWLY)
      .toBe("2@abcDEF+/=,ghi,jkl");
    const stopped = dataOf<{ pairing: WhatsAppPairing }>(await pair({ stop: true }));
    expect(stopped.pairing).toMatchObject({ state: "stopped", code: null });
    expect(await status()).toMatchObject({ paired: false, pairing: { state: "stopped" } });

    await pair();
    await expect.poll(() => server.connections, SLOWLY).toBe(2);
    server.acceptPairing();
    await expect.poll(async () => (await status()).pairing?.state, SLOWLY).toBe("paired");
    expect(await status()).toMatchObject({ paired: true, connected: false });
    // A device that is there is not paired a second time.
    const again = await pair();
    expect([again.status, codeOf(again)]).toEqual([409, "ERR_PAIRING"]);
    // The command says the same of the channel as the page.
    const said = (await shop.cli(["gateway", "whatsapp", "status", "--json"])).json();
    expect(said).toMatchObject({ on: true, library: "installed", paired: true, waiting: 0 });
  }, 90_000);
});

describe("an answer read aloud", () => {
  const speak = async (more: object = {}): Promise<Spoken> => {
    const wish = { command_id: randomUUID(), text: "Η δουλειά έγινε.", ...more };
    const answer = await page.owner.post("/voice/speak", wish);
    expect(answer.status, answer.text).toBe(200);
    return dataOf<Spoken>(answer);
  };

  it("is silent until the owner turns the voice on, and then has the sound of the program", async () => {
    expect(await speak()).toEqual({ kind: "text", code: "ERR_VOICE_OFF" });
    await shop.at.owner.call("flags.set", {
      flag_id: VOICE_FLAGS.speak.flag_id,
      model_id: "*",
      value: { kind: "switch", value: true },
      default_value: { kind: "switch", value: false },
      proven_benefit: false,
    });
    const said = await speak();
    if (said.kind !== "sound") throw new Error(said.code);
    expect(said.form).toBe("ogg");
    expect(Buffer.from(said.data, "base64").toString("utf8")).toBe("sound:Η δουλειά έγινε.");
    // A browser that plays no Ogg gets the other form.
    expect(await speak({ form: "wav" })).toMatchObject({ kind: "sound", form: "wav" });
    for (const wrong of [{ form: "mp3" }, { text: "" }, { text: "α".repeat(4_001) }]) {
      const refused = await page.owner.post("/voice/speak", {
        ...{ command_id: randomUUID(), text: "ναι" },
        ...wrong,
      });
      expect(refused.status, JSON.stringify(wrong).slice(0, 40)).toBe(400);
    }
  }, 60_000);
});

describe("the commands in the background", () => {
  it("are listed with the run that began them and how they ended", async () => {
    const jobs = async () =>
      (await page.owner.read<{ jobs: readonly JobView[] }>("/jobs?limit=5")).jobs;
    expect(await jobs()).toEqual([]);
    await shop.modelSays([
      calls(call("c1", "bash"), args({ command: "echo γεια; exit 3", background: true })),
      says(text("Τρέχει.")),
      // The model is asked once more only when the command ends after that answer.
      says(text("Τελείωσε.")),
    ]);
    const going = shop.cli([
      ...["run", "Τρέξε το", "--json", "-m", "accept-edits", "--wait-minutes", "2"],
    ]);
    expect((await shop.cli(["approve", await shop.questionCode(), "--yes"])).exit).toBe(0);
    const { run_id } = (await going).json() as { run_id: string };
    await expect.poll(async () => (await jobs())[0]?.state, SLOWLY).toBe("ended");
    const [job, ...others] = await jobs();
    expect(others).toEqual([]);
    expect(job).toMatchObject({ run_id, end: "exited", code: 3 });
    expect(job?.title).toContain("echo γεια");
    // Four Greek letters of two bytes each, and the end of the line.
    expect(job?.printed_bytes).toBe(9);
    const other = await page.owner.read<{ jobs: unknown[] }>("/jobs?session=somebody-else");
    expect(other.jobs).toEqual([]);
  }, 90_000);
});
