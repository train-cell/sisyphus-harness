/**
 * One table of cases for the ring, run through the SDK and through the real kernel on the same content. Each row states the ring
 * that the SDK gives, the ring that the kernel gives, and the reason when they differ. The list of differences is itself checked, so
 * a change of either side shows up here. The kernel's rules are in crates/harness-store/src/artifacts/ring.rs (Ring 0, not ours).
 * An archive is not a row: the loader refuses its control bytes before any ring is given (ring.test.ts covers the rule itself).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { removeHomes, stopKernelAt } from "../../protocol/test/client/support/real-kernel.ts";
import { type KernelHome, kernelHome } from "../../runtime/test/support/kernel-run.ts";
import {
  contentRing,
  effectiveRing,
  kernelRingOf,
  loadSource,
  type OrganKind,
} from "../src/index.ts";
import { newFolder, removeFolders, writePlugin } from "./support/folder.ts";

interface Row {
  readonly name: string;
  readonly kind: OrganKind;
  readonly files: Record<string, string>;
  /** Rights that the manifest declares. They raise the SDK's ring; the kernel's ring ignores them. */
  readonly rights?: { permission: string; scopes: string[] }[];
  readonly sdk: string;
  readonly kernel: string;
  /** Why the two differ. Empty when they agree. */
  readonly why?: string;
}

const SAME = "";

/** The rows. The kernel's expected ring is read from ring.rs: the strictest of the kind floor and each file's floor. */
const ROWS: Row[] = [
  {
    name: "text skill",
    kind: "skill_hook",
    files: { "SKILL.md": "# Οδηγία\n\nΓράψε σύντομα.\n" },
    sdk: "ring_2a",
    kernel: "ring_2a",
    why: SAME,
  },
  {
    name: "shebang in a .txt file",
    kind: "skill_hook",
    files: { "notes.txt": "#!/bin/sh\necho hi\n" },
    sdk: "ring_2b",
    kernel: "ring_2b",
    why: SAME,
  },
  {
    name: "executable file named run",
    kind: "skill_hook",
    files: { run: "echo hi\n" },
    sdk: "ring_2b",
    kernel: "ring_2b",
    why: SAME,
  },
  {
    name: "python script",
    kind: "skill_hook",
    files: { "check.py": "print(1)\n" },
    sdk: "ring_2b",
    kernel: "ring_2b",
    why: SAME,
  },
  {
    name: "shell script in upper case",
    kind: "skill_hook",
    files: { "SETUP.SH": "echo\n" },
    sdk: "ring_2b",
    kernel: "ring_2b",
    why: SAME,
  },
  {
    name: "a Markdown file that starts with a shebang",
    kind: "skill_hook",
    files: { "SKILL.md": "#!/bin/sh\n# Οδηγία\n" },
    sdk: "ring_2b",
    kernel: "ring_2b",
    why: SAME,
  },
  {
    name: "fenced bash in SKILL.md",
    kind: "skill_hook",
    files: { "SKILL.md": "# x\n\n```bash\nrm -rf build\n```\n" },
    sdk: "ring_2a",
    kernel: "ring_2a",
    why: SAME,
  },
  {
    name: "script tag in a .txt file",
    kind: "skill_hook",
    files: { "page.txt": "<html><script>x()</script></html>" },
    sdk: "ring_2a",
    kernel: "ring_2a",
    why: SAME,
  },
  {
    name: "HTML file",
    kind: "skill_hook",
    files: { "page.html": "<html><script>x()</script></html>" },
    sdk: "ring_2b",
    kernel: "ring_2a",
    why: "the kernel has no rule for HTML; the SDK says a page is not data",
  },
  {
    name: "CSV table",
    kind: "skill_hook",
    files: { "table.csv": "a,b\n1,2\n" },
    sdk: "ring_2b",
    kernel: "ring_2a",
    why: "the kernel has no list of data endings; the SDK says a text file with another ending is not data",
  },
  {
    name: "hook file with a top-level command",
    kind: "skill_hook",
    files: { "hooks/hook.json": '{"hook_id":"a","command":["node","x.mjs"]}' },
    sdk: "ring_2b",
    kernel: "ring_2a",
    why: "the kernel does not read hook commands in a JSON file",
  },
  {
    name: "command two levels down in JSON",
    kind: "skill_hook",
    files: { "set.json": '{"tests":[{"command":["node"]}]}' },
    sdk: "ring_2b",
    kernel: "ring_2a",
    why: "the kernel does not read a command at depth",
  },
  {
    name: "text-only tokenizer",
    kind: "tokenizer",
    files: { "profile.md": "# p\n" },
    sdk: "ring_2a",
    kernel: "ring_2a",
    why: SAME,
  },
  {
    name: "text-only toolpack",
    kind: "toolpack",
    files: { "README.md": "# t\n" },
    sdk: "ring_2b",
    kernel: "ring_2b",
    why: SAME,
  },
  {
    name: "text-only automation",
    kind: "automation",
    files: { "README.md": "# a\n" },
    sdk: "ring_2b",
    kernel: "ring_2b",
    why: SAME,
  },
  {
    name: "text-only memory_context",
    kind: "memory_context",
    files: { "README.md": "# m\n" },
    sdk: "ring_2a",
    kernel: "ring_2a",
    why: SAME,
  },
  {
    name: "text-only gateway",
    kind: "gateway",
    files: { "README.md": "# g\n" },
    sdk: "ring_1",
    kernel: "ring_1",
    why: SAME,
  },
  {
    name: "gateway with a script",
    kind: "gateway",
    files: { "entry.mjs": "export {};\n" },
    sdk: "ring_1",
    kernel: "ring_1",
    why: SAME,
  },
  {
    name: "toolpack with a script",
    kind: "toolpack",
    files: { "entry.mjs": "export {};\n" },
    sdk: "ring_2b",
    kernel: "ring_2b",
    why: SAME,
  },
  {
    name: "skill that declares fs_write for the whole project",
    kind: "skill_hook",
    files: { "SKILL.md": "# x\n" },
    rights: [{ permission: "fs_write", scopes: ["."] }],
    sdk: "ring_2b",
    kernel: "ring_2a",
    why: "a right raises the SDK's ring; the kernel's ring is for the content and ignores rights",
  },
];

/** The rows where the two differ. The reviewer decides which of these the kernel should close. */
const DIFFERENCES = ROWS.filter((row) => row.kernel !== row.sdk).map((row) => row.name);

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

describe("ring table: the SDK and the kernel on the same content", () => {
  it.each(ROWS.map((row) => [row.name, row] as const))(
    "%s",
    async (_name, row) => {
      const folder = writePlugin(newFolder(), row.files, {
        kind: row.kind,
        ring: row.sdk,
        permissions: row.rights ?? [],
      });
      const plugin = loadSource(folder);
      const sdk = row.rights
        ? effectiveRing(plugin.manifest.kind, plugin.files, ["fs_write"]).ring
        : contentRing(plugin.manifest.kind, plugin.files).ring;
      expect(sdk).toBe(row.sdk);
      const kernel = await kernelRingOf(
        at.system,
        at.home,
        plugin,
        `table-${row.name.length}-${Math.random().toString(36).slice(2, 8)}`,
      );
      expect(kernel).toBe(row.kernel);
    },
    120_000,
  );

  it("the rows where the SDK and the kernel differ are exactly the listed ones, and each names a reason", () => {
    expect(DIFFERENCES).toEqual([
      "HTML file",
      "CSV table",
      "hook file with a top-level command",
      "command two levels down in JSON",
      "skill that declares fs_write for the whole project",
    ]);
    for (const row of ROWS.filter((item) => item.kernel !== item.sdk))
      expect(row.why).not.toBe(SAME);
  });
});
