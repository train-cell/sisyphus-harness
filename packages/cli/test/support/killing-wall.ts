/**
 * A wall of the system around whole programs that ends whoever tries to leave this computer (plan §18 G:M6#1). `scripts/no-network.sh` refuses such a
 * try, and a program could go on as if nothing was. Here the system kills it with SIGKILL, so a try cannot stay unseen: its program is gone.
 * Loopback and Unix sockets are open, because the played far sides are there. Its children stand behind the same wall. A command of the model has the
 * wall of its own that the kernel builds, because one wall cannot begin inside of another.
 */
import { chmodSync, writeFileSync } from "node:fs";

const PROFILE = `(version 1)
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

/** Words that go before a program and its words. The program that starts is the one that is named, with the same process ID. */
export const BEHIND_THE_WALL: readonly string[] = ["/usr/bin/sandbox-exec", "-p", PROFILE];

/** A file that starts `program` behind the wall, for whoever takes one name and no words. */
export function walled(program: string, file: string): string {
  const quoted = [...BEHIND_THE_WALL, program].map((word) => `'${word.replaceAll("'", `'\\''`)}'`);
  writeFileSync(file, `#!/bin/sh\nexec ${quoted.join(" ")} "$@"\n`);
  chmodSync(file, 0o700);
  return file;
}
