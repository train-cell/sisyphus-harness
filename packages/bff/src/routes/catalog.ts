/**
 * The routes of the plan that this build does not have (plan Appendix C: "Expose only available capabilities and mark the rest
 * unavailable"). Each of them says so, and never makes an answer up. Whoever builds one takes its line away.
 */
export type Method = "GET" | "POST" | "PUT" | "DELETE";

const LATER = `
GET /doctor
GET /devices
POST /devices/pair
DELETE /devices/:id
GET,POST /away
GET,PUT /killswitch
POST /runs/:id/resume
POST /runs/:id/reconcile
GET,POST /sessions
GET /sessions/search
GET /sessions/:id
POST /sessions/:id/messages
POST /sessions/:id/compact
POST /sessions/:id/cancel
GET /sessions/:id/events
GET /sessions/:id/snapshots
GET /sessions/:id/snapshots/:turn
POST /sessions/:id/fork
POST /sessions/:id/steer
GET /evolve/queue
GET /evolve/candidates/:id
POST /evolve/candidates/:id/approve
POST /evolve/candidates/:id/reject
POST /evolve/rollback/:artifactId
POST /evolve/grow
GET /evolve/gaps
GET /evolve/economics
GET /organs
POST /organs/:id/enable
POST /organs/:id/disable
POST /organs/:id/archive
POST /organs/:id/restore
GET /skills
POST /skills/:id/pin
POST /skills/:id/unpin
POST /skills/:id/archive
POST /skills/:id/restore
GET /hooks
GET /context-policies
GET,PUT /soul
GET /tokenizer/status
POST /tokenizer/calibrate
GET,PUT /providers
GET /providers/models
POST /secrets
DELETE /secrets/:name
GET,POST,DELETE /mcp
GET,POST,DELETE /webhooks
GET /memory/search
GET /memory/galaxy
GET /memory/note
GET /memory/probation
POST /memory/probation/:id/approve
POST /memory/probation/:id/reject
GET,POST /cron
POST /cron/:id/trigger
POST /cron/:id/pause
POST /cron/:id/resume
GET /gateways/whatsapp/status
POST /gateways/whatsapp/pair
POST /voice/transcribe
POST /voice/speak
GET /traces
GET /traces/:traceId
GET /hardware/status
GET /arena/runs
GET /arena/runs/:id
GET,PUT /flags
GET /profiles
GET /ideas
GET /jobs
GET,PUT /autopromote
GET /files/tree
GET /files/content
`;

export interface Missing {
  readonly method: Method;
  /** Below `/api/v1`. */
  readonly path: string;
}

export const MISSING: readonly Missing[] = LATER.trim()
  .split("\n")
  .flatMap((line) => {
    const [methods = "", path = ""] = line.split(" ");
    return methods.split(",").map((method) => ({ method: method as Method, path }));
  });
