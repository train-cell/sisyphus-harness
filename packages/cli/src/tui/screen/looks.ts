/** The colors of the interface in the words of pi-tui. */
import type { EditorTheme, MarkdownTheme } from "@earendil-works/pi-tui";
import type { Theme } from "../theme.ts";

const ESC = "\u001b";
const same = (text: string): string => text;

export function markdownLook(theme: Theme): MarkdownTheme {
  const { strong, quiet, amber, colors } = theme;
  const between = (on: string, off: string) =>
    colors === "none" ? same : (text: string) => `${ESC}[${on}m${text}${ESC}[${off}m`;
  return {
    heading: (text) => amber(strong(text)),
    link: between("4", "24"),
    linkUrl: quiet,
    code: amber,
    codeBlock: same,
    codeBlockBorder: quiet,
    quote: quiet,
    quoteBorder: quiet,
    hr: quiet,
    listBullet: amber,
    bold: strong,
    italic: between("3", "23"),
    strikethrough: between("9", "29"),
    underline: between("4", "24"),
    // The words of a link say what the model wants. Where it leads is written beside them.
    showLinkUrls: true,
    resolveLink: (href) => (/^https?:\/\//i.test(href) ? href : undefined),
  };
}

/** The line for words lives as long as the screen, and `/theme` can change the colors meanwhile. */
export function editorLook(now: () => Theme): EditorTheme {
  const quiet = (text: string) => now().quiet(text);
  return {
    borderColor: quiet,
    selectList: {
      selectedPrefix: (text) => now().amber(text),
      selectedText: (text) => now().strong(text),
      description: quiet,
      scrollInfo: quiet,
      noMatch: quiet,
    },
  };
}
