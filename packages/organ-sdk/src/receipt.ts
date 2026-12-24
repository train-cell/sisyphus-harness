/**
 * The receipt of a conformance check. Its fields are the protocol's `ConformanceReceipt`, and the contract checks them. The counts of
 * the negative battery are not in that contract, so the report carries them beside the receipt.
 */
import { createHash } from "node:crypto";
import { type ContractTypes, decode } from "@harness/protocol";
import type { Conformance } from "./check.ts";

export type ConformanceReceipt = ContractTypes["ConformanceReceipt"];

/** The receipt of a conformance. A receipt the contract refuses is not made. */
export function receiptOf(conformance: Conformance): ConformanceReceipt {
  const receipt_id = `rcpt-${createHash("sha256")
    .update(
      `${conformance.manifest_sha256}|${conformance.checked_utc}|${conformance.checks_passed}`,
    )
    .digest("hex")
    .slice(0, 24)}`;
  return decode("ConformanceReceipt", {
    receipt_id,
    organ_id: conformance.organ_id,
    organ_kind: conformance.organ_kind,
    version: conformance.version,
    manifest_sha256: conformance.manifest_sha256,
    checks_total: conformance.checks_total,
    checks_passed: conformance.checks_passed,
    passed: conformance.passed,
    checked_utc: conformance.checked_utc,
  });
}
