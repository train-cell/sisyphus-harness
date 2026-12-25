/**
 * The table of rings (decision D44), against the kit and against the real kernel. The store of the kernel passes the same table in
 * `crates/harness-store/tests/ring.rs`, also for the bytes that no plugin can hold.
 */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { KernelHome } from "../../runtime/test/support/kernel-run.ts";
import {
  type ArtifactKind,
  contentRing,
  isText,
  kernelKindOf,
  kernelRingOf,
  loadSource,
  type OrganKind,
  type OrganRing,
} from "../src/index.ts";
import { newFolder, removeFolders, writeFile, writePlugin } from "./support/folder.ts";
import { closeKernel, openKernel } from "./support/kernel.ts";

interface Row {
  readonly name: string;
  readonly organ_kind: OrganKind;
  readonly artifact_kind: ArtifactKind;
  readonly files: readonly {
    readonly path: string;
    readonly text?: string;
    readonly hex?: string;
    readonly executable?: boolean;
  }[];
  readonly ring: OrganRing;
}

const table = JSON.parse(
  readFileSync(new URL("../../../evals/contracts/rings.json", import.meta.url), "utf8"),
) as { readonly cases: readonly Row[] };

const filesOf = (row: Row) =>
  row.files.map((file) => ({
    path: file.path,
    bytes: new Uint8Array(
      file.hex === undefined ? Buffer.from(file.text ?? "") : Buffer.from(file.hex, "hex"),
    ),
    executable: file.executable ?? false,
  }));

let at: KernelHome;
beforeAll(async () => {
  at = await openKernel();
});
afterAll(async () => {
  await closeKernel(at);
  removeFolders();
});

describe("ring table: the kit and the kernel on the same content", () => {
  it.each(table.cases.map((row) => [row.name, row] as const))("%s", async (_name, row) => {
    const files = filesOf(row);
    expect(contentRing(row.organ_kind, files).ring).toBe(row.ring);
    const folder = writePlugin(
      newFolder(),
      {},
      // A gateway, a backend and a surface are delivered in Ring 1 only.
      { kind: row.organ_kind, ring: row.ring },
    );
    for (const file of files) writeFile(folder, file.path, file.bytes, file.executable);
    // What is no text cannot be a part of any plugin.
    if (files.some((file) => !isText(file.bytes))) {
      expect(() => loadSource(folder)).toThrow(/UTF-8|NUL/);
      return;
    }
    if (row.organ_kind === "skill_hook" && row.ring === "ring_1") {
      expect(() => loadSource(folder)).toThrow("is delivered in");
      return;
    }
    const plugin = loadSource(folder);
    expect(kernelKindOf(plugin)).toBe(row.artifact_kind);
    const name = `row-${table.cases.indexOf(row)}`;
    expect(await kernelRingOf(at.system, at.home, plugin, name)).toBe(row.ring);
  });

  it("has every case of the table", () => {
    expect(table.cases.length).toBeGreaterThanOrEqual(40);
  });
});
