/** Which files can be shown as more than text, by the end of their names. */
import type { PreviewKind } from "@harness/bff/wire";

const KINDS: Readonly<Record<string, PreviewKind>> = {
  html: "html",
  htm: "html",
  svg: "svg",
  md: "markdown",
  markdown: "markdown",
  mmd: "mermaid",
  mermaid: "mermaid",
};

const endOf = (path: string): string => /\.([a-z]+)$/i.exec(path)?.[1]?.toLowerCase() ?? "";

export const previewKindOf = (path: string): PreviewKind | null => KINDS[endOf(path)] ?? null;

/** Only the end of its name. What it really is, the server looks at. */
export const isPicture = (path: string): boolean =>
  ["png", "jpg", "jpeg", "gif", "webp"].includes(endOf(path));
