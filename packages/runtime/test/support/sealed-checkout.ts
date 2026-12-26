/**
 * A small checkout whose Ring 0 is sealed, as only the owner may seal a real one. There, and nowhere else, a test can turn automatic changes
 * on. It is the checkout of the Rust and the Python tests (`crates/harness-guards/tests/common/checkout.rs`, `sealed_kernel` in
 * `python/tests/harness_protocol/client_support.py`), and it goes with the home beside which it lies.
 */
import { createHash } from "node:crypto";
import { copyFileSync, linkSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { kernelBinary } from "../../../protocol/test/client/support/real-kernel.ts";

const RING0 = new URL("../../../../policy/ring0.toml", import.meta.url);

export interface SealedCheckout {
  readonly root: string;
  /** The kernel that belongs to it. */
  readonly program: string;
}

export function sealedCheckout(root: string): SealedCheckout {
  const sealed = {
    "Cargo.lock": Buffer.from("version = 4\n"),
    "crates/harness-kernel/src/main.rs": Buffer.from("fn main() {}\n"),
    "policy/ring0.toml": readFileSync(RING0),
  };
  const write = (name: string, bytes: Buffer) => {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), bytes);
  };
  for (const [name, bytes] of Object.entries(sealed)) write(name, bytes);
  const lines = Object.entries(sealed).map(
    ([name, bytes]) => `${createHash("sha256").update(bytes).digest("hex")}  ${name}\n`,
  );
  write("policy/RING0.sha256", Buffer.from(lines.join("")));
  const program = join(root, "target/debug/harness-kernel");
  mkdirSync(dirname(program), { recursive: true });
  // The kernel finds its checkout by the place of its program. A second name of the same file is no new program for the system.
  try {
    linkSync(kernelBinary(), program);
  } catch {
    copyFileSync(kernelBinary(), program); // The temporary folder can lie on another disk, where no second name is possible.
  }
  return { root, program };
}
