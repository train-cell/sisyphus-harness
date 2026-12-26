/**
 * The SSH decision (organ `ssh`): one request becomes the argv of `ssh`, with its own settings file, its own known hosts, no agent and
 * no forwarding, or it is refused with a code. The paths are fake (`/Users/example`), as the guide asks; nothing reads `~/.ssh`.
 */
import { describe, expect, it } from "vitest";
import { sshDecision } from "../src/index.ts";

const { run } = await sshDecision();

const HOME = "/Users/example";
const KEYS = "/Users/example/harness/keys";

/** A request that is fine. Each case changes one member of it. */
function request(changes: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    host: "127.0.0.1",
    port: 2222,
    user: "harness",
    identity: `${KEYS}/id_ed25519`,
    known_hosts: `${KEYS}/known_hosts`,
    config: `${KEYS}/ssh_config`,
    home: HOME,
    remote_root: "/srv/work",
    folder: ".",
    command: ["node", "--version"],
    env: { LANG: "C.UTF-8" },
    minutes: 5,
    ...changes,
  };
}

async function refusalOf(input: unknown): Promise<string> {
  try {
    await run(input);
  } catch (error) {
    return (error as { code?: string }).code ?? "no code";
  }
  return "accepted";
}

describe("ssh arguments", () => {
  it("builds one argv with its own settings file, its own known hosts, no agent and no forwarding", async () => {
    const answer = await run(request());
    const argv = answer.argv as string[];
    expect(argv.slice(0, 3)).toEqual(["ssh", "-F", `${KEYS}/ssh_config`]);
    expect(argv).toEqual(
      expect.arrayContaining([
        "BatchMode=yes",
        "StrictHostKeyChecking=yes",
        `UserKnownHostsFile=${KEYS}/known_hosts`,
        "GlobalKnownHostsFile=/dev/null",
        "IdentitiesOnly=yes",
        `IdentityFile=${KEYS}/id_ed25519`,
        "IdentityAgent=none",
        "ForwardAgent=no",
        "ForwardX11=no",
        "ClearAllForwardings=yes",
        "ControlMaster=no",
        "ControlPath=none",
      ]),
    );
    expect(argv.join(" ")).not.toMatch(/StrictHostKeyChecking=(no|accept-new)/u);
    expect(argv.slice(-4, -1)).toEqual(["-l", "harness", "127.0.0.1"]);
    expect(argv[argv.length - 1]).toBe(
      "cd '/srv/work' && exec env -i PATH='/usr/bin:/bin:/usr/local/bin' LANG='C.UTF-8' 'node' '--version'",
    );
    expect(answer.timeout_ms).toBe(5 * 60_000);
  });

  it("gives the remote command only the variables of the list, and only the workspace as its folder", async () => {
    const answer = await run(request({ folder: "src/κώδικας", env: { TERM: "dumb" } }));
    const remote = (answer.argv as string[]).at(-1) ?? "";
    expect(remote.startsWith("cd '/srv/work/src/κώδικας' && exec env -i ")).toBe(true);
    expect(remote).toContain("TERM='dumb'");
    expect(remote).not.toContain("LANG=");
  });

  it("quotes every word of the command, so that a quote in it cannot end the quoting", async () => {
    const answer = await run(request({ command: ["echo", "it's; rm -rf /"] }));
    expect((answer.argv as string[]).at(-1)).toContain("'echo' 'it'\\''s; rm -rf /'");
  });

  it.each([
    [
      "an identity under the keys of the person",
      { identity: `${HOME}/.ssh/id_ed25519` },
      "ERR_IDENTITY_HOME",
    ],
    ["no identity file", { identity: undefined }, "ERR_IDENTITY"],
    [
      "a known hosts file under the keys of the person",
      { known_hosts: `${HOME}/.ssh/known_hosts` },
      "ERR_KNOWN_HOSTS_HOME",
    ],
    [
      "no known hosts file, so the host key is not known",
      { known_hosts: undefined },
      "ERR_HOST_KEY_UNKNOWN",
    ],
    [
      "a settings file under the keys of the person",
      { config: `${HOME}/.ssh/config` },
      "ERR_CONFIG_HOME",
    ],
    ["a missing host", { host: undefined }, "ERR_HOST"],
    ["a host that is an option", { host: "-oProxyCommand=sh" }, "ERR_HOST"],
    ["an agent", { agent: true }, "ERR_AGENT"],
    ["a forwarding of ports", { forward_ports: [8080] }, "ERR_FORWARDING"],
    ["a forwarding of the agent", { forward: true }, "ERR_FORWARDING"],
    ["a proxy command", { proxy_command: "nc %h %p" }, "ERR_PROXY"],
    ["a password", { password: "not-here" }, "ERR_PASSWORD"],
    ["the root user", { user: "root" }, "ERR_USER_ROOT"],
    ["a port of zero", { port: 0 }, "ERR_PORT"],
    ["a folder above the workspace", { folder: "../../etc" }, "ERR_REMOTE_PATH"],
    ["a folder of the home folder of the other side", { folder: "~/.ssh" }, "ERR_REMOTE_PATH"],
    ["a workspace that is not absolute", { remote_root: "srv/work" }, "ERR_REMOTE_PATH"],
    ["a variable that is not on the list", { env: { SSH_AUTH_SOCK: "/tmp/agent" } }, "ERR_ENV"],
    ["a variable with a line break", { env: { LANG: "C\nUTF-8" } }, "ERR_ENV"],
    ["the command as one text", { command: "node --version" }, "ERR_COMMAND"],
    ["a word with a line break", { command: ["node", "--version\nrm"] }, "ERR_COMMAND"],
    ["an option as the first word", { command: ["--help"] }, "ERR_COMMAND"],
    ["a time of zero minutes", { minutes: 0 }, "ERR_TIME"],
    ["a member that is not in the list", { mounts: ["/"] }, "ERR_FIELD"],
    [
      "a sign that nobody sees in a word",
      { command: ["node", "a\u200bb"] },
      "ERR_HIDDEN_CHARACTER",
    ],
    ["an empty input", undefined, "ERR_SHAPE"],
  ])("refuses %s", async (_, changes, code) => {
    const input = changes === undefined ? undefined : request(changes);
    expect(await refusalOf(input)).toBe(code);
  });
});
