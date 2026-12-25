/** A short name for a few values together. They are written as JSON first, so that no two lists of values give the same text. */
import { createHash } from "node:crypto";

export const digestOf = (...values: readonly string[]): string =>
  createHash("sha256").update(JSON.stringify(values)).digest("hex").slice(0, 40);
