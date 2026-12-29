/**
 * A wall of the system around whole programs that ends whoever tries to leave this computer (plan §18 G:M6#1). `scripts/no-network.sh` refuses such a
 * try, and a program could go on as if nothing was. Here the system kills it with SIGKILL, so a try cannot stay unseen: its program is gone.
 * Loopback and Unix sockets are open, because the played far sides are there. Its children stand behind the same wall. A command of the model has the
 * wall of its own that the kernel builds, because one wall cannot begin inside of another.
 *
 * The same end comes to whoever opens what other assistants of this person keep on this computer, or asks at the usual ports of the program that
 * the person may have running (H14 P4 "no coupling to existing gateways or personal memory"). Nothing there is looked at for it: the names stand in
 * the wall, whether they exist or not.
 */
import { chmodSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { BRAND } from "@harness/protocol";

/** Where the assistants that this project has looked at (plan §3) keep what they know and who is paired, and where this program itself does. */
const OF_OTHERS = [".claude", ".codex", ".hermes", ".openclaw", ".pi", BRAND.homeDir];
/** `web`, the local API and the webhooks, when nobody has chosen a port. The programs of a test choose one. */
const USUAL_PORTS = [7420, 7421, 7422];

const NETWORK = `(version 1)
(allow default)
(deny network* (with send-signal SIGKILL))
(allow network-bind (local ip "localhost:*"))
(allow network-inbound (local ip "localhost:*"))
(allow network-outbound (remote ip "localhost:*"))
(allow network* (local unix-socket))
(allow network* (remote unix-socket))
(deny network-outbound (literal "/private/var/run/mDNSResponder") (with send-signal SIGKILL))
(deny mach-lookup (global-name "com.apple.dnssd.service") (with send-signal SIGKILL))
(allow process-exec* (with no-sandbox) (literal "/bin/ps") (literal "/usr/bin/sandbox-exec"))
`;

const closed = (folder: string): string =>
  `(deny file-read* file-write* (subpath ${JSON.stringify(folder)}) (with send-signal SIGKILL))`;

/** The words of a wall that closes these folders too. */
export const wallAround = (folders: readonly string[]): readonly string[] => [
  "/usr/bin/sandbox-exec",
  "-p",
  [
    NETWORK,
    ...USUAL_PORTS.map(
      (port) =>
        `(deny network-outbound (remote ip "localhost:${port}") (with send-signal SIGKILL))`,
    ),
    ...folders.map(closed),
  ].join("\n"),
];

// The home of the person, and not the one that a test has given to its programs.
const HOME = userInfo().homedir;
/** Words that go before a program and its words. The program that starts is the one that is named, with the same process ID. */
export const BEHIND_THE_WALL = wallAround(OF_OTHERS.map((name) => join(HOME, name)));

/** A file that starts `program` behind the wall, for whoever takes one name and no words. */
export function walled(program: string, file: string): string {
  const quoted = [...BEHIND_THE_WALL, program].map((word) => `'${word.replaceAll("'", `'\\''`)}'`);
  writeFileSync(file, `#!/bin/sh\nexec ${quoted.join(" ")} "$@"\n`);
  chmodSync(file, 0o700);
  return file;
}
