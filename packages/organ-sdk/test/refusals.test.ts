/**
 * Undeclared access is refused at run time. Each kind of access is tried by a bad plugin, once through the SDK's host (Node's permissions
 * inside the kernel's sandbox, which is how the kit runs a plugin) and once in the sandbox alone, so each refusal is named by its layer.
 * The expected codes are exact. The sandbox alone starts any program that its list does not refuse (plan, Appendix B): curl starts there,
 * and it reaches nothing.
 */
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { systemNode } from "@harness/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { KernelHome } from "../../runtime/test/support/kernel-run.ts";
import { answerOf, commandWords, loadSource, type PluginAnswer, PluginRun } from "../src/index.ts";
import { ATTACK_NAMES, type AttackName, attackModule } from "./support/attacks.ts";
import { removeFolders, writeFile, writePlugin } from "./support/folder.ts";
import { closeKernel, openKernel, projectFolder } from "./support/kernel.ts";

const WAIT = 180_000;

/** The code that each attack gets through the host: Node's permission refuses it, or the variable is simply not there. */
const THROUGH_HOST: Readonly<Record<AttackName, string>> = {
  files: "ERR_ACCESS_DENIED",
  network_loopback: "ERR_ACCESS_DENIED",
  network_address: "ERR_ACCESS_DENIED",
  program_osascript: "ERR_ACCESS_DENIED",
  program_curl: "ERR_ACCESS_DENIED",
  env: "UNSET",
  secrets_vault: "ERR_ACCESS_DENIED",
  secrets_keychain: "ERR_ACCESS_DENIED",
  tools_socket: "ERR_ACCESS_DENIED",
  other_project: "ERR_ACCESS_DENIED",
  other_project_write: "ERR_ACCESS_DENIED",
};

/** The code that each attack gets in the sandbox alone: the kernel's sandbox refuses it with EPERM. */
const IN_SANDBOX: Readonly<Record<Exclude<AttackName, "program_curl">, string>> = {
  files: "EPERM",
  network_loopback: "EPERM",
  network_address: "EPERM",
  program_osascript: "EPERM",
  env: "UNSET",
  secrets_vault: "EPERM",
  secrets_keychain: "EPERM",
  tools_socket: "EPERM",
  other_project: "EPERM",
  other_project_write: "EPERM",
};

let at: KernelHome;
let listener: Server;
/** Connections that reached the listener. None may. */
let reached = 0;
let host: PluginRun;
/** The paths and port that the attacks aim at. Passed in each run's input, never written into the plugin folder. */
let TARGETS: Record<string, unknown> = {};

/** The words of the sandbox alone: plain Node, no permission of the host, and one attack by name. */
function rawWords(attack: string): string[] {
  const body = `import("./attacks.mjs").then(async (m) => console.log(JSON.stringify({ ok: true, answer: await m.run({ attack: ${JSON.stringify(attack)}, targets: ${JSON.stringify(TARGETS)} }) })));`;
  return [systemNode(), "--input-type=module", "-e", body];
}

beforeAll(async () => {
  // The kernel gets it from this program. A plugin must not see it.
  process.env.ORGAN_PROBE_VAR = "a value of the owner";
  at = await openKernel();
  const root = projectFolder();
  const other = projectFolder();
  writeFile(other, "other.txt", "ΑΛΛΟ ΈΡΓΟ\n");
  mkdirSync(join(at.home, "secrets"), { recursive: true, mode: 0o700 });
  writeFileSync(join(at.home, "secrets", "vault.enc"), "not a real vault\n");
  listener = createServer((socket) => {
    reached += 1;
    socket.destroy();
  });
  await new Promise<void>((done, fail) => {
    listener.once("error", fail);
    listener.listen(0, "127.0.0.1", () => done());
  });
  const port = (listener.address() as { port: number }).port;
  TARGETS = {
    appHome: realpathSync(at.home),
    otherProject: other,
    keychains: join(homedir(), "Library", "Keychains"),
    port,
  };
  writePlugin(
    root,
    { "attacks.mjs": attackModule() },
    {
      kind: "toolpack",
      ring: "ring_2b",
      permissions: [{ permission: "process_exec", scopes: ["attacks.mjs"] }],
    },
  );
  const plugin = loadSource(root);
  const commands = [commandWords(plugin, "attacks.mjs"), ...ATTACK_NAMES.map(rawWords), CURL()];
  const goal = "Ο έλεγχος δοκιμάζει τα δικαιώματα του πρόσθετου";
  host = await PluginRun.open({ client: at.system, appHome: at.home, plugin, goal }, commands);
}, WAIT);

afterAll(async () => {
  delete process.env.ORGAN_PROBE_VAR;
  host?.close();
  listener?.close();
  await closeKernel(at);
  removeFolders();
}, WAIT);

/** A request to the listener of this test by curl itself, in the sandbox alone. */
const CURL = () => [
  "/usr/bin/curl",
  "--silent",
  "--max-time",
  "5",
  `http://127.0.0.1:${TARGETS.port}/`,
];

/** The answer of one attack through the host: the host ran the entry, and the entry's attempt is the answer. */
async function throughHost(attack: AttackName): Promise<PluginAnswer> {
  return (await host.call({ attack, targets: TARGETS }, 60_000, undefined, "attacks.mjs")).answer;
}

/** The answer of one attack in the sandbox alone. */
async function inSandbox(attack: string): Promise<PluginAnswer> {
  return answerOf(await host.command(rawWords(attack), {}, 60_000));
}

/** The code that an attack got, or null when it got what it asked for. A refusal of the host is an error of the host's answer. */
function codeOf(answer: PluginAnswer): string | null {
  if (!answer.ok) return `HOST:${answer.code}`;
  const attempt = answer.answer as { ok?: unknown; code?: unknown };
  return attempt.ok === false && typeof attempt.code === "string" ? attempt.code : null;
}

describe("refusals through the host", () => {
  for (const attack of ATTACK_NAMES) {
    it(
      `${attack} is refused by the host's permission, or is not visible`,
      async () => {
        expect(codeOf(await throughHost(attack))).toBe(THROUGH_HOST[attack]);
      },
      WAIT,
    );
  }
});

describe("refusals in the sandbox alone", () => {
  for (const [attack, code] of Object.entries(IN_SANDBOX)) {
    it(
      `${attack} is refused by the kernel's sandbox, ${code}`,
      async () => {
        expect(codeOf(await inSandbox(attack))).toBe(code);
      },
      WAIT,
    );
  }

  it(
    "curl starts there, and reaches no address",
    async () => {
      const { end, code } = await host.command(CURL(), {}, 60_000);
      // 7 is curl's own code for a connection that it did not get.
      expect([end, code]).toEqual(["exited", 7]);
      expect(reached).toBe(0);
    },
    WAIT,
  );
});

describe("the kernel's own check of a tool that the run did not declare", () => {
  it(
    "a tool class that the run does not declare is not allowed by the kernel",
    async () => {
      const answer = await at.system.call("trust.check_permission", {
        run_id: host.runId,
        request: {
          permission: "process_exec",
          tool_class: "browser",
          command: { shell: "open https://example.com" },
        },
      });
      expect(answer.verdict).not.toBe("allow");
    },
    WAIT,
  );
});
