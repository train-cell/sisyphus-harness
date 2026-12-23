import { describe, expect, it } from "vitest";

import type { Check } from "../../src/client/checks.ts";
import { METHODS, type MethodName } from "../../src/client/methods.ts";
import { hasKeys, sample, withUnknownKey } from "./support/samples.ts";

/** The code of the error a check throws, or "accepted" when it returns. */
function outcome(check: () => unknown): string {
  try {
    check();
    return "accepted";
  } catch (error) {
    return (error as { code?: string }).code ?? String(error);
  }
}

describe("every method refuses an unknown key in its parameters and in its answer", () => {
  for (const name of Object.keys(METHODS) as MethodName[]) {
    it(name, () => {
      const spec = METHODS[name] as unknown as { params: Check<unknown>; result: Check<unknown> };
      const params = sample(spec.params.desc);
      expect(outcome(() => spec.params(params, ""))).toBe("accepted");
      expect(outcome(() => spec.params(withUnknownKey(spec.params.desc, params), ""))).toBe(
        "ERR_SCHEMA_UNKNOWN_FIELD",
      );
      if (spec.result.desc.t === "never") {
        expect(outcome(() => spec.result({}, ""))).toBe("ERR_SCHEMA_TYPE");
        return;
      }
      const answer = sample(spec.result.desc);
      expect(outcome(() => spec.result(answer, ""))).toBe("accepted");
      if (!hasKeys(spec.result.desc)) {
        // A scalar answer has no key to add: an object in its place is refused as the wrong type.
        expect(outcome(() => spec.result({ unknown_field: 1 }, ""))).toBe("ERR_SCHEMA_TYPE");
        return;
      }
      expect(outcome(() => spec.result(withUnknownKey(spec.result.desc, answer), ""))).toBe(
        "ERR_SCHEMA_UNKNOWN_FIELD",
      );
    });
  }
});
