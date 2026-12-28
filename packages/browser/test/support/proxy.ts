/** The proxy of a company, on this computer: it leads every way that it is asked for to one port of the test. */
import type { Server } from "node:http";
import {
  type AddressInfo,
  connect,
  createServer as createTcp,
  type Socket,
  type Server as TcpServer,
} from "node:net";

const closers: (() => unknown)[] = [];

/** Called when the test has ended: `closeProxies`. */
export const closing = (close: () => unknown): number => closers.push(close);

export async function closeProxies(): Promise<void> {
  for (const close of closers.splice(0).reverse()) await close();
}

export async function listening(server: Server | TcpServer): Promise<number> {
  const sockets = new Set<Socket>();
  server.on("connection", (socket: Socket) => {
    sockets.add(socket);
    socket.on("error", () => undefined).once("close", () => sockets.delete(socket));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  closing(() => {
    for (const socket of sockets) socket.destroy();
    return new Promise((done) => server.close(done));
  });
  return (server.address() as AddressInfo).port;
}

/** `says`: the first words of the proxy for each way that it is asked for. `more`: they come in the same piece. */
export async function proxyTo(port: number, says = "HTTP/1.1 200 OK\r\n\r\n", more = "") {
  const heard: string[] = [];
  const at = await listening(
    createTcp((client) => {
      client.once("data", (head: Buffer) => {
        heard.push(head.toString("latin1"));
        client.write(says + more);
        if (!/ 200 /.test(says)) return;
        const onward = connect(port, "127.0.0.1").on("error", () => client.destroy());
        client.pipe(onward).pipe(client);
      });
    }),
  );
  return { heard, proxy: { host: "127.0.0.1", port: at } };
}
