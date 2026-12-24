/**
 * The real recorder, for macOS. It is off until the owner turns `record.screen` on. The program that it starts shows a sign
 * for as long as it runs, ends with the Escape key, and does nothing before the owner has given it the permission of the
 * system. No test and no check starts it.
 */
import { fileURLToPath } from "node:url";
import type { ContractTypes } from "@harness/protocol";
import { RuntimeError } from "../errors.ts";
import { screenMayBeRecorded } from "./flags.ts";
import { ProgramRecorder, type Start, startProgram } from "./program-recorder.ts";
import type { Recorder } from "./recorder.ts";

export const SCREEN_PROGRAM = fileURLToPath(new URL("./mac/recorder.swift", import.meta.url));

export interface MacRecorderOptions {
  readonly start?: Start;
  readonly platform?: NodeJS.Platform;
}

/** `flags` are the rows of `flags.list` at this moment, so that a switch that was turned off counts at once. */
export function macRecorder(
  flags: readonly ContractTypes["FeatureFlag"][],
  { start = startProgram, platform = process.platform }: MacRecorderOptions = {},
): Recorder {
  return {
    async *record(order, signal) {
      if (!screenMayBeRecorded(flags)) {
        throw new RuntimeError("ERR_RECORD_OFF", "recording the screen is switched off");
      }
      if (platform !== "darwin") {
        throw new RuntimeError("ERR_RECORD_PLATFORM", "only macOS can be recorded");
      }
      const program = { command: "/usr/bin/swift", args: [SCREEN_PROGRAM] };
      yield* new ProgramRecorder(program, start).record(order, signal);
    },
  };
}
