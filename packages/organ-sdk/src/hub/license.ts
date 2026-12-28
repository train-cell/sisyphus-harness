/** The licence that a plugin brings along, known by its text. What the plugin or an index says about it is only a claim. */

/** `LICENSE`, `LICENCE.md`, `COPYING.txt` and so on, at the top of the plugin. */
const LICENSE_FILE = /^(?:licen[sc]e|copying|unlicense)(?:[.-][a-z0-9.-]{1,32})?$/iu;

/**
 * Words that only the text of this licence has, on a text in small letters with single spaces. The first one that fits counts. One letter of some
 * stands in brackets: `scripts/licenses.py` takes the words of a notice for a file that somebody else has written.
 */
const TEXTS: readonly (readonly [id: string, words: RegExp])[] = [
  ["AGPL-$", /gnu affero general publi[c] license,? version (\d(?:\.\d)?)/u],
  ["LGPL-$", /gnu lesser general publi[c] license,? version (\d(?:\.\d)?)/u],
  ["GPL-$", /gnu general publi[c] license,? version (\d(?:\.\d)?)/u],
  ["Apache-2.0", /apache license,? version 2\.0/u],
  ["MPL-2.0", /mozilla public license,? version 2\.0/u],
  ["CC0-1.0", /cc0 1\.0 universal/u],
  ["Unlicense", /this is free and unencumbered software released into the public domain/u],
  ["MIT", /permission is hereby granted, free of charge.*the above copyright notice and this/u],
  ["MIT-0", /permission is hereby granted, free of charge/u],
  ["ISC", /permission to use, copy, modify,? and(?:\/or)? distribute.*provided that/u],
  ["0BSD", /permission to use, copy, modify,? and(?:\/or)? distribute/u],
  ["BSD-3-Clause", /redistribution and use in source and binary forms.*neither the name/u],
  ["BSD-2-Clause", /redistribution and use in source and binary forms/u],
];
const SPDX = /spdx-license-identifie[r]: ([a-z0-9.+-]{1,64})/iu;
/** So much of a file is looked at: every licence says who it is at its beginning. */
const MOST_LETTERS = 20_000;

export const UNKNOWN = "unknown";

export const isLicenseFile = (path: string): boolean => LICENSE_FILE.test(path);

/** The SPDX name of the licence text among these files, `unknown` when nobody can say which one it is, or null when there is none. */
export function licenseOf(
  files: readonly { readonly path: string; readonly bytes: Uint8Array }[],
): string | null {
  const file = files.find(({ path }) => isLicenseFile(path));
  if (file === undefined) return null;
  const text = new TextDecoder().decode(file.bytes).slice(0, MOST_LETTERS);
  const said = SPDX.exec(text)?.[1];
  if (said !== undefined) return said;
  const plain = text.replace(/[\s#*>]+/gu, " ").toLowerCase();
  for (const [id, words] of TEXTS) {
    const match = words.exec(plain);
    if (match === null) continue;
    const version = match[1] ?? "";
    return id.replace("$", version.includes(".") ? version : `${version}.0`);
  }
  return UNKNOWN;
}

/** Whether a claim like `MIT OR Apache-2.0` names this licence. `GPL-3.0-only` and `GPL-3.0-or-later` have one text. */
export function fits(license: string, claim: string): boolean {
  const plain = (id: string) => id.toLowerCase().replace(/(?:-only|-or-later|\+)$/u, "");
  return claim
    .split(/[\s()]+/u)
    .map(plain)
    .includes(plain(license));
}
