// Reads lines as the program reads them, and runs none. Used by docs/guides/check/doc_check/commands.py.
//   node command_lines.mjs FOLDER JSON
// FOLDER has the sources of the program, JSON is a list of lines without the name of the program, each a list of words.
// The answer is a list, too: the name of the command, or what the program says is wrong.
import { pathToFileURL } from "node:url";

const [folder, lines] = process.argv.slice(2);
const from = (name) => import(new URL(name, `${pathToFileURL(folder).href}/`).href);
const { find } = await from("find.ts");
const { readArguments } = await from("arguments.ts");
// The program answers these itself, before it looks for a command.
const EARLY = ["--help", "-h", "help", "--version", "-V"];

const answers = [];
for (const words of JSON.parse(lines)) {
  if (words.length === 0 || EARLY.includes(words[0])) {
    answers.push({ name: "" });
    continue;
  }
  const found = await find(words);
  if (found === null) {
    answers.push({ problem: `no such command: ${words[0]}` });
    continue;
  }
  try {
    readArguments(found.command, found.rest);
    answers.push({ name: found.command.name });
  } catch (error) {
    answers.push({ problem: error.message });
  }
}
process.stdout.write(JSON.stringify(answers));
