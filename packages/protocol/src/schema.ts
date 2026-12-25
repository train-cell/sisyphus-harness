/** The embedded schemas, read once. Every `$defs` entry of every file is one named node. */
import { SCHEMA_FILES } from "./contracts.generated.ts";
import { parseStrict } from "./reader.ts";

/** One schema node. Nodes are trusted data that the generator embedded. */
export type SchemaNode = Readonly<Record<string, unknown>>;

const MAX_SCHEMA_BYTES = 1 << 24;
let table: ReadonlyMap<string, SchemaNode> | undefined;

/** Every type name of every schema file, with its schema node. */
export function definitions(): ReadonlyMap<string, SchemaNode> {
  table ??= build();
  return table;
}

function build(): ReadonlyMap<string, SchemaNode> {
  const result = new Map<string, SchemaNode>();
  for (const text of Object.values(SCHEMA_FILES)) {
    const document = parseStrict(text, MAX_SCHEMA_BYTES);
    const defs =
      typeof document === "object" && document !== null && !Array.isArray(document)
        ? document.$defs
        : undefined;
    if (typeof defs !== "object" || defs === null || Array.isArray(defs)) {
      throw new Error("an embedded schema has no $defs");
    }
    for (const [name, node] of Object.entries(defs)) {
      if (typeof node !== "object" || node === null || Array.isArray(node)) {
        throw new Error(`${name} is not a schema object`);
      }
      result.set(name, node);
    }
  }
  return result;
}
