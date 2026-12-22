/** Typed decoding: the value is validated first, then the zod schema builds the typed value (ADR 0001). */
import { type ContractTypes, contractSchemas } from "./contracts.generated.ts";
import { ContractError } from "./errors.ts";
import { validate } from "./validate.ts";

export type ContractName = keyof ContractTypes;

/** Validates the value against the named type, then returns it typed. Throws ContractError when refused. */
export function decodeNamed<K extends ContractName>(name: K, value: unknown): ContractTypes[K] {
  validate(name, value);
  const parsed = contractSchemas[name].safeParse(value);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new ContractError(
      "ERR_SCHEMA_TYPE",
      "",
      first?.message ?? "the value does not match the type",
    );
  }
  return parsed.data;
}
