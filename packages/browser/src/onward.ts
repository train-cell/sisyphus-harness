/**
 * The way through the proxy of a company, for one address that the door has judged. The proxy gets that address and no name: it would look the
 * name up by itself, and could come to another place than the one that was judged. Only a name that nobody here knows goes to it, and only when
 * the person has said so. It hears nothing about the page or the person.
 */
import { isIP, type Socket } from "node:net";

export interface CompanyProxy {
  readonly host: string;
  readonly port: number;
  /** It looks up the names that nobody here knows. The person has said so. */
  readonly takesNames?: boolean;
  /** It wants a password, and this process never has one. So it is not asked, and nobody goes around it. */
  readonly wantsPassword?: boolean;
}

export const NO_PASSWORD =
  "the proxy of config/network.json wants a password, and only the kernel has it, for what it sends itself";

/** An answer to `CONNECT` has a few lines. */
const MOST_HEAD = 8 << 10;
const END = "\r\n\r\n";

/** Null when the way stands. Otherwise what the proxy has said, as far as it can be named. */
export async function askWay(
  socket: Socket,
  { host, port }: { readonly host: string; readonly port: number },
  waitMs: number,
): Promise<string | null> {
  const target = `${isIP(host) === 6 ? `[${host}]` : host}:${port}`;
  const answer = headOf(socket, waitMs);
  socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}${END}`);
  const head = await answer;
  const status = head === null ? undefined : /^HTTP\/1\.[01] (\d{3})\b/.exec(head)?.[1];
  if (status?.startsWith("2") === true) return null;
  socket.destroy();
  return `the proxy of config/network.json opens no way there${status === undefined ? "" : ` (${status})`}`;
}

/** The first lines, up to the empty one. What comes behind them is given back to the socket. Null when they do not come or do not end. */
function headOf(socket: Socket, waitMs: number): Promise<string | null> {
  return new Promise((done) => {
    let got = Buffer.alloc(0);
    const end = (head: string | null) => {
      clearTimeout(timer);
      socket.off("data", take).off("close", gone).pause();
      done(head);
    };
    const gone = () => end(null);
    const take = (piece: Buffer) => {
      got = Buffer.concat([got, piece]);
      const at = got.indexOf(END);
      if (at === -1) return got.length > MOST_HEAD ? end(null) : undefined;
      end(at > MOST_HEAD ? null : got.toString("latin1", 0, at));
      const rest = got.subarray(at + END.length);
      if (rest.length > 0) socket.unshift(rest);
    };
    const timer = setTimeout(gone, waitMs);
    socket.on("data", take).once("close", gone);
  });
}
