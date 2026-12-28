/**
 * The build gate of the gateway: "the core works fully with the plugin removed" (plan §13, M6). The test makes an installation that has every
 * package and no folder `gateways/src/whatsapp`, and starts the program from there, as a person would who has deleted that folder.
 */
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { text as readAll } from "node:stream/consumers";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { killKernel, removeHome } from "../../protocol/test/client/support/real-kernel.ts";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { batteryOf, homeWithBattery } from "./support/battery.ts";
import { startDaemon } from "./support/daemon-process.ts";
import { startGatewayProcess } from "./support/gateway-process.ts";
import { signedIn, startPage, stopPages } from "./support/web-page.ts";
import { Workshop, writes } from "./support/workshop.ts";

vi.setConfig({ testTimeout: 180_000, hookTimeout: 120_000 });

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

/** The played model answers from this process, so this process must not stand still while a program works. */
async function run(...words: string[]): Promise<{ exit: number | null; said: string }> {
  const env = { ...process.env, ...shop.env };
  const child = spawn(process.execPath, [program, ...words], {
    ...{ cwd: shop.root, env, stdio: ["ignore", "pipe", "pipe"] },
  });
  const [said, more, [exit]] = await Promise.all([
    readAll(child.stdout),
    readAll(child.stderr),
    once(child, "close") as Promise<[number | null]>,
  ]);
  return { exit, said: `${said}${more}` };
}

describe("an installation without the folder of the WhatsApp plugin", () => {
  it("answers a program over the local API with a run", async () => {
    expect(existsSync(PLUGIN)).toBe(true);
    expect(existsSync(join(installation, "packages/gateways/src/core"))).toBe(true);
    expect(existsSync(join(installation, "packages/gateways/src/whatsapp"))).toBe(false);
    expect(await run("flags", "set", "gateway.api", "on")).toMatchObject({ exit: 0 });
    const token = (await run("gateway", "token", "Editor")).said.split("\n")[0] ?? "";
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

  it("says in one sentence that the plugin is not there, to the one who asks for it", async () => {
    const status = await run("gateway", "whatsapp", "status");
    expect(status.exit).toBe(6);
    expect(status.said).toContain(NO_PLUGIN);
    expect(status.said).not.toMatch(/ERR_MODULE|node:|\.ts/);
    await run("flags", "set", "gateway.whatsapp", "on");
    const started = await run("gateway", "--port", "0", "--hooks-port", "0");
    expect(started.exit).toBe(6);
    expect(started.said).toContain(NO_PLUGIN);
  });

  it("plays the first story: a task changes a file, its check passes and the receipt says so", async () => {
    await shop.modelSays([writes("b.txt", "δύο\n"), says(text("Έγινε."))]);
    const words = ["--mode", "accept-edits", "--check", "grep -q δύο b.txt", "--json"];
    const { exit, said } = await run("run", "Γράψε δύο στο b.txt", ...words);
    expect(exit, said).toBe(0);
    expect(readFileSync(shop.inProject("b.txt"), "utf8")).toBe("δύο\n");
    const [newest] = (await shop.at.system.call("run.list", { limit: 1 })).runs;
    const review = await shop.at.system.call("run.review", { run_id: newest?.run_id ?? "" });
    expect(review.run.state).toBe("succeeded");
    expect(review.run.receipt?.checks).toMatchObject([{ outcome: "passed" }]);
  });

  it("does a job when its time comes, although the switch of the channel is still on", async () => {
    await shop.modelSays([says(text("Τρία αρχεία άλλαξαν."))]);
    const lasting = await startDaemon(shop.env, [], { program });
    onTestFinished(() => lasting.kill());
    const asked = await run("cron", "task", "in 1 minute", "Πες μου τι άλλαξε", "--yes", "--json");
    expect(asked.exit, asked.said).toBe(0);
    const [job] = (await shop.at.system.call("cron.list", {})).items;
    const next_run_utc = new Date(Date.now() + 500).toISOString();
    await shop.at.owner.call("cron.resume", { job_id: job?.job_id ?? "", next_run_utc });
    const row = async () =>
      (await shop.at.system.call("cron.history", { job_id: job?.job_id ?? "", limit: 1 }))[0];
    await expect.poll(async () => (await row())?.status, { timeout: 90_000 }).toBe("succeeded");
    expect((await row())?.summary?.text).toBe("Τρία αρχεία άλλαξαν.");
  });

  it("keeps the computer awake for the person who goes away, and ends it", async () => {
    const { at, env } = await homeWithBattery();
    onTestFinished(async () => {
      at.system.close();
      at.owner.close();
      await killKernel(at.kernel);
      await removeHome(at.home);
    });
    await batteryOf(at, 80);
    const away = (...words: string[]) =>
      spawnSync(process.execPath, [program, "away", ...words], {
        ...{ env: { ...process.env, ...env }, encoding: "utf8" },
      }).status;
    const isOn = async () => (await at.system.call("kernel.away_mode_status", {})).is_on;
    expect([away("on", "--until", "1h"), await isOn()]).toEqual([0, true]);
    expect([away("off"), await isOn()]).toEqual([0, false]);
  });

  it("opens the Studio, which says of the channel that it is not here", async () => {
    const page = await startPage(shop, [], program);
    onTestFinished(stopPages);
    const ask = await signedIn(page);
    const runs = await (await ask("/api/v1/runs")).json();
    expect(runs).toMatchObject({ ok: true });
    const status = await ask("/api/v1/gateways/whatsapp/status");
    expect(await status.json()).toMatchObject({
      error: { message: "the plugin of the WhatsApp channel is not in this installation" },
    });
  });
});
