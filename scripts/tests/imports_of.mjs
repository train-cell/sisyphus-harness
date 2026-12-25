// Which files does a program load? It reads the imports of each file as Node does, without its types, and follows them to the real
// file. Beside the files it names every place that decides which file that is: the `package.json` files, and the folders `node_modules`
// where Node looks first. What it cannot follow it says, so that nothing is left out in silence: a name that is made at run time, a
// module of Node that can load or start something, and any other use of `import.meta`.
//   node imports_of.mjs <file>...   prints {"files": {"<path>": "<who needs it>"}, "open": ["<path>: <text>"]}
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { findPackageJSON, isBuiltin, stripTypeScriptTypes } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseSync } from "vite";

const CODE = new Set([".js", ".mjs", ".cjs", ".ts", ".mts", ".cts"]);
/** Files that are loaded and hold no code. Everything else that an import brings, such as a `.node` file, is told as open. */
const DATA = new Set([".json"]);
/** Parts of Node that load a file, run a text as a program or start another program. */
const DOORS =
  /^(?:node:)?(?:child_process|cluster|ffi|inspector|module|repl|sea|sqlite|test|vm|wasi|worker_threads)(?:\/|$)/;
/** Names that do the same without an import. Whoever only speaks of one is told too: this list is for a person to read. */
const WORDS = new Set([
  "SharedWorker",
  "WebAssembly",
  "Worker",
  "Function",
  "_linkedBinding",
  "createRequire",
  "dlopen",
  "eval",
  "getBuiltinModule",
  "importScripts",
  "mainModule",
  "registerHooks",
  "require",
]);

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
  if (isBuiltin(name)) {
    if (DOORS.test(name)) open.push(`${from}: ${name}`);
    return;
  }
  const base = pathToFileURL(from).href;
  // A name with `#` stands in the package.json of the file that says it, and that one is added with the file.
  const isPlace = /^(?:\.{0,2}\/|file:|#)/.test(name);
  for (let folder = dirname(from); !isPlace; folder = dirname(folder)) {
    const place = join(folder, "node_modules", packageOf(name));
    add(place, from);
    if (existsSync(place) || folder === dirname(folder)) break;
  }
  const real = realpathSync(fileURLToPath(import.meta.resolve(name, base)));
  const about = findPackageJSON(pathToFileURL(real));
  if (about !== undefined) add(realpathSync(about), real);
  add(real, from);
  const kind = extname(real);
  if (!CODE.has(kind) && !DATA.has(kind)) open.push(`${from}: ${name}`);
}

/** Every part of the program, with the part that holds it. */
function* partsOf(part, above) {
  if (Array.isArray(part)) {
    for (const one of part) yield* partsOf(one, above);
  } else if (part !== null && typeof part === "object") {
    if (typeof part.type === "string") yield [part, above];
    for (const one of Object.values(part)) yield* partsOf(one, part);
  }
}

/** The name in `new URL("<name>", import.meta.url)`: a file beside this one, which is read and not imported. */
function ownFile({ type, callee, arguments: given }) {
  if (type !== "NewExpression" || callee.name !== "URL" || given.length !== 2) return undefined;
  const [name, base] = given;
  const isHere = base.object?.type === "MetaProperty" && base.property.name === "url";
  return isHere && typeof name.value === "string" ? name.value : undefined;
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
  const { module, program, errors } = parseSync("file.mjs", text);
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
  const known = new Set();
  for (const [part, above] of partsOf(program, null)) {
    const own = ownFile(part);
    if (own !== undefined) {
      known.add(part.arguments[1].object);
      const place = resolve(dirname(path), own);
      add(existsSync(place) ? realpathSync(place) : place, path);
    }
    // `process["dlopen"]` says the same as `process.dlopen`. Any other text that holds such a word is only a text.
    const isSaid = part.type === "Identifier" || (above?.computed && above.property === part);
    const word = part.name ?? part.value;
    if (isSaid && WORDS.has(word)) open.push(`${path}: ${word}`);
    if (part.type === "MetaProperty" && part.meta.name === "import" && !known.has(part))
      open.push(`${path}: ${text.slice(above.start, above.end)}`);
  }
}
process.stdout.write(`${JSON.stringify({ files, open: [...new Set(open)] })}\n`);
