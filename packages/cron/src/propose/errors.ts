import { CronError } from "../errors.ts";

/** Why a schedule in words was not taken. Each has its own sentence in `explain.ts`. */
export type PhraseReason =
  | "no_time"
  | "too_long"
  | "uneven"
  | "every_other"
  | "nth_weekday"
  | "last_day"
  | "exception"
  | "until"
  | "week_day"
  | "month_day"
  | "which_day"
  | "two_times"
  | "two_schedules"
  | "time"
  | "date"
  | "date_order"
  | "past"
  | "window"
  | "either"
  | "negated"
  | "zone"
  | "event_name"
  | "unread";

export class PhraseError extends CronError {
  readonly reason: PhraseReason;

  constructor(reason: PhraseReason, message: string) {
    super("ERR_CRON_PHRASE", message, "/text");
    this.name = "PhraseError";
    this.reason = reason;
  }
}
