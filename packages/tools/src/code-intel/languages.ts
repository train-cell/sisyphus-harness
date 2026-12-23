/** Which language server knows a file, and what the protocol calls its language. */
import { extname } from "node:path";

export interface Language {
  /** As the owner names the server in `config/code.json`. */
  readonly server: string;
  /** As the protocol names the language of the text. */
  readonly id: string;
}

const typescript = (id: string): Language => ({ server: "typescript", id });
const KNOWN: { readonly [ending: string]: Language } = {
  ".ts": typescript("typescript"),
  ".mts": typescript("typescript"),
  ".cts": typescript("typescript"),
  ".tsx": typescript("typescriptreact"),
  ".js": typescript("javascript"),
  ".mjs": typescript("javascript"),
  ".cjs": typescript("javascript"),
  ".jsx": typescript("javascriptreact"),
  ".py": { server: "python", id: "python" },
  ".pyi": { server: "python", id: "python" },
  ".rs": { server: "rust", id: "rust" },
  ".c": { server: "cpp", id: "c" },
  ".h": { server: "cpp", id: "c" },
  ".cc": { server: "cpp", id: "cpp" },
  ".cpp": { server: "cpp", id: "cpp" },
  ".hpp": { server: "cpp", id: "cpp" },
  ".rb": { server: "ruby", id: "ruby" },
  ".kt": { server: "kotlin", id: "kotlin" },
  ".sh": { server: "shell", id: "shellscript" },
};

/** An ending that is not in the list names its server itself: `.go`, `.java`, `.swift`. Without an ending there is none. */
export function languageOf(path: string): Language | null {
  const ending = extname(path).toLowerCase();
  if (ending.length < 2) return null;
  const name = ending.slice(1);
  return KNOWN[ending] ?? { server: name, id: name };
}
