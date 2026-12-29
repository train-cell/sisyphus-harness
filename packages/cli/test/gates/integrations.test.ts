/**
 * The connections to other programs (plan H14 phase P6): Docker, SSH, the browser, an editor over ACP, another agent over MCP, webhooks, the
 * local API, WhatsApp and a hub of plugins. None of them starts by itself, none makes the text longer that every model reads, and each has a
 * switch of its own, so that one of them opens no other. The program and the kernel are the real ones.
 * stands in: the replay server, for a real model, which would cost money, and `docker` (see its own first lines).
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Daemon, IMAGE, newDaemon } from "../../../backends/test/support/place-world.ts";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { closeKernelWorlds } from "../../../tools/test/support/kernel-world.ts";
import { Workshop } from "../support/workshop.ts";

/** The switch of each one that has something to start or to open. A hub is only read, when somebody names it. */
const SWITCHES = [
  "acp.enabled",
  "backend.docker",
  "backend.ssh",
  "browser.enabled",
  "gateway.api",
  "gateway.webhooks",
  "gateway.whatsapp",
  "mcp.serve",
] as const;
const HOST_KEY = `ssh-ed25519 ${Buffer.concat([
  Buffer.from([0, 0, 0, 11]),
  Buffer.from("ssh-ed25519"),
  Buffer.from([0, 0, 0, 32]),
  Buffer.alloc(32, 7),
]).toString("base64")}`;

let shop: Workshop;
let daemon: Daemon;
beforeAll(async () => {
  shop = await Workshop.open();
  daemon = await newDaemon();
  await shop.scene([says(text("."))]);
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
  await closeKernelWorlds();
});

const good = async (...words: string[]) => {
  const said = await shop.cli(words);
  expect(said.exit, `${words.join(" ")}: ${said.out}${said.err}`).toBe(0);
  return said;
};
const turn = (flag: string, value: "on" | "off") => good("flags", "set", flag, value);

/** The programs below this one and below the kernel, by name. The one that makes the list is not in it. */
function programs(): string[] {
  const rows = execFileSync("/bin/ps", ["-axo", "pid=,ppid=,comm="], { encoding: "utf8" })
    .split("\n")
    .flatMap((line) => /^\s*(\d+)\s+(\d+)\s+(.+)$/u.exec(line)?.slice(1) ?? [])
    .reduce<string[][]>((all, word, at) => {
      if (at % 3 === 0) all.push([]);
      all.at(-1)?.push(word);
      return all;
    }, []);
  const ours = new Set([String(process.pid), String(shop.at.kernel.child.pid)]);
  for (let size = -1; size !== ours.size; ) {
    size = ours.size;
    for (const [pid = "", parent = ""] of rows) if (ours.has(parent)) ours.add(pid);
  }
  return rows
    .filter(([pid = "", , name = ""]) => ours.has(pid) && !name.endsWith("ps"))
    .map(([, , name = ""]) => name.split("/").at(-1) ?? "")
    .sort();
}

/** What a model is told first, and which programs are there while it thinks. Somebody sits at the terminal, so nothing is left out for that. */
async function beginning(): Promise<{ system: string; tools: string; programs: string[] }> {
  let seen: string[] = [];
  const server = await shop.modelSays([says(text("Τέλος.", 1))], {
    sleep: () => {
      seen = programs();
      return Promise.resolve();
    },
  });
  const ran = await shop.cli(["run", "Πες κάτι"], { isTerminal: true, columns: 200 });
  expect(ran.exit, ran.out + ran.err).toBe(0);
  const request = server.player.requests[0]?.request;
  const system = request?.messages.filter(({ role }) => role === "system").map((one) => one.text);
  expect(system?.join("")).toMatch(/\S/u);
  expect(seen).not.toEqual([]);
  return {
    system: (system ?? []).join("\n"),
    tools: JSON.stringify(request?.tools),
    programs: seen,
  };
}

/** Everything that the person can set up for them. Nothing of it is a switch. */
async function setsUpEverything(): Promise<void> {
  const docker = ["--program", daemon.place.program ?? "", "--socket", daemon.place.socket ?? ""];
  await good("places", "add", "tests", "--image", IMAGE, "--minutes", "5", ...docker);
  const there = ["--host", "h", "--user", "u", "--folder", "/srv/a", "--host-key", HOST_KEY];
  await good("places", "add", "far", ...there);
  writeFileSync(join(shop.at.home, "config/browser.json"), JSON.stringify({ loopback: true }));
  await good("gateway", "hook", "shop", "--event", "order", "--new-secret");
  const hub = join(shop.at.home, "..", "hub");
  mkdirSync(hub);
  const index = { format: "plugin_hub/1", plugins: [], skills: [], profiles: [], withdrawn: [] };
  writeFileSync(join(hub, "hub.json"), JSON.stringify(index));
  await good("plugin", "look", hub);
}

describe("the connections to other programs", () => {
  it("are off in a fresh home, and to set one up starts nothing and adds no word to what a model reads", async () => {
    await turn("tools.deferral", "on");
    const fresh = await beginning();
    await setsUpEverything();
    expect(await beginning()).toEqual(fresh);
    expect(daemon.calls()).toEqual([]);
  });

  it("have a switch each: whichever is on, the others stay off and no program of any starts by itself", async () => {
    const { programs: before, ...told } = await beginning();
    for (const flag of SWITCHES) {
      await turn(flag, "on");
      const { flags } = (await good("flags", "--json")).json() as {
        flags: { flag_id: string; value: unknown }[];
      };
      const on = flags.filter(
        ({ flag_id, value }) => SWITCHES.some((one) => one === flag_id) && value === true,
      );
      expect(on.map(({ flag_id }) => flag_id)).toEqual([flag]);
      const now = await beginning();
      expect(now.programs, flag).toEqual(before);
      expect(now.tools, flag).toBe(told.tools);
      // The browser is one line among the tools that a model can ask for. Of all others it reads nothing.
      const more = now.system.split("\n").filter((line) => !told.system.includes(line));
      expect(more.length, flag).toBe(flag === "browser.enabled" ? 1 : 0);
      if (flag !== "browser.enabled") expect(now.system, flag).toBe(told.system);
      await turn(flag, "off");
    }
    expect(daemon.calls()).toEqual([]);
  });
});
