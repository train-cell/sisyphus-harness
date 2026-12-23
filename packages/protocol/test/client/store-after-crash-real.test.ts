/**
 * A store write repeated after a crash gives the first answer, against the real kernel. The kernel answers a blob write,
 * is killed with SIGKILL, and is started again on the same home. The same write, sent through a new client, must get the
 * first answer, field for field.
 */
import { afterEach, describe, expect, it } from "vitest";

import { KernelClient } from "../../src/client/client.ts";
import {
  killKernel,
  makeHome,
  type RunningKernel,
  removeHomes,
  startKernel,
} from "./support/real-kernel.ts";

const running: RunningKernel[] = [];
const clients: KernelClient[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  for (const kernel of running.splice(0)) await killKernel(kernel);
  await removeHomes();
});

const BLOB = { project_id: "proj-alpha", retention_class: "session", data_hex: "00ff" } as const;

describe("a store write repeated after a crash, against the real kernel", () => {
  it("gives the first answer, field for field", async () => {
    const home = await makeHome();
    const kernel = await startKernel(home);
    running.push(kernel);
    const first = await KernelClient.connect({ appHome: home, as: "system" });
    clients.push(first);
    const answer = await first.call("store.put_blob", BLOB);

    await killKernel(kernel);
    running.push(await startKernel(home));
    const second = await KernelClient.connect({ appHome: home, as: "system" });
    clients.push(second);
    const repeat = await second.call("store.put_blob", BLOB);

    expect(repeat).toEqual(answer);
  }, 30_000);
});
