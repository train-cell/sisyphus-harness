// Writes the method table as JSON: node packages/protocol/scripts/describe-methods.ts <file>
import { writeFileSync } from "node:fs";

import { describeTable } from "../src/client/describe.ts";

const target = process.argv[2];
if (target === undefined) throw new Error("name the file to write");
writeFileSync(target, `${JSON.stringify(describeTable(), null, 2)}\n`);
