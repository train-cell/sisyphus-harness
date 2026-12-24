/** `rollback`: an earlier version of what the harness has learned, over the real kernel and its store (plan H12). */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { KernelClient } from "@harness/protocol";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  kernelBinary,
  makeHome,
  removeHomes,
  startKernel,
  stopKernelAt,
} from "../../protocol/test/client/support/real-kernel.ts";
import { type Around, cli } from "./support/terminal.ts";

const ID = "skill.metrima";
let home: string;
let digests: string[] = [];

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const run = (words: string[], around: Around = {}) =>
  cli(["rollback", ...words], {
    env: { APP_HOME: home, HARNESS_KERNEL_BIN: kernelBinary() },
    ...around,
  });

/** A promotion needs the gate (M4.4), so the store itself is asked, while no kernel has it. */
function promote(sha: string): void {
  const probe = join(dirname(kernelBinary()), "store-probe");
  if (!existsSync(probe)) throw new Error("build it with: cargo build -p harness-store");
  execFileSync(probe, [join(home, "store"), "promote", ID, sha]);
}

beforeAll(async () => {
  home = await makeHome();
  const kernel = await startKernel(home);
  const system = await KernelClient.connect({ appHome: home, as: "system" });
  for (const [index, body] of ["ένα\n", "δύο\n", "τρία\n"].entries()) {
    const file = {
      path: "SKILL.md",
      sha256: sha256(body),
      bytes: Buffer.byteLength(body),
      executable: false,
    };
    const { bytes, executable, path, sha256: digest } = file;
    const version = sha256(JSON.stringify([{ bytes, executable, path, sha256: digest }]));
    const folder = join(home, "candidates", `c${index}`);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "SKILL.md"), body, { mode: 0o644 });
    const before = digests.at(-1);
    await system.call("store.stage_candidate", {
      candidate: `c${index}`,
      manifest: {
        artifact_id: ID,
        kind: "skill",
        ring: "ring_2b",
        version: `1.0.${index}`,
        sha256: version,
        origin: { kind: "human", reference: "με το χέρι" },
        files: [file],
        ...(before === undefined
          ? {}
          : { previous_version: `1.0.${index - 1}`, previous_sha256: before }),
      },
    });
    digests = [...digests, version];
  }
  system.close();
  await stopKernelAt(home);
  await kernel.exited;
  for (const digest of digests) promote(digest);
});

afterAll(async () => {
  await stopKernelAt(home);
  await removeHomes();
});

const live = () => readFileSync(join(home, "store", "artifacts", ID, "live", "SKILL.md"), "utf8");

it("does not write over a change by hand", async () => {
  const file = join(home, "store", "artifacts", ID, "live", "SKILL.md");
  chmodSync(file, 0o644);
  writeFileSync(file, "δικό μου\n");
  const done = await run([ID, "--yes"]);
  expect(live()).toBe("δικό μου\n");
  expect(done.exit).toBe(7);
  expect(`${done.out}${done.err}`).toMatch(/by hand|DRIFT/);
  writeFileSync(file, "τρία\n");
});

it("asks first, and goes back to the version before or to a named one", async () => {
  const alone = await run([ID]);
  expect([alone.exit, alone.err]).toEqual([3, expect.stringContaining("1.0.2")]);
  const answered = (line: string): Around => ({
    isTerminal: true,
    replies: [["Bring this version back?", line]],
  });
  const no = await run([ID], answered(""));
  expect([no.exit, live()]).toEqual([3, "τρία\n"]);
  const yes = await run([ID, "--json"], answered("ναι"));
  expect([yes.exit, live()]).toEqual([0, "δύο\n"]);
  expect(yes.json()).toMatchObject({ outcome: "rolled_back", promoted_sha256: digests[2] });
  const first = await run([ID, "--yes", "--to", (digests[0] ?? "").slice(0, 8)]);
  expect([first.exit, live()]).toEqual([0, "ένα\n"]);
  const end = await run([ID, "--yes"]);
  expect([end.exit, end.err]).toEqual([2, expect.stringContaining("no version before 1.0.0")]);
});

it("refuses what is not there", async () => {
  for (const words of [["skill.nobody"], ["../x"], [ID, "--to", "xyz"], []])
    expect((await run(words)).exit).toBe(2);
});
