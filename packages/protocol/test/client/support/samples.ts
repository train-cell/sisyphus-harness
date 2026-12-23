/**
 * Sample values from a method's description, for the tests of the table. A sample is valid for the checker it was made
 * from; a contract type takes its sample from the schemas' good examples, and the primitive names from the schemas.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { Desc } from "../../../src/client/checks.ts";
import { contractsRoot, exampleFiles } from "../../support.ts";

const PRIMITIVES: Readonly<Record<string, unknown>> = { Id: "sample-id", Sha256: "0".repeat(64) };

const goodExamples = new Map<string, unknown>();
for (const file of exampleFiles()) {
  if (!file.includes("/good/")) continue;
  const doc: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (typeof doc === "object" && doc !== null && "type" in doc && "value" in doc) {
    const { type, value } = doc as { type: unknown; value: unknown };
    if (typeof type === "string" && !goodExamples.has(type)) goodExamples.set(type, value);
  }
}

/** The first value of an enumeration of the schemas, for a name that has no example. */
function enumSample(name: string): unknown {
  for (const file of readdirSync(contractsRoot()).filter((entry) => entry.endsWith(".json"))) {
    const doc = JSON.parse(readFileSync(join(contractsRoot(), file), "utf8")) as {
      $defs?: Record<string, { enum?: unknown[] }>;
    };
    const values = doc.$defs?.[name]?.enum;
    if (values !== undefined && values.length > 0) return values[0];
  }
  throw new Error(`no sample for the contract type ${name}`);
}

function contractSample(name: string): unknown {
  if (goodExamples.has(name)) return goodExamples.get(name);
  if (name in PRIMITIVES) return PRIMITIVES[name];
  return enumSample(name);
}

/** A value the checker of this description accepts. A `never` description has none. */
export function sample(desc: Desc): unknown {
  switch (desc.t) {
    case "str":
      return "x";
    case "int":
      return 1;
    case "num":
      return 1.5;
    case "bool":
      return true;
    case "lit":
      return desc.v;
    case "enum":
      return desc.v[0];
    case "json":
      return { note: "x" };
    case "list":
      return [sample(desc.of)];
    case "tuple":
      return desc.items.map((item) => sample(item));
    case "contract":
      return contractSample(desc.name);
    case "optional":
    case "nullable":
    case "command":
      return sample(desc.of);
    case "object":
      return Object.fromEntries(
        Object.entries(desc.fields).map(([key, field]) => [key, sample(field)]),
      );
    case "never":
      throw new Error("a never description has no sample");
  }
}

/** The same value with one key the description does not have, at the place the description checks as an object. */
export function withUnknownKey(desc: Desc, value: unknown): unknown {
  switch (desc.t) {
    case "object":
    case "contract":
      return { ...(value as Record<string, unknown>), unknown_field: 1 };
    case "list":
      return [withUnknownKey(desc.of, (value as unknown[])[0])];
    case "optional":
    case "nullable":
    case "command":
      return withUnknownKey(desc.of, value);
    default:
      throw new Error(`a ${desc.t} description has no key to add`);
  }
}

/** Whether the description has an object to which a key can be added (through a list, an optional or a nullable). */
export function hasKeys(desc: Desc): boolean {
  switch (desc.t) {
    case "object":
    case "contract":
      return true;
    case "list":
    case "optional":
    case "nullable":
    case "command":
      return hasKeys(desc.of);
    default:
      return false;
  }
}
