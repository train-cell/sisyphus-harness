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

export const editorLook = ({ quiet, amber, strong }: Theme): EditorTheme => ({
  borderColor: quiet,
  selectList: {
    selectedPrefix: amber,
    selectedText: strong,
    description: quiet,
    scrollInfo: quiet,
    noMatch: quiet,
  },
});
