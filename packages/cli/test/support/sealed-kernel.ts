/**
 * The kernel in a small checkout whose Ring 0 is sealed, as only the owner may seal a real one. There, and nowhere else, the owner of a test
 * home can turn automatic changes on. It is the checkout of the Rust tests (`crates/harness-guards/tests/common/checkout.rs`), and the programs
 * in it are links to the ones of this checkout: a link is no new program.
 */
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { kernelBinary } from "../../../protocol/test/client/support/real-kernel.ts";

/** Every kernel that this process starts is the sealed one, until the function that it gives is called. */
export function useSealedKernel(): () => void {
  const root = mkdtempSync(join(tmpdir(), "hk-sealed-"));
  const real = dirname(kernelBinary());
  const files: Readonly<Record<string, Buffer | string>> = {
    "Cargo.lock": "version = 4\n",
    "crates/harness-kernel/src/main.rs": "fn main() {}\n",
    "policy/ring0.toml": readFileSync(new URL("../../../../policy/ring0.toml", import.meta.url)),
  };
  const seal = Object.entries(files)
    .map(([name, bytes]) => `${createHash("sha256").update(bytes).digest("hex")}  ${name}\n`)
    .join("");
  for (const [name, bytes] of Object.entries({ ...files, "policy/RING0.sha256": seal })) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), bytes);
  }
  const programs = join(root, "target/debug");
  mkdirSync(programs, { recursive: true });
  for (const name of ["harness-kernel", "harness-code", "word-probe"])
    symlinkSync(join(real, name), join(programs, name));
  const before = process.env.HARNESS_KERNEL_BIN;
  process.env.HARNESS_KERNEL_BIN = join(programs, "harness-kernel");
  return () => {
    if (before === undefined) delete process.env.HARNESS_KERNEL_BIN;
    else process.env.HARNESS_KERNEL_BIN = before;
    rmSync(root, { recursive: true, force: true });
  };
}
