/**
 * A phone at the command `web`, from the offer to its withdrawal (plan Appendix C "Pairing", "Home network"). The whole way goes through
 * what the command gives its server: its own ways to the kernel, a run that asks, and a phone that answers over HTTPS. The home listener is
 * at 127.0.0.1 there, because the guard of the test run stops every connection to another address, also to one of this computer. The program
 * itself is started with a real address of this computer, and is asked over its local listener whether a phone could come in.
 */
import { existsSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { chooseHomeAddress, startWeb, type WebServer } from "@harness/bff";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  isDoneWithin,
  Phone,
  type TestCertificate,
  testCertificate,
  typeWords,
} from "../../../bff/test/support/home.ts";
import { ALL, Browser, codeOf, dataOf, PAGE } from "../../../bff/test/support/web.ts";
import { says, text } from "../../../runtime/test/support/replay.ts";
import { portsOf } from "../../src/web/ports.ts";
import { siteOf } from "../../src/web/site.ts";
import { projectAt } from "../../src/work/project.ts";
import { signedIn, startPage, stopPages } from "../support/web-page.ts";
import { bash, Workshop } from "../support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Έτοιμο."))]);
}, 120_000);
afterAll(async () => {
  await stopPages();
  await shop.close();
});

/** An address of this computer that the command takes for the home network, or none. */
function addressHere(): string | undefined {
  const here = networkInterfaces();
  const all = Object.values(here).flatMap((list) => list ?? []);
  return all
    .map(({ address }) => address)
    .find((address) => {
      try {
        return chooseHomeAddress(address, here).address === address;
      } catch {
        // intentionally ignored: this address is not one for a home network, and the next one is tried
        return false;
      }
    });
}
const address = addressHere();

// A computer without such an address has no home network that could be opened.
describe.skipIf(address === undefined)("the program with an address on the home network", () => {
  it("says where it is, has the way in for a phone, and gives the words", async () => {
    const { cert, key } = testCertificate(address);
    const [certFile, keyFile] = [join(shop.at.home, "cert.pem"), join(shop.at.home, "key.pem")];
    writeFileSync(certFile, cert);
    writeFileSync(keyFile, key, { mode: 0o600 });
    const home = ["--home-lan", address ?? "", "--home-port", "0"];
    const page = await startPage(shop, [...home, "--cert", certFile, "--key", keyFile]);
    expect(new URL(page.homeOrigin ?? "").hostname).toBe(address);
    const owner = await signedIn(page);
    const { data } = (await (await owner("/api/v1/capabilities")).json()) as {
      data: { available: { path: string }[] };
    };
    expect(data.available.map(({ path }) => path)).toContain("/api/v1/devices/pair/redeem");
    const offer = await owner("/api/v1/devices/pair", { method: "POST", body: {} });
    expect(offer.status).toBe(201);
  }, 60_000);
});

describe("a phone at the command", () => {
  let certificate: TestCertificate;
  let server: WebServer;
  let owner: Browser;
  let end: () => Promise<void>;
  beforeAll(async () => {
    certificate = testCertificate();
    const io = { env: shop.env, interrupted: new AbortController().signal };
    const found = await projectAt(shop.root, shop.env);
    const site = siteOf(shop.at.home, { env: shop.env, root: found.ref.root });
    const home = { address: "127.0.0.1", port: 0, cert: certificate.cert, key: certificate.key };
    server = await startWeb({ ports: portsOf(io, found, site), page: PAGE, port: 0, home });
    end = async () => {
      await server.close();
      await site.close();
    };
    owner = await Browser.signIn(server, ALL);
  }, 60_000);
  afterAll(() => end());

  /** A phone may ask 120 times a minute, so it does not look more often. */
  const SLOWLY = { timeout: 60_000, interval: 1_000 };
  let commands = 0;
  const command_id = () => `cmd-real-phone-${++commands}`;
  const devices = async () => (await shop.at.owner.call("trust.device_list", {})).devices;
  async function phoneFor(wish: object, name: string): Promise<Phone> {
    const { words } = dataOf<{ words: string }>(await owner.post("/devices/pair", wish));
    const paired = await typeWords(server, certificate, words, name);
    expect(paired.status, paired.text).toBe(201);
    return new Phone(server, certificate, paired);
  }

  it("is offered, comes in, reads, says yes to a run, and is out after its withdrawal", async () => {
    const phone = await phoneFor({ acts_for_owner: true }, "real-phone");
    expect((await phone.ask("GET", "/sessions")).status).toBe(200);
    await shop.modelSays([bash("touch b.txt"), says(text("Έτοιμο."))]);
    const wish = { command_id: command_id(), goal: "Φτιάξε το b.txt", mode: "ask" };
    const { run_id } = dataOf<{ run_id: string }>(await owner.post("/runs", wish));
    let asked: { approval_id: string; decision_revision: number; payload_sha256: string }[] = [];
    await expect
      .poll(async () => {
        asked = (await phone.read<{ questions: typeof asked }>("/approvals")).questions;
        return asked.length;
      }, SLOWLY)
      .toBe(1);
    const [question] = asked;
    const yes = await phone.ask("POST", `/approvals/${question?.approval_id}/approve`, {
      command_id: command_id(),
      expected_revision: question?.decision_revision,
      payload_sha256: question?.payload_sha256,
    });
    expect(yes.status, yes.text).toBe(200);
    const stateOf = async () =>
      (await phone.read<{ run: { state: string } }>(`/runs/${run_id}`)).run.state;
    await expect.poll(stateOf, SLOWLY).toBe("succeeded");
    expect(existsSync(shop.inProject("b.txt"))).toBe(true);

    const dropped = await owner.change("DELETE", `/devices/${phone.id}`, {
      command_id: command_id(),
    });
    expect(dropped.status).toBe(200);
    expect((await phone.ask("GET", "/sessions")).status).toBe(401);
    expect((await devices()).map(({ device_id }) => device_id)).not.toContain(phone.id);
  }, 180_000);

  it("is seen in the terminal, which lets it answer, takes that back, and withdraws it", async () => {
    const phone = await phoneFor({}, "terminal-phone");
    const listed = async () => {
      const said = await shop.cli(["devices", "--json"]);
      expect(said.exit, said.err).toBe(0);
      const { devices: all } = JSON.parse(said.out) as {
        devices: { device_id: string; name: string; acts_for_owner: boolean }[];
      };
      return all.find(({ device_id }) => device_id === phone.id);
    };
    expect(await listed()).toMatchObject({ name: "terminal-phone", acts_for_owner: false });
    expect((await shop.cli(["devices", "allow", phone.id])).exit).toBe(0);
    expect(await listed()).toMatchObject({ acts_for_owner: true });
    expect((await shop.cli(["devices", "disallow", phone.id])).exit).toBe(0);
    expect(await listed()).toMatchObject({ acts_for_owner: false });

    const { runs } = await owner.read<{ runs: { run_id: string }[] }>("/runs");
    const stream = await phone.open(`/runs/${runs[0]?.run_id}/events`);
    expect(stream.status).toBe(200);
    expect((await shop.cli(["devices", "remove", phone.id])).exit).toBe(0);
    const after = await phone.ask("GET", "/sessions");
    expect([after.status, codeOf(after)]).toEqual([401, "ERR_SESSION"]);
    expect(await isDoneWithin(1_000, stream.ended)).toBe(true);
    expect(await listed()).toBeUndefined();
    const unknown = await shop.cli(["devices", "remove", "dev_unknown"]);
    expect(unknown.exit).not.toBe(0);
  }, 120_000);
});
