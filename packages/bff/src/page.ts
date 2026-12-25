/**
 * The built page. Its files are read once when the server starts, and only they are served, by their exact names. No part of an address
 * ever becomes a path on the disk.
 */
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { extname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
};

/** Where the build puts the page, in a checkout and in an installation. */
export const PAGE_FOLDER = fileURLToPath(new URL("../../../apps/web/dist", import.meta.url));

interface PageFile {
  readonly bytes: Buffer;
  readonly type: string;
  readonly etag: string;
  /** The name has a digest of the content in it, so it never means another content. */
  readonly isFixed: boolean;
}
export type Page = ReadonlyMap<string, PageFile>;

export const START = "/index.html";

export class PageMissing extends Error {
  readonly code = "ERR_UNAVAILABLE";
}

export async function readPage(folder: string): Promise<Page> {
  const page = new Map<string, PageFile>();
  for (const path of await filesIn(folder)) {
    const type = TYPES[extname(path)];
    if (type === undefined) continue;
    const bytes = await readFile(path);
    const name = `/${relative(folder, path).split(sep).join("/")}`;
    const etag = `"${createHash("sha256").update(bytes).digest("hex").slice(0, 32)}"`;
    page.set(name, { bytes, type, etag, isFixed: name.startsWith("/assets/") });
  }
  if (!page.has(START))
    throw new PageMissing(
      "the page is not built yet. In a checkout build it with: pnpm --filter @harness/web build",
    );
  return page;
}

async function filesIn(folder: string): Promise<string[]> {
  try {
    const found = await readdir(folder, { recursive: true, withFileTypes: true });
    return found.filter((one) => one.isFile()).map((one) => join(one.parentPath, one.name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/**
 * The addresses that the page itself has: the start, a run, and the areas of the Studio with what stands below them. All of them are the
 * same file, and the page looks at the address. It says itself when it knows no page for one.
 */
const NAME = "[A-Za-z0-9][A-Za-z0-9._:-]{0,127}";
const VIEWS = new RegExp(
  `^/(?:runs/${NAME}|(?:work|review|history|learn|settings)(?:/${NAME}){0,3})?$`,
);

export function fileFor(page: Page, path: string): PageFile | null {
  return page.get(VIEWS.test(path) ? START : path) ?? null;
}

/**
 * Nothing runs that did not come from this server, no text can become a program, no other page can put this one into a frame, and the
 * page can talk to nobody but this server.
 */
export const HEADERS: Readonly<Record<string, string>> = {
  "Content-Security-Policy": [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "connect-src 'self'",
    "img-src 'self'",
    "font-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "require-trusted-types-for 'script'",
    "trusted-types 'none'",
  ].join("; "),
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Permissions-Policy": "camera=(), geolocation=(), microphone=(), payment=(), usb=()",
  "Referrer-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
};
