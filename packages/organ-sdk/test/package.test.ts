import {
  mkdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadPackage, loadSource, OrganError, packFolder, readFolder } from "../src/index.ts";
import { newFolder, removeFolders, writeFile, writePlugin } from "./support/folder.ts";

afterEach(removeFolders);

function codeOf(run: () => unknown): string | null {
  try {
    run();
    return null;
  } catch (error) {
    if (error instanceof OrganError) return error.code;
    throw error;
  }
}

describe("package", () => {
  it("a package has checksums for each file and a version digest, and loads again", () => {
    const source = writePlugin(
      newFolder(),
      { "SKILL.md": "# Οδηγία\n", "scripts/run.sh": "echo ok\n" },
      { ring: "ring_2b" },
    );
    const destination = join(newFolder(), "pack");
    const packed = packFolder(source, destination);
    expect(packed.manifest.files.map((f) => f.path)).toEqual(["SKILL.md", "scripts/run.sh"]);
    expect(packed.ring.ring).toBe("ring_2b");
    const again = loadPackage(destination);
    expect(again.digest).toBe(packed.digest);
    expect(
      JSON.parse(readFileSync(join(destination, "checksums.json"), "utf8")).version_sha256,
    ).toBe(packed.digest);
  });

  it("the executable bit of a file is kept in the package", () => {
    const source = writePlugin(
      newFolder(),
      { run: "echo ok\n", "SKILL.md": "x\n" },
      { ring: "ring_2b" },
    );
    const destination = join(newFolder(), "pack");
    packFolder(source, destination);
    expect(statSync(join(destination, "run")).mode & 0o111).not.toBe(0);
  });

  it("a package whose file changed after packing is refused as drift", () => {
    const source = writePlugin(newFolder(), { "SKILL.md": "# Οδηγία\n" });
    const destination = join(newFolder(), "pack");
    packFolder(source, destination);
    writeFile(destination, "SKILL.md", "# Άλλο κείμενο\n");
    expect(codeOf(() => loadPackage(destination))).toBe("ERR_PACKAGE_DRIFT");
  });

  it("a package whose checksums do not name its files is refused", () => {
    const source = writePlugin(newFolder(), { "SKILL.md": "# Οδηγία\n" });
    const destination = join(newFolder(), "pack");
    packFolder(source, destination);
    writeFileSync(join(destination, "checksums.json"), `{"version_sha256":"${"a".repeat(64)}"}`);
    expect(codeOf(() => loadPackage(destination))).toBe("ERR_DIGEST");
  });

  it("a package whose manifest changed after packing is refused, also when no file did", () => {
    const source = writePlugin(newFolder(), { "SKILL.md": "# Οδηγία\n" });
    const destination = join(newFolder(), "pack");
    packFolder(source, destination);
    const place = join(destination, "organ.json");
    const manifest = JSON.parse(readFileSync(place, "utf8"));
    writeFileSync(
      place,
      JSON.stringify({ ...manifest, permissions: [{ permission: "fs_read", scopes: ["."] }] }),
    );
    expect(codeOf(() => loadPackage(destination))).toBe("ERR_DIGEST");
  });

  it("the checksums are scanned like every other file", () => {
    const folder = writePlugin(newFolder(), { "SKILL.md": "x\n" });
    writeFile(folder, "checksums.json", JSON.stringify({ token: "q".repeat(24) }));
    expect(codeOf(() => loadSource(folder))).toBe("ERR_SECRET");
  });

  it("a package is never written over another one", () => {
    const source = writePlugin(newFolder(), { "SKILL.md": "x\n" });
    const destination = join(newFolder(), "pack");
    packFolder(source, destination);
    expect(codeOf(() => packFolder(source, destination))).toBe("ERR_PACKAGE_EXISTS");
  });

  it("a link in the folder is refused, because the store refuses links too", () => {
    const folder = writePlugin(newFolder(), { "SKILL.md": "x\n" });
    symlinkSync("/etc/hosts", join(folder, "hosts.txt"));
    expect(codeOf(() => loadSource(folder))).toBe("ERR_LINK");
  });

  it("an empty folder inside the plugin is refused", () => {
    const folder = writePlugin(newFolder(), { "SKILL.md": "x\n" });
    mkdirSync(join(folder, "empty"));
    expect(codeOf(() => readFolder(folder))).toBe("ERR_EMPTY_FOLDER");
  });

  it("a folder that is not a folder is refused", () => {
    const folder = writePlugin(newFolder(), { "SKILL.md": "x\n" });
    expect(codeOf(() => readFolder(join(folder, "organ.json")))).toBe("ERR_NOT_A_FOLDER");
  });

  it("a folder with too many files or too many bytes is refused before it is read", () => {
    const many = writePlugin(newFolder(), { "SKILL.md": "x\n" });
    for (let at = 1; at < 256; at += 1) writeFile(many, `n/${at}.txt`, "x\n");
    expect(codeOf(() => readFolder(many))).toBeNull();
    writeFile(many, "n/one-more.txt", "x\n");
    expect(codeOf(() => readFolder(many))).toBe("ERR_TOO_LARGE");

    const large = newFolder();
    writeFile(large, "a.txt", "a".repeat(2 << 20));
    writeFile(large, "b.txt", "b".repeat(2 << 20));
    expect(codeOf(() => readFolder(large))).toBeNull();
    writeFile(large, "c.txt", "c");
    expect(codeOf(() => readFolder(large))).toBe("ERR_TOO_LARGE");
    // A gigabyte that is only a hole on the disk: whoever reads it all needs a gigabyte of memory.
    const hole = newFolder();
    writeFile(hole, "hole.txt", "");
    truncateSync(join(hole, "hole.txt"), 2 ** 30);
    expect(codeOf(() => readFolder(hole))).toBe("ERR_TOO_LARGE");
  });

  it("a name with a decomposed Greek letter is kept as NFC, as the kernel keeps it", () => {
    const folder = writePlugin(newFolder(), { "οδηγίες.md": "# Οδηγίες\n" });
    const names = readFolder(folder).map((file) => file.path);
    expect(names).toEqual(["οδηγίες.md".normalize("NFC")]);
  });
});
