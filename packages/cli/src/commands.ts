/** All commands. One that does not work yet is not here. */
import type { Command } from "./command.ts";
import { benchHardware } from "./commands/bench.ts";
import { cancel } from "./commands/cancel.ts";
import { approve, deny } from "./commands/decide.ts";
import { doctor } from "./commands/doctor.ts";
import { history, sessions } from "./commands/history.ts";
import { importHome, importProject } from "./commands/import.ts";
import { keyDelete, keySet, keyStatus } from "./commands/key.ts";
import { models, modelsFind, modelsUse } from "./commands/models.ts";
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
  models,
  modelsFind,
  modelsUse,
  keySet,
  keyStatus,
  keyDelete,
  benchHardware,
  doctor,
];
