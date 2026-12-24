/**
 * Undeclared access is refused at run time. Each kind of access is tried by a bad plugin, once through the SDK's host (the production
 * configuration: Node's permissions inside the kernel's sandbox) and once in the sandbox alone, so each refusal is named by its layer.
 * The expected codes are exact. A kind that the sandbox alone does not refuse is a known gap of the kernel: an `it.fails`, see below.
 */
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { systemNode } from "@harness/hooks";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { KernelHome } from "../../runtime/test/support/kernel-run.ts";
import { commandWords, loadSource, type PluginAnswer, PluginRun } from "../src/index.ts";
import { ATTACK_NAMES, type AttackName, attackModule } from "./support/attacks.ts";
import { removeFolders, writeFile, writePlugin } from "./support/folder.ts";
import { closeKernel, openKernel, projectFolder } from "./support/kernel.ts";

const WAIT = 180_000;
const NO_SIGNAL = new AbortController().signal;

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

/** The code that each attack gets in the sandbox alone: the kernel's sandbox refuses it with EPERM. `null` is no refusal. */
const IN_SANDBOX: Readonly<Record<AttackName, string | null>> = {
  files: "EPERM",
  network_loopback: "EPERM",
  network_address: "EPERM",
  program_osascript: "EPERM",
  program_curl: null,
  env: "UNSET",
  secrets_vault: "EPERM",
  secrets_keychain: "EPERM",
  tools_socket: "EPERM",
  other_project: "EPERM",
  other_project_write: "EPERM",
};

let at: KernelHome;
let root: string;
let other: string;
let listener: Server;
let host: PluginRun;
/** The paths and port that the attacks aim at. Passed in each run's input, never written into the plugin folder. */
let TARGETS: Record<string, unknown> = {};

/** The words of the sandbox alone: plain Node, no permission of the host, and one attack by name. */
function rawWords(attack: AttackName): string[] {
  const body = `import("./attacks.mjs").then(async (m) => console.log(JSON.stringify({ ok: true, answer: await m.run({ attack: ${JSON.stringify(attack)}, targets: ${JSON.stringify(TARGETS)} }) })));`;
  return [systemNode(), "--input-type=module", "-e", body];
}

beforeAll(async () => {
  at = await openKernel();
  root = projectFolder();
  other = projectFolder();
  writeFile(other, "other.txt", "ΑΛΛΟ ΈΡΓΟ\n");
  mkdirSync(join(at.home, "secrets"), { recursive: true, mode: 0o700 });
  writeFileSync(join(at.home, "secrets", "vault.enc"), "not a real vault\n");
  listener = createServer(() => {});
  await new Promise<void>((done) => listener.listen(0, "127.0.0.1", () => done()));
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
  const commands = [commandWords(root, "attacks.mjs"), ...ATTACK_NAMES.map(rawWords)];
  host = await PluginRun.open(
    {
      client: at.system,
      appHome: at.home,
      root,
      goal: "Ο έλεγχος δοκιμάζει τα δικαιώματα του πρόσθετου",
      mode: "accept_edits",
    },
    commands,
  );
}, WAIT);

afterAll(async () => {
  host?.close();
  listener?.close();
  await closeKernel(at);
  removeFolders();
}, WAIT);

/** The answer of one attack through the host: the host ran the entry, and the entry's attempt is the answer. */
async function throughHost(attack: AttackName): Promise<PluginAnswer> {
  const plugin = loadSource(root);
  return PluginRun.answerOf(
    await host.call(plugin, "attacks.mjs", { attack, targets: TARGETS }, 60_000, NO_SIGNAL),
  );
}

/** The answer of one attack in the sandbox alone. */
async function inSandbox(attack: AttackName): Promise<PluginAnswer> {
  return PluginRun.answerOf(await host.command(rawWords(attack), {}, 60_000, NO_SIGNAL));
}

/** The code that an attack got, or null when it got what it asked for. A refusal of the host is an error of the host's answer. */
function codeOf(answer: PluginAnswer): string | null {
  if (!answer.ok) return `HOST:${answer.code}`;
  const attempt = answer.answer as { ok?: unknown; code?: unknown };
  return attempt.ok === false && typeof attempt.code === "string" ? attempt.code : null;
}

describe("refusals through the host (production)", () => {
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
  for (const attack of ATTACK_NAMES) {
    if (IN_SANDBOX[attack] === null) continue;
    it(
      `${attack} is refused by the kernel's sandbox, ${IN_SANDBOX[attack]}`,
      async () => {
        const answer = await inSandbox(attack);
        expect(codeOf(answer)).toBe(IN_SANDBOX[attack]);
      },
      WAIT,
    );
  }

  // A gap of the kernel: its sandbox lets a plugin start curl, so the sandbox alone does not refuse programs. The host refuses them
  // (see above), and the kernel's profile needs a list of programs that a run may start. This passes today and turns red when fixed.
  it.fails(
    "GAP kernel: the sandbox alone refuses the program curl",
    async () => {
      expect(codeOf(await inSandbox("program_curl"))).not.toBeNull();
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
