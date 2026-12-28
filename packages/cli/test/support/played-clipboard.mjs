// stands in: the program that reads the clipboard (osascript, wl-paste, xclip). It gives what the test names, so no test ever reads the clipboard of
// a person. Words: `raw FILE` (the bytes), `mac FILE` (as osascript writes them), `file FILE` (a file that was copied), `none`, `fail`.
import { readFileSync } from "node:fs";

const [kind, file = ""] = process.argv.slice(2);
if (kind === "raw") process.stdout.write(readFileSync(file));
if (kind === "mac")
  process.stdout.write(`«data PNGf${readFileSync(file).toString("hex").toUpperCase()}»\n`);
if (kind === "file") process.stdout.write(`file ${file}\n`);
if (kind === "none") process.stdout.write("none\n");
if (kind === "fail") {
  process.stderr.write("\u001b[31mexecution error: no user interaction allowed (-1713)\n");
  process.exit(1);
}
