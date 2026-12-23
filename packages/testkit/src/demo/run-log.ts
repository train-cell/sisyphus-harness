/**
 * The event log of one demo run. Each event is checked against the protocol's RunEvent before it is
 * kept, and it is also appended to events.jsonl so that the scorer reads the same record (plan §11.3).
 */
import { appendFileSync } from "node:fs";
import { type ContractTypes, decode } from "@harness/protocol";
import type { Clock } from "./clock.ts";

export type RunEvent = ContractTypes["RunEvent"];
export type EventType = RunEvent["event_type"];

export interface RunLogOptions {
  runId: string;
  sessionId: string;
  clock: Clock;
  file: string;
}

export interface RunLog {
  readonly events: RunEvent[];
  emit(eventType: EventType, payload: Record<string, unknown>, handle?: string): RunEvent;
}

export function createRunLog(options: RunLogOptions): RunLog {
  const events: RunEvent[] = [];
  return {
    events,
    emit(eventType: EventType, payload: Record<string, unknown>, handle?: string): RunEvent {
      const raw: Record<string, unknown> = {
        schema_version: "1.0.0",
        run_id: options.runId,
        session_id: options.sessionId,
        run_seq: events.length + 1,
        ts_utc: options.clock.now(),
        event_type: eventType,
        payload,
      };
      if (handle !== undefined) raw.handle = handle;
      const event = decode("RunEvent", raw);
      events.push(event);
      appendFileSync(options.file, `${JSON.stringify(event)}\n`, "utf8");
      return event;
    },
  };
}
