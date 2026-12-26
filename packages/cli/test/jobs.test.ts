/** `jobs` over the real kernel: the list, the reading and the stop of a job that is not there (plan H12, §7.6). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  kernelBinary,
  killKernel,
  removeHomes,
} from "../../protocol/test/client/support/real-kernel.ts";
import { type KernelHome, kernelHome } from "../../runtime/test/support/kernel-run.ts";
import { cli } from "./support/terminal.ts";

let at: KernelHome;
let env: Record<string, string>;
const run = (words: string[]) => cli(words, { env });

beforeAll(async () => {
  at = await kernelHome();
  env = { APP_HOME: at.home, HARNESS_KERNEL_BIN: kernelBinary() };
});

afterAll(async () => {
  at.system.close();
  at.owner.close();
  await killKernel(at.kernel);
  await removeHomes();
});

describe("jobs", () => {
  it("says that there are no jobs, and as JSON an empty list", async () => {
    expect(await run(["jobs"])).toMatchObject({ exit: 0, out: "no jobs\n" });
    const asJson = await run(["jobs", "--json"]);
    expect({ exit: asJson.exit, json: asJson.json() }).toEqual({ exit: 0, json: [] });
  });

  it("asks for the ID of a job to read or stop it", async () => {
    const read = await run(["jobs", "read"]);
    const stop = await run(["jobs", "stop"]);
    expect([read.exit, stop.exit]).toEqual([2, 2]);
    expect(read.err).toContain("jobs read needs JOB");
    expect(stop.err).toContain("jobs stop needs JOB");
  });

  it("refuses a job that the kernel does not know, with its code", async () => {
    const read = await run(["jobs", "read", "job-none", "--json"]);
    const stop = await run(["jobs", "stop", "job-none", "--json"]);
    expect(read.exit).not.toBe(0);
    expect(stop.exit).not.toBe(0);
    expect(read.json()).toMatchObject({ error: { code: "ERR_NOT_FOUND" } });
    expect(stop.json()).toMatchObject({ error: { code: "ERR_NOT_FOUND" } });
  });
});
