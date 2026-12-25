/**
 * The channel takes its transport from its caller (seventh brief, point 2). A played transport is made in one place only: the command of the
 * program, in the mode `mock`. A test makes its own with the helper of the tests, which is our own mock transport with the channel's address.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { SimClock } from "@harness/cron";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startWhatsapp } from "../../src/whatsapp/channel.ts";
import { openHome, type TestHome } from "../support/kernel.ts";
import { setWhatsApp } from "./support.ts";

const REPO = fileURLToPath(new URL("../../../../", import.meta.url));
const ASSISTANT = "15555550199";
const OWNER_CHAT = "15555550100@s.whatsapp.net";

/** Every source file of every package that makes a played transport, as a path from the root of the repository. */
function playedMakers(): string[] {
  const found: string[] = [];
  for (const pkg of readdirSync(join(REPO, "packages"))) {
    const src = join(REPO, "packages", pkg, "src");
    if (!existsSync(src)) continue;
    for (const name of readdirSync(src, { recursive: true }).map(String)) {
      if (!name.endsWith(".ts")) continue;
      const file = join(src, name);
      if (readFileSync(file, "utf8").includes("new MockTransport("))
        found.push(relative(REPO, file));
    }
  }
  return found.sort();
}

describe("the transport of the channel is given by its caller", () => {
  let home: TestHome;
  beforeEach(async () => {
    home = await openHome();
    await setWhatsApp(home.owner, true);
  });
  afterEach(async () => {
    await home.close();
  });

  it("without a transport the channel is refused, also in the mode mock: it makes no played transport of its own", async () => {
    // A caller that leaves the transport out: the type asks for it, so the call is cast to show what a caller at run time may do.
    const options = {
      kernel: home.system,
      appHome: home.home,
      env: { APP_GATEWAY_MODE: "mock" },
      clock: new SimClock("2026-12-25T07:00:00Z"),
      url: "http://127.0.0.1:9",
      account: ASSISTANT,
      ownerChat: OWNER_CHAT,
      rules: {
        allowed_senders: [OWNER_CHAT],
        groups_enabled: false,
        allowed_groups: [],
        mention: "@assistant",
        max_replies_per_minute: 50,
      },
      answer: async () => "unused",
      note: () => undefined,
    } as unknown as Parameters<typeof startWhatsapp>[0];
    const outcome = await startWhatsapp(options).then(
      async (channel) => {
        await channel.close();
        return undefined;
      },
      (error: unknown) => error,
    );
    expect(outcome).toMatchObject({ code: "ERR_TRANSPORT_NOT_GIVEN" });
  });

  it("no source of the program makes a played transport, except the command of the program in the mode mock", () => {
    expect(playedMakers()).toEqual(["packages/cli/src/commands/gateway.ts"]);
  });
});
