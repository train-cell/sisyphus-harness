/**
 * The build gate of the gateway: "the core works fully with the plugin removed" (plan §13, M6). The test makes an installation that has every
 * package and no folder `gateways/src/whatsapp`, and starts the program from there, as a person would who has deleted that folder.
 */
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { startGatewayProcess } from "./support/gateway-process.ts";
import { Workshop } from "./support/workshop.ts";

const ROOT = resolve(import.meta.dirname, "../../..");
const PLUGIN = join(ROOT, "packages/gateways/src/whatsapp");
const NO_PLUGIN = "this installation has no WhatsApp plugin";

let shop: Workshop;
let installation: string;
let program: string;

beforeAll(async () => {
  installation = mkdtempSync(join(tmpdir(), "harness-no-plugin-"));
  for (const name of readdirSync(ROOT))
    if (!["packages", ".git"].includes(name))
      symlinkSync(join(ROOT, name), join(installation, name));
  cpSync(join(ROOT, "packages"), join(installation, "packages"), {
    recursive: true,
    // The packages find each other over the links of the workspace, which lead from one package of the copy to the other.
    verbatimSymlinks: true,
    filter: (from) => from !== PLUGIN && basename(from) !== "test",
  });
  program = join(installation, "packages/cli/src/bin.ts");
  shop = await Workshop.open();
  await shop.scene([says(text("Γεια σου."))]);
});
afterAll(async () => {
  await shop.close();
  await closeReplays();
  rmSync(installation, { recursive: true, force: true });
});

const run = (...words: string[]) => {
  const env = { ...process.env, ...shop.env };
  const { status, stdout, stderr } = spawnSync(process.execPath, [program, ...words], {
    ...{ cwd: shop.root, env, encoding: "utf8" },
  });
  return { exit: status, said: `${stdout}${stderr}` };
};

describe("an installation without the folder of the WhatsApp plugin", () => {
  it("answers a program over the local API with a run", async () => {
    expect(existsSync(PLUGIN)).toBe(true);
    expect(existsSync(join(installation, "packages/gateways/src/core"))).toBe(true);
    expect(existsSync(join(installation, "packages/gateways/src/whatsapp"))).toBe(false);
    expect(run("flags", "set", "gateway.api", "on")).toMatchObject({ exit: 0 });
    const token = run("gateway", "token", "Editor").said.split("\n")[0] ?? "";
    const { first, stop } = await startGatewayProcess(shop, {}, program);
    expect(first.channels).toEqual([]);
    const response = await fetch(`${first.api}/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ model: "auto", messages: [{ role: "user", content: "Γεια" }] }),
    });
    expect(await response.json()).toMatchObject({
      choices: [{ message: { content: "Γεια σου." } }],
    });
    expect(await stop()).toBe(0);
  });

  it("says in one sentence that the plugin is not there, to the one who asks for it", () => {
    const status = run("gateway", "whatsapp", "status");
    expect(status.exit).toBe(6);
    expect(status.said).toContain(NO_PLUGIN);
    expect(status.said).not.toMatch(/ERR_MODULE|node:|\.ts/);
    run("flags", "set", "gateway.whatsapp", "on");
    const started = run("gateway", "--port", "0", "--hooks-port", "0");
    expect(started.exit).toBe(6);
    expect(started.said).toContain(NO_PLUGIN);
  });
});
