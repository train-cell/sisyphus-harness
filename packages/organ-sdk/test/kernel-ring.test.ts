/** The ring of the SDK and the ring of the real kernel on the same files. Gaps of the kernel are `it.fails`: they pass now, and turn red when the kernel is fixed. */
import { chmodSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { removeHomes, stopKernelAt } from "../../protocol/test/client/support/real-kernel.ts";
import { type KernelHome, kernelHome } from "../../runtime/test/support/kernel-run.ts";
import {
  contentRing,
  kernelRingOf,
  loadSource,
  type OrganKind,
  type Plugin,
} from "../src/index.ts";
import { newFolder, removeFolders, writeFile, writePlugin } from "./support/folder.ts";

let at: KernelHome;
beforeAll(async () => {
  at = await kernelHome();
}, 120_000);
afterAll(async () => {
  at.system.close();
  at.owner.close();
  await stopKernelAt(at.home);
  await at.kernel.exited;
  await removeHomes();
  removeFolders();
}, 120_000);

let count = 0;
/** A plugin with the given content, loaded from disk the way the SDK loads every plugin. */
function plugin(
  kind: OrganKind,
  files: Record<string, string>,
  ring = "ring_2a",
  permissions: { permission: string; scopes: string[] }[] = [],
): Plugin {
  count += 1;
  const folder = writePlugin(newFolder(), files, { kind, ring, permissions });
  return loadSource(folder);
}

/** The ring of the SDK on the content only, which is what the kernel can also see. */
const sdkRing = (p: Plugin) => contentRing(p.manifest.kind, p.files).ring;
const kernelRing = (p: Plugin) =>
  kernelRingOf(at.system, at.home, p, `probe-${count}-${Math.random().toString(36).slice(2, 8)}`);

describe("kernel ring", () => {
  it("the ring of the SDK agrees with the kernel on a text skill", async () => {
    const p = plugin("skill_hook", { "SKILL.md": "# Οδηγία\n\nΓράψε σύντομα.\n" });
    expect(await kernelRing(p)).toBe(sdkRing(p));
    expect(sdkRing(p)).toBe("ring_2a");
  }, 120_000);

  it("a renamed script with a shebang keeps Ring 2B in both", async () => {
    const p = plugin("skill_hook", { "notes.txt": "#!/bin/sh\necho hi\n" }, "ring_2b");
    expect(await kernelRing(p)).toBe("ring_2b");
    expect(sdkRing(p)).toBe("ring_2b");
  }, 120_000);

  it("an executable file keeps Ring 2B in both, under a Greek name", async () => {
    const folder = newFolder();
    writePlugin(folder, { έλεγχος: "echo\n" }, { kind: "skill_hook", ring: "ring_2b" });
    chmodSync(`${folder}/έλεγχος`, 0o755);
    const p = loadSource(folder);
    expect(await kernelRing(p)).toBe("ring_2b");
    expect(sdkRing(p)).toBe("ring_2b");
  }, 120_000);

  it("a script with a script extension is Ring 2B in both", async () => {
    const p = plugin("skill_hook", { "check.py": "print(1)\n" }, "ring_2b");
    expect(await kernelRing(p)).toBe("ring_2b");
    expect(sdkRing(p)).toBe("ring_2b");
  }, 120_000);

  it("host code is Ring 1 in both", async () => {
    // Host code belongs to a kind of Ring 1 (a backend); a skill may not be delivered in Ring 1.
    const p = plugin("backend", { "src/lib.rs": "fn main() {}\n" }, "ring_1");
    expect(await kernelRing(p)).toBe("ring_1");
    expect(sdkRing(p)).toBe("ring_1");
  }, 120_000);

  it("the floor of each kind is the same in both", async () => {
    const gateway = plugin("backend", { "README.md": "# Γέφυρα\n" }, "ring_1");
    const automation = plugin("automation", { "README.md": "# Αυτοματισμός\n" }, "ring_2b", [
      { permission: "cron_register", scopes: ["."] },
    ]);
    const toolpack = plugin("toolpack", { "README.md": "# Εργαλεία\n" }, "ring_2b");
    const memory = plugin("memory_context", { "policy.json": '{"slots":{}}' }, "ring_2a");
    for (const p of [gateway, automation, toolpack, memory]) {
      expect(await kernelRing(p)).toBe(sdkRing(p));
    }
    expect(sdkRing(gateway)).toBe("ring_1");
    expect(sdkRing(automation)).toBe("ring_2b");
  }, 240_000);

  // Gaps of the kernel (Ring 0, `crates/harness-store/src/artifacts/ring.rs`). Each one passes now because the kernel says less than the
  // content can do. When the kernel learns the rule, the test turns red: then the gap is closed and this line is changed.
  // Not a gap: the harness never starts a Markdown file, so a fence is text in both the SDK and the kernel.
  it("a fenced script in Markdown is Ring 2A in both", async () => {
    const p = plugin(
      "skill_hook",
      { "SKILL.md": "# Οδηγία\n\n```bash\nrm -rf build\n```\n" },
      "ring_2a",
    );
    expect(await kernelRing(p)).toBe("ring_2a");
    expect(sdkRing(p)).toBe("ring_2a");
  }, 120_000);

  it.fails("GAP kernel: HTML with a script raises the ring to Ring 2B", async () => {
    const p = plugin("skill_hook", { "page.txt": "<html><script>x()</script></html>" }, "ring_2b");
    expect(await kernelRing(p)).toBe("ring_2b");
  }, 120_000);

  it.fails("GAP kernel: an archive under a text name raises the ring to Ring 2B", async () => {
    const folder = newFolder();
    writePlugin(folder, {}, { kind: "skill_hook", ring: "ring_2b" });
    writeFile(folder, "data.bin", Uint8Array.of(0x50, 0x4b, 0x03, 0x04, 0, 0));
    const p = loadSource(folder);
    expect(await kernelRing(p)).toBe("ring_2b");
  }, 120_000);

  it.fails("GAP kernel: a hook with a command raises the ring to Ring 2B", async () => {
    const p = plugin(
      "skill_hook",
      { "hook.json": '{"hook_id":"a","command":["node","x.mjs"]}' },
      "ring_2b",
    );
    expect(await kernelRing(p)).toBe("ring_2b");
  }, 120_000);
});
