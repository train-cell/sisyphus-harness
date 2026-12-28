/**
 * The built page. Its files are read once when the server starts, and only they are served, by their exact names. No part of an address
 * ever becomes a path on the disk.
 */
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { extname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { ApiError } from "./errors.ts";

const TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json",
};

/** Where the build puts the page, in a checkout and in an installation. */
export const PAGE_FOLDER = fileURLToPath(new URL("../../../apps/web/dist", import.meta.url));

export interface PageFile {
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
    // Built files with a hash in their name are kept for a year: the Studio's and the phone's alike.
    page.set(name, { bytes, type, etag, isFixed: /^\/(m\/)?assets\//.test(name) });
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
 * The addresses that the page itself has: the start, a run, the areas of the Studio and the interface plugins, with what stands below them, and
 * `/s/ID`, the link to a conversation. Of such a link the page says itself when it is damaged, so whatever stands in it gets the page.
 * All of them are the same file, and the page looks at the address. It says itself when it knows no page for one.
 */
const NAME = "[A-Za-z0-9][A-Za-z0-9._:-]{0,127}";
const VIEWS = new RegExp(
  `^/(?:runs/${NAME}|s(?:/.{0,500})?|(?:work|review|history|learn|settings|organs)(?:/${NAME}){0,3})?$`,
);

/** The phone's page is a bundle of its own, under `/m`, with its own start. Its files are served by their exact names, as the Studio's are. */
export const PHONE_START = "/m/index.html";
const PHONE_ROOT = /^\/m\/?$/;

/** Whether a path is the phone's address or a file below it. A path that only starts the same way is not. */
export const isPhonePath = (path: string): boolean =>
  PHONE_ROOT.test(path) || path.startsWith("/m/");

export function fileFor(page: Page, path: string): PageFile | null {
  if (PHONE_ROOT.test(path)) return page.get(PHONE_START) ?? null;
  if (path.startsWith("/m/")) return page.get(path) ?? null;
  return page.get(VIEWS.test(path) ? START : path) ?? null;
}

/** The programs that the build puts beside the page for the frame of a preview. */
export type FrameProgram = "frame" | "mermaid";

/** A program as a text that can stand in a document. It can do so only when nothing in it looks like the end or the begin of a script. */
export function programIn(page: Page, name: FrameProgram): string {
  const text = page.get(`/frame/${name}.js`)?.bytes.toString("utf8");
  if (text === undefined || /<\/?script/i.test(text))
    throw new ApiError(501, "ERR_UNAVAILABLE", "this build of the page has no previews");
  return text;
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
    // Only previews, and each of them says itself that it lives in a sandbox.
    "frame-src 'self'",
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

/** For the document of a preview. It brings its own policy, and only this page may put it into a frame. */
export const FRAME_HEADERS: Readonly<Record<string, string>> = {
  ...Object.fromEntries(
    Object.entries(HEADERS).filter(([name]) => name !== "Content-Security-Policy"),
  ),
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "SAMEORIGIN",
};

/**
 * For the phone's page: its own service worker and manifest, and the microphone for its own recorder. Nothing else differs from the
 * Studio's policy, and no other page may put the phone's page into a frame.
 */
export const PHONE_HEADERS: Readonly<Record<string, string>> = {
  ...HEADERS,
  "Content-Security-Policy": [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "connect-src 'self'",
    "img-src 'self'",
    "font-src 'self'",
    "manifest-src 'self'",
    "worker-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "require-trusted-types-for 'script'",
    // One policy of the phone may make the address of its worker; no other policy and no default policy may be made.
    "trusted-types phone-worker",
  ].join("; "),
  "Permissions-Policy": "camera=(), geolocation=(), microphone=(self), payment=(), usb=()",
};
