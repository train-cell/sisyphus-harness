import { inspect } from "node:util";
import { describe, expect, it } from "vitest";

import { KernelError, kernelErrorFor, NeedsReviewError } from "../../src/client/errors.ts";

describe("KernelError", () => {
  const error = new KernelError({
    code: "ERR_DEADLINE",
    message: "the answer did not come in time",
    outcome: "unknown_outcome",
    retry: "after_reconcile",
    details: { waited_ms: 200 },
    rpcCode: null,
  });

  it("carries the code, the retry class, the details and the outcome", () => {
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("KernelError");
    expect(error.code).toBe("ERR_DEADLINE");
    expect(error.retry).toBe("after_reconcile");
    expect(error.outcome).toBe("unknown_outcome");
    expect(error.details).toEqual({ waited_ms: 200 });
    expect(error.rpcCode).toBeNull();
  });

  it("names the code in its text, its inspect output and its JSON", () => {
    expect(String(error)).toContain("ERR_DEADLINE");
    expect(inspect(error)).toContain("ERR_DEADLINE");
    expect(JSON.parse(JSON.stringify(error))).toEqual({
      code: "ERR_DEADLINE",
      retry: "after_reconcile",
      outcome: "unknown_outcome",
      message: "the answer did not come in time",
      details: { waited_ms: 200 },
      rpc_code: null,
    });
  });

  it("keeps Greek text as written", () => {
    const greek = new KernelError({
      code: "ERR_NOT_FOUND",
      message: "δεν βρέθηκε",
      outcome: "answered",
    });
    expect(greek.message).toBe("δεν βρέθηκε");
    expect(greek.retry).toBe("never");
  });
});

describe("typed kernel errors", () => {
  it("maps ERR_NEEDS_REVIEW to NeedsReviewError, which is a KernelError and is never retried", () => {
    const error = kernelErrorFor({
      code: "ERR_NEEDS_REVIEW",
      message: "the command needs a review before it can be repeated",
      outcome: "answered",
      retry: "never",
      rpcCode: -32005,
    });
    expect(error).toBeInstanceOf(NeedsReviewError);
    expect(error).toBeInstanceOf(KernelError);
    expect(error.name).toBe("NeedsReviewError");
    expect(error.code).toBe("ERR_NEEDS_REVIEW");
    expect(error.retry).toBe("never");
  });
});
