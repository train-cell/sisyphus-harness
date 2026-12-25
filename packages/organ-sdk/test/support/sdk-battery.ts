/**
 * The SDK's own battery, a test of the SDK and not of any plugin: each case spoils a copy of a plugin and expects the SDK to refuse it
 * with the stated code. It is not part of the receipt of a plugin. Each case: copies a plugin into a scratch folder, makes one bad change
 * in it, and expects the SDK to refuse the copy with a stated code. Each case copies a plugin into a scratch folder, makes one bad change in it, and expects the SDK to refuse
 * the copy with a stated code. The same cases run for every kind, so each organ is tested against the same refusals. Fake secrets,
 * home paths and mail addresses are built at run time, so no fixture holds a value that a scanner would find.
 */
import { cpSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OrganError, type OrganErrorCode } from "../../src/errors.ts";
import { loadPackage, loadSource, type Plugin, packFolder } from "../../src/plugin.ts";

type Target = "source" | "package";

interface Case {
  readonly id: string;
  readonly description: string;
  /** `source` loads the copy as a folder; `package` packs the plugin first and loads the package. */
  readonly target: Target;
  readonly expect: OrganErrorCode;
  readonly change: (folder: string, plugin: Plugin) => void;
}

export interface BatteryResult {
  readonly id: string;
  readonly expect: OrganErrorCode;
  /** The code that the SDK answered, or null when it loaded the copy without a refusal. */
  readonly got: OrganErrorCode | null;
  readonly ok: boolean;
}

export interface Battery {
  readonly results: readonly BatteryResult[];
  readonly total: number;
  readonly refused: number;
}

type Manifest = Record<string, unknown> & {
  permissions: { permission: string; scopes: string[] }[];
};

function editManifest(folder: string, edit: (manifest: Manifest) => void): void {
  const path = join(folder, "organ.json");
  const manifest = JSON.parse(readFileSync(path, "utf8")) as Manifest;
  edit(manifest);
  writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`);
}

function writeText(folder: string, path: string, text: string): void {
  mkdirSync(join(folder, path, ".."), { recursive: true });
  writeFileSync(join(folder, path), text);
}

// Built at run time: a made-up key, a made-up home folder, a made-up mail address and telephone number.
const FAKE_KEY = `api_key = "${"k".repeat(24)}"`;
const FAKE_HOME = ["", "Users", "pat", "notes"].join("/");
const FAKE_MAIL = ["pat", "@", "mail.test"].join("");
const FAKE_PHONE = `+30 ${[6, 9, 4, 5, 5, 5, 1, 2, 3, 4].join("")}`;

const CASES: readonly Case[] = [
  {
    id: "ring_too_low",
    description: "a host file (Ring 1) under a declared Ring 2A is refused",
    target: "source",
    expect: "ERR_RING_TOO_LOW",
    change: (folder) => {
      editManifest(folder, (m) => {
        m.ring = "ring_2a";
      });
      writeText(folder, "helper.rs", "fn main() {}\n");
    },
  },
  {
    id: "secret_in_text",
    description: "a key-shaped secret in a text file is refused",
    target: "source",
    expect: "ERR_SECRET",
    change: (folder) => writeText(folder, "notes.md", `${FAKE_KEY}\n`),
  },
  {
    id: "hidden_character",
    description: "a zero-width space in a text file is refused",
    target: "source",
    expect: "ERR_HIDDEN_CHARACTER",
    change: (folder) => writeText(folder, "notes.md", "Γεια\u200Bσου\n"),
  },
  {
    id: "personal_home_path",
    description: "a person's home folder in a text file is refused",
    target: "source",
    expect: "ERR_PERSONAL_DATA",
    change: (folder) => writeText(folder, "notes.md", `${FAKE_HOME}\n`),
  },
  {
    id: "personal_mail",
    description: "a mail address outside the example domains is refused",
    target: "source",
    expect: "ERR_PERSONAL_DATA",
    change: (folder) => writeText(folder, "notes.md", `${FAKE_MAIL}\n`),
  },
  {
    id: "personal_phone",
    description: "a telephone number other than the placeholder is refused",
    target: "source",
    expect: "ERR_PERSONAL_DATA",
    change: (folder) => writeText(folder, "notes.md", `${FAKE_PHONE}\n`),
  },
  {
    id: "link",
    description: "a link inside the folder is refused",
    target: "source",
    expect: "ERR_LINK",
    change: (folder) => symlinkSync("organ.json", join(folder, "link.md")),
  },
  {
    id: "empty_folder",
    description: "an empty folder inside the plugin is refused",
    target: "source",
    expect: "ERR_EMPTY_FOLDER",
    change: (folder) => mkdirSync(join(folder, "empty")),
  },
  {
    id: "bad_file_name",
    description: "a file name with a control character is refused",
    target: "source",
    expect: "ERR_FILE_NAME",
    change: (folder) => writeText(folder, "bad\u0007.md", "Οδηγία\n"),
  },
  {
    id: "unknown_field",
    description: "a manifest member that the schema does not know is refused",
    target: "source",
    expect: "ERR_MANIFEST",
    change: (folder) =>
      editManifest(folder, (m) => {
        m.unexpected = true;
      }),
  },
  {
    id: "unknown_right",
    description: "a right that the permission list does not name is refused",
    target: "source",
    expect: "ERR_RIGHT_UNKNOWN",
    change: (folder) =>
      editManifest(folder, (m) => {
        m.permissions.push({ permission: "root_access", scopes: ["."] });
      }),
  },
  {
    id: "ring_not_allowed",
    description: "a ring that the kind is not delivered in is refused (a skill is not host code)",
    target: "source",
    expect: "ERR_RING_NOT_ALLOWED",
    change: (folder) =>
      editManifest(folder, (m) => {
        m.ring = "ring_1";
      }),
  },
  {
    id: "scope_unsupported",
    description: "a right with a scope the sandbox cannot give exactly is refused",
    target: "source",
    expect: "ERR_SCOPE_UNSUPPORTED",
    change: (folder) =>
      editManifest(folder, (m) => {
        m.permissions.push({ permission: "fs_write", scopes: ["notes/"] });
      }),
  },
  {
    id: "unlisted_text",
    description:
      "a text file with an ending that is not a data ending is Ring 2B, so a 2A organ is refused",
    target: "source",
    expect: "ERR_RING_TOO_LOW",
    change: (folder) => writeText(folder, "table.csv", "a,b\n1,2\n"),
  },
  {
    id: "not_text",
    description: "a file that is not UTF-8 text is refused, because nothing can read it",
    target: "source",
    expect: "ERR_ENCODING",
    change: (folder) =>
      writeFileSync(join(folder, "blob.dat"), Buffer.from([0xff, 0xfe, 0x00, 0x41])),
  },
  {
    id: "package_drift",
    description: "a file added to a package is refused",
    target: "package",
    expect: "ERR_PACKAGE_DRIFT",
    change: (folder) => writeText(folder, "extra.md", "Επιπλέον\n"),
  },
  {
    id: "package_changed_file",
    description: "a changed byte in a packaged file no longer matches the listing of organ.json",
    target: "package",
    expect: "ERR_PACKAGE_DRIFT",
    change: (folder, plugin) => {
      const first = plugin.files[0];
      if (first === undefined)
        throw new OrganError("ERR_EMPTY_FOLDER", "the plugin has no file to change");
      writeFileSync(join(folder, first.path), `${Buffer.from(first.bytes).toString("utf8")}\nx`);
    },
  },
  {
    id: "package_checksum",
    description: "a checksum file that names another version digest is refused",
    target: "package",
    expect: "ERR_DIGEST",
    change: (folder) => {
      const path = join(folder, "checksums.json");
      const sums = JSON.parse(readFileSync(path, "utf8")) as { version_sha256: string };
      sums.version_sha256 = "0".repeat(64);
      writeFileSync(path, `${JSON.stringify(sums, null, 2)}\n`);
    },
  },
];

/** Runs every case of the battery under `scratch` and returns what the SDK answered for each one. */
export function runBattery(plugin: Plugin, scratch: string): Battery {
  const results = CASES.map((item): BatteryResult => {
    const folder = join(scratch, item.id);
    let got: OrganErrorCode | null = null;
    try {
      if (item.target === "source") {
        cpSync(plugin.folder, folder, { recursive: true });
        item.change(folder, plugin);
        loadSource(folder);
      } else {
        packFolder(plugin.folder, folder);
        item.change(folder, plugin);
        loadPackage(folder);
      }
    } catch (error) {
      if (!(error instanceof OrganError)) throw error;
      got = error.code;
    }
    return { id: item.id, expect: item.expect, got, ok: got === item.expect };
  });
  return { results, total: results.length, refused: results.filter((r) => r.ok).length };
}

/** The ids of the cases, in order. The guide and the tests name them. */
export const BATTERY_IDS: readonly string[] = CASES.map((item) => item.id);
