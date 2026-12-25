/**
 * Public surface of @harness/testkit (plan §11, §13). Other packages import from here.
 * The model runtime is pi-ai; the test kit loads only the subpaths it needs at run time, so that the
 * root of pi-ai (88 exports, about 22 ms to load) is read for types only.
 */

export { runNodeTests } from "./demo/node-tests.ts";
export { expectedFiles } from "./demo/run-demo.ts";
export { type ExpectedFiles, REASONS, type Reason, type Score, scoreRun } from "./demo/score.ts";
export { isInside, sameTree, snapshotTree, type TreeEntry } from "./demo/snapshot.ts";
export { type PhaseResult, REQUESTS, runStory, type StoryResult } from "./demo/story.ts";
export {
  activeEgressGuard,
  type EgressAttempt,
  type EgressGuard,
  type EgressGuardOptions,
  type EgressKind,
  egressChildEnv,
  installEgressGuard,
  type LoopbackPorts,
} from "./egress/guard.ts";
export { TestkitError } from "./errors.ts";
export {
  defineFaultPoint,
  faultPoint,
  listFaultPoints,
  parseFaultSpec,
} from "./faults/fault-point.ts";
export {
  type FaultRunOptions,
  type FaultRunResult,
  type ProgramOptions,
  type ProgramRun,
  runProgram,
  runUntilFault,
} from "./faults/run.ts";
export {
  createMockGateway,
  type Delivery,
  type MockGateway,
  selectGateway,
} from "./gateway/mock-gateway.ts";
export {
  CASSETTE_VERSION,
  type Cassette,
  type Chunk,
  type Finish,
  loadCassette,
  parseCassette,
  readCassetteText,
  type Turn,
  USAGE_DIALECTS,
  type When,
} from "./replay/cassette.ts";
export { fits, ReplayPlayer } from "./replay/player.ts";
export { type ReplayServer, type ReplayServerOptions, startReplayServer } from "./replay/server.ts";
export {
  createReplayStream,
  type ReplayStreamFn,
  type ReplayStreamOptions,
} from "./replay/stream.ts";
export { type Counts, normalizeUsage, piUsage, wireUsage } from "./replay/usage.ts";
export { createSyntheticWorld, type SyntheticWorld, type WorldProject } from "./world/world.ts";
