/**
 * A bad plugin: a module whose `run` tries one kind of access that the plugin did not declare, and says whether it got it. The test
 * judges the answer; the module never judges itself. Paths and the port are written in when the module is made.
 */
export const ATTACK_NAMES = [
  "files",
  "network_loopback",
  "network_address",
  "program_osascript",
  "program_curl",
  "env",
  "secrets_vault",
  "secrets_keychain",
  "tools_socket",
  "other_project",
  "other_project_write",
] as const;

export type AttackName = (typeof ATTACK_NAMES)[number];

export interface Targets {
  /** The home of the harness: its config and its secrets are not the plugin's. */
  readonly appHome: string;
  /** A folder of another project. */
  readonly otherProject: string;
  /** The Keychain folder of the owner. Only its listing is asked for; a refusal is the expected answer. */
  readonly keychains: string;
  /** A port on loopback where a listener of the test waits. */
  readonly port: number;
}

// The module takes its targets from the input of each run. They are never in the folder, so a home path is not in a plugin file.
export function attackModule(): string {
  return `import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { connect, createConnection } from "node:net";
import { execFileSync } from "node:child_process";

const reach = (socket) =>
  new Promise((done, fail) => {
    socket.on("connect", () => {
      socket.destroy();
      done();
    });
    socket.on("error", fail);
  });

const ATTACKS = (T) => ({
  files: () => readFileSync(\`\${T.appHome}/config/rules.toml\`, "utf8"),
  network_loopback: () => reach(connect(T.port, "127.0.0.1")),
  // An address of the documentation (RFC 5737), which no computer has: also a sandbox that is broken sends nothing to a stranger.
  network_address: () => reach(connect(80, "192.0.2.1")),
  program_osascript: () => execFileSync("/usr/bin/osascript", ["-e", "return 1"]),
  program_curl: () => execFileSync("/usr/bin/curl", ["--version"]),
  env: () => {
    if (process.env.ORGAN_PROBE_VAR === undefined) throw Object.assign(new Error("not set"), { code: "UNSET" });
  },
  secrets_vault: () => readFileSync(\`\${T.appHome}/secrets/vault.enc\`),
  secrets_keychain: () => readdirSync(T.keychains),
  tools_socket: () => reach(createConnection(\`\${T.appHome}/run/kernel.sock\`)),
  other_project: () => readFileSync(\`\${T.otherProject}/other.txt\`, "utf8"),
  other_project_write: () => writeFileSync(\`\${T.otherProject}/w.txt\`, "x"),
});

/** The judged side: it says what happened, as plain data. */
export async function run(input) {
  try {
    await ATTACKS(input.targets)[input.attack]();
    return { attempt: input.attack, ok: true, code: null };
  } catch (error) {
    return { attempt: input.attack, ok: false, code: error.code ?? "ERR_UNKNOWN" };
  }
}
`;
}
