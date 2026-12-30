/** An experiment that cannot go on. The code is for a program, and the words are for a person. */
export type ExperimentCode =
  | "ERR_ARM_USAGE"
  | "ERR_ARM_NOT_READY"
  | "ERR_LIVE_MODEL"
  | "ERR_SETTINGS_INVALID"
  | "ERR_RECORDING_MISSING"
  | "ERR_RECORDING_INVALID"
  | "ERR_RECORDING_GAP"
  | "ERR_KERNEL_START"
  | "ERR_PRODUCT"
  | "ERR_MEMORY"
  | "ERR_INTERRUPTED";

export class ExperimentError extends Error {
  readonly code: ExperimentCode;
  constructor(code: ExperimentCode, message: string) {
    super(message);
    this.name = "ExperimentError";
    this.code = code;
  }
}
