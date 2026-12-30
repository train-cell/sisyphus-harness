/** A run holds nine clients as long as it works, so many runs fill a kernel, and it has room again when one of them ends. */
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { KernelClient } from "../../src/client/client.ts";
import { ensureKernel } from "../../src/client/ensure.ts";
import { KernelError } from "../../src/client/errors.ts";
import { readToken } from "../../src/client/token.ts";
import {
  kernelBinary,
  killKernel,
  makeHome,
  type RunningKernel,
  removeHomes,
  startKernel,
} from "./support/real-kernel.ts";

/** So many places has a kernel whose user may have 256 open files. */
const MOST = 64;
/** For the clients that have to get in: on a computer full of other work the greeting alone can take more than the usual five seconds. */
const PATIENT = { as: "system", deadlineMs: 30_000 } as const;
let home: string;
let kernel: RunningKernel;
let held: KernelClient[];

beforeEach(async () => {
  home = await makeHome();
  const small = join(home, "small-kernel.sh");
  const text = `#!/bin/sh\nulimit -n 256 && exec "${kernelBinary()}" "$@"\n`;
  await writeFile(small, text, { mode: 0o700 });
  kernel = await startKernel(home, undefined, small);
  held = [];
  while (held.length < MOST) held.push(await KernelClient.connect({ appHome: home, ...PATIENT }));
});
afterEach(async () => {
  for (const client of held) client.close();
  await killKernel(kernel);
  await removeHomes();
});

const refusalOf = (opened: Promise<KernelClient>): Promise<unknown> =>
  opened.then(
    (client) => {
      held.push(client);
      return "it is in";
    },
    (error: unknown) => (error instanceof KernelError ? error.code : error),
  );

it("a client that comes when the kernel is full waits for a place, and is in when one is free", async () => {
  let isIn = false;
  const late = KernelClient.connect({ appHome: home, ...PATIENT }).then((client) => {
    isIn = true;
    held.push(client);
    return client;
  });
  await new Promise((done) => setTimeout(done, 300));
  expect(isIn).toBe(false);
  held.shift()?.close();
  expect(await (await late).call("kernel.ping", {})).toMatchObject({ pong: true });
});

it("without a free place it hears why, when its time for connecting is over and not before", async () => {
  const began = performance.now();
  const asked = { appHome: home, as: "system", deadlineMs: 600 } as const;
  expect(await refusalOf(KernelClient.connect(asked))).toBe("ERR_TOO_MANY_CLIENTS");
  expect(performance.now() - began).toBeGreaterThan(300);
  expect(performance.now() - began).toBeLessThan(3_000);
});

it("many that come at once all get a place, one after the other", async () => {
  const late = Array.from({ length: 24 }, () =>
    KernelClient.connect({ appHome: home, ...PATIENT }).then(async (client) => {
      await new Promise((done) => setTimeout(done, 50));
      client.close();
    }),
  );
  for (const client of held.splice(0, 4)) client.close();
  await Promise.all(late);
});

/**
 * Another home, whose socket ends some of the connections before a word is said and leads the others to the real kernel. `hasSpoken`: the kernel
 * has said something to one of them. The words of its refusal can be lost here too, when it has closed before the line of the client is written.
 * Then the client hears of the end, as it does without this socket between them.
 */
async function behindAnEnd(
  isEnded: (place: number, hasSpoken: boolean) => boolean,
): Promise<{ home: string; close: () => void }> {
  const front = await makeHome();
  const [from, to] = [join(home, "run"), join(front, "run")];
  await mkdir(to, { mode: 0o700 });
  await copyFile(join(from, "system.token"), join(to, "system.token"));
  let place = 0;
  let hasSpoken = false;
  // stands in: a kernel that has refused and closed before this client could write. When exactly that happens is luck with the real one.
  const server = createServer((socket) => {
    socket.on("error", () => undefined);
    place += 1;
    if (isEnded(place, hasSpoken)) {
      socket.destroy();
      return;
    }
    const real = connect(join(from, "kernel.sock"));
    real.on("error", () => socket.destroy());
    real.on("data", () => {
      hasSpoken = true;
    });
    socket.pipe(real).pipe(socket);
  });
  await new Promise<void>((done) => server.listen(join(to, "kernel.sock"), done));
  return { home: front, close: () => server.close() };
}

it("a refusal whose words are lost is followed by another try, and not by one after the other without an end", async () => {
  held.shift()?.close();
  const passing = await behindAnEnd((place) => place <= 3);
  const late = await KernelClient.connect({ appHome: passing.home, ...PATIENT });
  expect(await late.call("kernel.ping", {})).toMatchObject({ pong: true });
  late.close();
  passing.close();

  const lasting = await behindAnEnd((place) => place <= 4);
  const refused = await refusalOf(KernelClient.connect({ appHome: lasting.home, as: "system" }));
  expect(refused).toBe("ERR_CONNECTION_LOST");
  lasting.close();
});

it("a client that knows that the kernel is full waits on, also when the words of later refusals are lost", async () => {
  const passing = await behindAnEnd((place, hasSpoken) => hasSpoken && place < 9);
  const late = KernelClient.connect({ appHome: passing.home, ...PATIENT });
  await new Promise((done) => setTimeout(done, 300));
  held.shift()?.close();
  held.push(await late);
  passing.close();

  while (held.length < MOST) held.push(await KernelClient.connect({ appHome: home, ...PATIENT }));
  const lasting = await behindAnEnd((_place, hasSpoken) => hasSpoken);
  const asked = { appHome: lasting.home, as: "system", deadlineMs: 1_500 } as const;
  expect(await refusalOf(KernelClient.connect(asked))).toBe("ERR_TOO_MANY_CLIENTS");
  lasting.close();
});

it("whoever looks for a kernel waits for a place at a full one as every client does, and starts no other", async () => {
  const found = ensureKernel({ appHome: home, binary: kernelBinary() });
  // A kernel that hangs is given up after one second, and this one does not hang.
  const goes = setTimeout(() => held.shift()?.close(), 2_000);
  try {
    expect(await found).toMatchObject({ started: false });
  } finally {
    clearTimeout(goes);
  }
});

it("so many in one moment that the queue of the system is full all get a place, and none hears that no kernel runs", async () => {
  for (const client of held.splice(0)) client.close();
  const token = await readToken(home, "system.token");
  const socketPath = join(home, "run", "kernel.sock");
  const come = async () => {
    const client = await KernelClient.connectWith({ socketPath, token, deadlineMs: 60_000 });
    client.close();
  };
  await Promise.all(Array.from({ length: 300 }, come));
}, 90_000);

it("a socket that a killed kernel has left behind is tried a few times and then told, long before the time is over", async () => {
  await killKernel(kernel);
  const began = performance.now();
  expect(await refusalOf(KernelClient.connect({ appHome: home, ...PATIENT }))).toBe(
    "ERR_KERNEL_NOT_RUNNING",
  );
  expect(performance.now() - began).toBeLessThan(5_000);
});
