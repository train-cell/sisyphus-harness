/** All commands. One that does not work yet is not here. */
import type { Command } from "./command.ts";
import { acp } from "./commands/acp.ts";
import { agents, agentsApprove, agentsWithdraw } from "./commands/agents.ts";
import { app } from "./commands/app.ts";
import { away, awayOff, awayOn, awayStatus } from "./commands/away.ts";
import { benchHardware } from "./commands/bench.ts";
import { benchLower } from "./commands/bench-lower.ts";
import { benchModel } from "./commands/bench-model.ts";
import { cancel } from "./commands/cancel.ts";
import { changelog } from "./commands/changelog.ts";
import { checkChanges } from "./commands/check-changes.ts";
import { ciFile } from "./commands/ci-file.ts";
import { commitWords } from "./commands/commit-words.ts";
import { evalCompare } from "./commands/compare.ts";
import { completion } from "./commands/completion.ts";
import { config, configSet } from "./commands/config.ts";
import { configExport, configImport } from "./commands/config-move.ts";
import { context } from "./commands/context.ts";
import { copies } from "./commands/copies.ts";
import { costs } from "./commands/costs.ts";
import { evolveCritic } from "./commands/critic.ts";
import { cron, cronAdd, cronHistory, cronPause, cronResume, cronRun } from "./commands/cron.ts";
import { cronCommand } from "./commands/cron-command.ts";
import { cronTask } from "./commands/cron-task.ts";
import { daemon, daemonServe, daemonStart, daemonStatus, daemonStop } from "./commands/daemon.ts";
import { daemonWorker } from "./commands/daemon-worker.ts";
import { approve, deny } from "./commands/decide.ts";
import { demo } from "./commands/demo.ts";
import { devices, devicesAllow, devicesDisallow, devicesRemove } from "./commands/devices.ts";
import { doctor } from "./commands/doctor.ts";
import { evalExperiment } from "./commands/experiment.ts";
import { external, externalOff, externalOn } from "./commands/external.ts";
import { flags, flagsSet } from "./commands/flags.ts";
import { folders, foldersAllow, foldersRefuse, foldersWithdraw } from "./commands/folders.ts";
import { fork } from "./commands/fork.ts";
import { gateway } from "./commands/gateway.ts";
import { gatewayHook, gatewayHooks, gatewayUnhook } from "./commands/gateway-hooks.ts";
import { gatewayAnswer, gatewayQuestions } from "./commands/gateway-questions.ts";
import { gatewayRevoke, gatewayToken, gatewayTokens } from "./commands/gateway-tokens.ts";
import { gatewayWhatsapp } from "./commands/gateway-whatsapp.ts";
import { goal } from "./commands/goal.ts";
import { history } from "./commands/history.ts";
import { hooks, hooksApprove, hooksWithdraw } from "./commands/hooks.ts";
import { importHome, importProject } from "./commands/import.ts";
import { init } from "./commands/init.ts";
import { explain, inspect } from "./commands/inspect.ts";
import { instructions } from "./commands/instructions.ts";
import { jobs, jobsRead, jobsStop } from "./commands/jobs.ts";
import { keyCommand, keyDelete, keySet, keyStatus } from "./commands/key.ts";
import { learn, learnOff, learnOn, learnYes } from "./commands/learn.ts";
import { learnShow } from "./commands/learn-show.ts";
import { mcpServe } from "./commands/mcp-serve.ts";
import { mcpSignIn, mcpSignOut } from "./commands/mcp-signin.ts";
import {
  memory,
  memoryConfirm,
  memoryFind,
  memoryForget,
  memoryRefuse,
  memoryShow,
} from "./commands/memory.ts";
import { models, modelsAlias, modelsFind, modelsTokens, modelsUse } from "./commands/models.ts";
import { modelsAdd } from "./commands/models-add.ts";
import { modelsCheck } from "./commands/models-check.ts";
import { modelsPrices } from "./commands/models-prices.ts";
import { modelsTrial } from "./commands/models-trial.ts";
import { evalPilot } from "./commands/pilot.ts";
import { placesAdd, placesList, placesRemove } from "./commands/places.ts";
import {
  pluginAdd,
  pluginBundle,
  pluginGet,
  pluginLook,
  pluginOff,
  pluginOn,
  pluginTry,
  pluginUpdate,
  pluginUpdates,
} from "./commands/plugin.ts";
import { report } from "./commands/report.ts";
import { resume } from "./commands/resume.ts";
import { review } from "./commands/review.ts";
import { rewind } from "./commands/rewind.ts";
import { rollback } from "./commands/rollback.ts";
import { rules, rulesAllow, rulesCheck, rulesWithdraw } from "./commands/rules.ts";
import { run, workOn } from "./commands/run.ts";
import { sandbox, sandboxClose, sandboxOpen } from "./commands/sandbox.ts";
import { serversAdd, serversRemove } from "./commands/servers.ts";
import { serversImport } from "./commands/servers-import.ts";
import { serversList } from "./commands/servers-list.ts";
import { sessions } from "./commands/sessions.ts";
import { sessionsArchive } from "./commands/sessions-archive.ts";
import { sessionsExport } from "./commands/sessions-export.ts";
import { sessionsFind } from "./commands/sessions-find.ts";
import { sessionsImport } from "./commands/sessions-import.ts";
import { sessionsName } from "./commands/sessions-name.ts";
import { sessionsStats } from "./commands/sessions-stats.ts";
import { sessionsTree } from "./commands/sessions-tree.ts";
import {
  skills,
  skillsArchive,
  skillsList,
  skillsLock,
  skillsRestore,
  skillsUnlock,
} from "./commands/skills.ts";
import { tell } from "./commands/tell.ts";
import { traceExport } from "./commands/trace.ts";
import { watch } from "./commands/watch.ts";
import { watchFiles } from "./commands/watch-files.ts";
import { web } from "./commands/web.ts";
import { evolveWriter } from "./commands/writer.ts";
import { grow } from "./grow/grow.ts";
import { EVOLVING } from "./history/commands.ts";
import { OVERLAY } from "./overlay/commands.ts";
import { PLUGINS } from "./plugins/commands.ts";
import { tui } from "./tui/command.ts";

export const COMMANDS: readonly Command[] = [
  run,
  tui,
  watch,
  watchFiles,
  web,
  app,
  devices,
  devicesAllow,
  devicesDisallow,
  devicesRemove,
  review,
  checkChanges,
  commitWords,
  ciFile,
  copies,
  approve,
  deny,
  cancel,
  changelog,
  completion,
  resume,
  explain,
  inspect,
  context,
  costs,
  traceExport,
  fork,
  history,
  sessions,
  sessionsExport,
  init,
  instructions,
  sessionsImport,
  sessionsName,
  sessionsArchive,
  sessionsFind,
  sessionsStats,
  sessionsTree,
  importProject,
  importHome,
  hooks,
  hooksApprove,
  hooksWithdraw,
  folders,
  foldersAllow,
  foldersRefuse,
  foldersWithdraw,
  agents,
  agentsApprove,
  agentsWithdraw,
  pluginLook,
  pluginGet,
  pluginUpdates,
  pluginUpdate,
  pluginTry,
  pluginAdd,
  pluginBundle,
  pluginOff,
  pluginOn,
  external,
  externalOn,
  externalOff,
  acp,
  mcpServe,
  mcpSignIn,
  mcpSignOut,
  gateway,
  gatewayToken,
  gatewayTokens,
  gatewayRevoke,
  gatewayWhatsapp,
  gatewayHook,
  gatewayHooks,
  gatewayUnhook,
  gatewayQuestions,
  gatewayAnswer,
  flags,
  flagsSet,
  serversList,
  grow,
  learn,
  learnShow,
  learnYes,
  learnOn,
  learnOff,
  goal,
  tell,
  memory,
  memoryShow,
  memoryFind,
  memoryConfirm,
  memoryRefuse,
  memoryForget,
  sandbox,
  sandboxOpen,
  sandboxClose,
  placesAdd,
  placesList,
  placesRemove,
  serversAdd,
  serversImport,
  serversRemove,
  models,
  modelsFind,
  modelsAdd,
  modelsPrices,
  modelsTrial,
  modelsCheck,
  modelsTokens,
  modelsUse,
  modelsAlias,
  keySet,
  keyCommand,
  keyStatus,
  jobs,
  jobsRead,
  jobsStop,
  cron,
  cronAdd,
  cronTask,
  cronCommand,
  cronRun,
  cronPause,
  cronResume,
  cronHistory,
  daemon,
  daemonStart,
  daemonStop,
  daemonStatus,
  daemonServe,
  daemonWorker,
  away,
  awayOn,
  awayOff,
  awayStatus,
  keyDelete,
  benchHardware,
  benchModel,
  benchLower,
  rewind,
  rollback,
  ...EVOLVING,
  ...PLUGINS,
  ...OVERLAY,
  evalCompare,
  evalExperiment,
  evalPilot,
  rules,
  rulesAllow,
  rulesCheck,
  rulesWithdraw,
  skills,
  skillsList,
  skillsLock,
  skillsUnlock,
  skillsArchive,
  skillsRestore,
  config,
  configSet,
  configExport,
  configImport,
  doctor,
  report,
  demo,
  workOn,
  evolveCritic,
  evolveWriter,
];
