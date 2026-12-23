/** All commands. One that does not work yet is not here. */
import type { Command } from "./command.ts";
import { cancel } from "./commands/cancel.ts";
import { approve, deny } from "./commands/decide.ts";
import { history, sessions } from "./commands/history.ts";
import { importHome, importProject } from "./commands/import.ts";
import { review } from "./commands/review.ts";
import { watch } from "./commands/watch.ts";

export const COMMANDS: readonly Command[] = [
  watch,
  review,
  approve,
  deny,
  cancel,
  history,
  sessions,
  importProject,
  importHome,
];
