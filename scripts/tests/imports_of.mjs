// Which files does a program load? It reads the imports of each file as Node does, without its types, and follows them to the real
// file. Beside the files it names every place that decides which file that is: the `package.json` files, and the folders `node_modules`
// where Node looks first. What it cannot follow it says, so that nothing is left out in silence.
//   node imports_of.mjs <file>...   prints {"files": {"<path>": "<who needs it>"}, "open": ["<path>: <text>"]}
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { findPackageJSON, isBuiltin, stripTypeScriptTypes } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseSync } from "vite";

const CODE = new Set([".js", ".mjs", ".ts", ".mts"]);
/** Other ways to load a file, or to start one. No file of a program that is walked here may use them. */
const OTHER_WAYS =
  /\b(?:require|createRequire|registerHooks|Worker|fork|importScripts)\s*\(|import\.meta\.(?:resolve|glob)\b/g;
const OWN_FILE = /new URL\(\s*("[^"]+"|'[^']+')\s*,\s*import\.meta\.url\s*,?\s*\)/g;

const files = {};
const open = [];
const waiting = [];

function add(path, by) {
  if (path in files) return;
  files[path] = by;
  if (CODE.has(extname(path)) && existsSync(path)) waiting.push(path);
}

/** `name` of `name/part`, and `@scope/name` of `@scope/name/part`. */
const packageOf = (name) => name.split("/", name.startsWith("@") ? 2 : 1).join("/");

function follow(name, from) {
  if (isBuiltin(name)) return;
  const base = pathToFileURL(from).href;
  const isPath = /^(?:\.{0,2}\/|file:)/.test(name);
  for (let folder = dirname(from); !isPath; folder = dirname(folder)) {
    const place = join(folder, "node_modules", packageOf(name));
    add(place, from);
    if (existsSync(place) || folder === dirname(folder)) break;
  }
  const real = realpathSync(fileURLToPath(import.meta.resolve(name, base)));
  const about = findPackageJSON(pathToFileURL(real));
  if (about !== undefined) add(realpathSync(about), real);
  add(real, from);
}

for (const entry of process.argv.slice(2)) {
  const real = realpathSync(resolve(entry));
  const about = findPackageJSON(pathToFileURL(real));
  if (about !== undefined) add(realpathSync(about), real);
  add(real, "it is where the walk begins");
}
for (let path = waiting.pop(); path !== undefined; path = waiting.pop()) {
  const written = readFileSync(path, "utf8");
  const text = extname(path).endsWith("ts") ? stripTypeScriptTypes(written) : written;
  const { module, comments, errors } = parseSync("file.mjs", text);
  if (errors.length > 0) open.push(`${path}: it cannot be read`);
  for (const { moduleRequest } of module.staticImports) follow(moduleRequest.value, path);
  for (const { entries } of module.staticExports) {
    for (const { moduleRequest } of entries) if (moduleRequest) follow(moduleRequest.value, path);
  }
  for (const { moduleRequest } of module.dynamicImports) {
    const said = text.slice(moduleRequest.start, moduleRequest.end);
    const name = /^(["'])([^"'\\]+)\1$/.exec(said)?.[2];
    if (name === undefined) open.push(`${path}: import(${said})`);
    else follow(name, path);
  }
  const isSaid = (at) => comments.some(({ start, end }) => start <= at && at < end);
  for (const { 1: name, index } of text.matchAll(OWN_FILE)) {
    if (isSaid(index)) continue;
    const place = resolve(dirname(path), name.slice(1, -1));
    add(existsSync(place) ? realpathSync(place) : place, path);
  }
  for (const { 0: said, index } of text.matchAll(OTHER_WAYS)) {
    if (!isSaid(index)) open.push(`${path}: ${said}`);
  }
}
process.stdout.write(`${JSON.stringify({ files, open })}\n`);
