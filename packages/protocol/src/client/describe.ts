/**
 * The method table as plain JSON: for each method its principals, write flag, repeat behaviour, its deadline when that is not
 * the default, the names of its
 * parameter and answer types, and the description of its parameters and answer. The Python client ships this description (python/harness_protocol/client/
 * methods.json), and a test keeps that file equal to the typed table, so the two languages check the same rules.
 */
import { METHODS, type MethodName } from "./methods.ts";

export function describeTable(): { methods: Record<string, unknown> } {
  const methods: Record<string, unknown> = {};
  for (const name of Object.keys(METHODS).sort()) {
    const spec = METHODS[name as MethodName];
    methods[name] = {
      principals: spec.principals,
      writes: spec.writes,
      repeat: spec.repeat,
      deadline_ms: spec.deadlineMs,
      types: spec.types,
      params: spec.params.desc,
      result: spec.result.desc,
    };
  }
  return { methods };
}
