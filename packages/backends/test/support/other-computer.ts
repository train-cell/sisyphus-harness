/**
 * Another computer for a test: the real `sshd` of this one, as this user, on a loopback port, with keys and settings of the test alone. It
 * reads nothing of the person, neither `~/.ssh` nor the files of their shell.
 */
import { execFileSync, spawn } from "node:child_process";
import { randomInt } from "node:crypto";
import { mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { userInfo } from "node:os";
import { join } from "node:path";
import { expect } from "vitest";
import { makeHome } from "../../../protocol/test/client/support/real-kernel.ts";
import { onClose } from "../../../tools/test/support/kernel-world.ts";
import type { Remote } from "../../src/index.ts";

export interface OtherComputer {
  readonly place: Remote;
  /** Lets the one with this public half in, and nobody else. */
  letsIn(publicKey: string): void;
  /** What a command there has written into a file of the folder, once it is whole. */
  said(name: string): Promise<string>;
  stop(): void;
}

/** A free port that the system gives to nobody who asks for any port. One of those is taken again before `sshd` has it. */
async function freePort(): Promise<number> {
  const port = randomInt(20_000, 32_000);
  const server = createServer().listen(port, "127.0.0.1");
  const isFree = await new Promise((resolve) => {
    server.once("listening", () => resolve(true)).once("error", () => resolve(false));
  });
  if (isFree !== true) return freePort();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

const answers = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const line = connect(port, "127.0.0.1");
    line.once("connect", () => resolve(true)).once("error", () => resolve(false));
    line.once("connect", () => line.destroy());
  });

export async function otherComputer(change: Partial<Remote> = {}): Promise<OtherComputer> {
  const top = await makeHome();
  const folder = join(top, "έργο εκεί");
  mkdirSync(join(folder, "κώδικας"), { recursive: true });
  mkdirSync(join(top, "empty"));
  writeFileSync(join(top, "allowed"), "");
  const make = ["-q", "-t", "ed25519", "-N", "", "-C", "test", "-f", join(top, "host")];
  execFileSync("/usr/bin/ssh-keygen", make, { env: { HOME: top }, stdio: "ignore" });
  const [kind, key] = readFileSync(join(top, "host.pub"), "utf8").split(" ");
  writeFileSync(
    join(top, "settings"),
    [
      "ListenAddress 127.0.0.1",
      `HostKey ${top}/host`,
      `AuthorizedKeysFile ${top}/allowed`,
      "PidFile none",
      "StrictModes no",
      "UsePAM no",
      "PasswordAuthentication no",
      "KbdInteractiveAuthentication no",
      "PermitUserRC no",
      "PermitUserEnvironment no",
      "PerSourcePenalties no",
      "AllowTcpForwarding no",
      "X11Forwarding no",
      `SetEnv ZDOTDIR=${top}/empty`,
      "",
    ].join("\n"),
  );
  const port = await freePort();
  const log = openSync(join(top, "log"), "w");
  const words = ["-D", "-e", "-f", join(top, "settings"), "-p", String(port)];
  const server = spawn("/usr/sbin/sshd", words, { stdio: ["ignore", "ignore", log] });
  onClose(async () => void server.kill("SIGKILL"));
  await expect.poll(() => answers(port), { timeout: 30_000 }).toBe(true);
  const said = (name: string) => readFileSync(join(folder, name), "utf8");
  return {
    place: {
      kind: "remote",
      name: "build-box",
      host: "127.0.0.1",
      port,
      user: userInfo().username,
      folder,
      host_key: `${kind} ${key}`,
      minutes: 5,
      env: [],
      is_nearby: true,
      ...change,
    },
    letsIn: (publicKey) => writeFileSync(join(top, "allowed"), `${publicKey}\n`),
    said: async (name) => {
      const text = () => {
        try {
          return said(name);
        } catch {
          // intentionally ignored: the file is not there yet, and the poll looks again
          return "";
        }
      };
      await expect.poll(text, { timeout: 30_000 }).toMatch(/\n$/u);
      return text();
    },
    stop: () => void server.kill("SIGKILL"),
  };
}
