/** The results of a measurement (plan Appendix J2). The kernel holds it, counts them and says what they allow. */
import type { ContractTypes } from "@harness/protocol";

export type AbilityFamily = ContractTypes["AbilityFamily"];
export type AbilityResult = ContractTypes["AbilityResult"];

/** 95 % of the possible results lie inside this many standard deviations. */
const Z = 1.96;

/** The lower end of the 95 % Wilson interval, as the kernel counts it. */
export function lowerBound(passed: number, attempts: number): number {
  if (attempts === 0) return 0;
  const share = passed / attempts;
  const square = (Z * Z) / attempts;
  const spread = Z * Math.sqrt((share * (1 - share) + square / 4) / attempts);
  return Math.max(0, (share + square / 2 - spread) / (1 + square));
}
