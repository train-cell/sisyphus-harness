# The local API

This file is written from `packages/bff/src/table.ts` by `packages/bff/src/table-doc.ts`. Do not edit it by hand: a test fails when
it differs from the table. The routes live under `/api/v1` on `127.0.0.1:7420`, and every answer is one envelope: `{ v, ok: true,
data, revision }` or `{ v, ok: false, error: { code, message, retry } }`. `retry` is `never`, `safe` or `after_reconcile`.

A change names a `command_id` (8 to 64 letters, digits, `_` or `-`, see `packages/bff/src/body.ts`). The same ID with the same content gets the same answer; the same ID
with other content is refused. Where a change names an `expected_revision`, the kernel refuses one that is out of date.

`Who may call`: `a session started at this computer` is a sign-in from the terminal. A paired device never gets it. `Mobile` says
whether the home-network listener serves the route too. A route marked `unavailable` answers 501 `ERR_UNAVAILABLE` with the reason
in its message (`packages/bff/src/table.ts`), and it never answers with an empty success. `Query` names the words behind the question mark, each at most once: any
other one is refused, so a slip of the pen never changes an answer.

## System

| Route | Who may call | Mobile | Query | Body | Command ID | Revision | Answer | Kernel methods | Status |
|---|---|---|---|---|---|---|---|---|---|
| `GET /api/v1/health` | nobody (no session) | yes | none | none | no | no | Health | `kernel.ping` | built |
| `GET /api/v1/doctor` | a signed-in session | no | none | none | no | no | SiteDoctor: is_ready and the checks, as the doctor command prints them | `kernel.version` | built |
| `GET /api/v1/mobile/status` | a signed-in session | yes | none | none | no | no | PhoneStatus: a part that could not be read now is null | `kernel.away_mode_status`, `guards.killswitch_status`, `kernel.resource_status`, `cron.list`, `guards.lock_holder` | built |
| `POST /api/v1/mobile/away` | a signed-in session | yes | none | `command_id`, `enabled` | yes | no | PhoneAway: on for ten hours and for the scheduled jobs; a mode that is on already stays as it is | `kernel.away_mode_status`, `kernel.away_mode_set`, `kernel.resource_status` | built |
| `GET /api/v1/away` | a signed-in session | no | none | none | no | no | AwayMode | `kernel.away_mode_status` | built |
| `POST /api/v1/away` | a session started at this computer | no | none | `command_id`, `enabled`, `reason`, `until_utc`, `may_run`, `max_tokens`, `max_cost_usd` | yes | no | AwayMode | `kernel.away_mode_set` | built |
| `GET /api/v1/record-numbers` | a signed-in session | no | none | none | no | no | { recorded: RecordedNumbers \| null } | `run.list`, `run.get`, `kernel.resource_status`, `promotion.candidates` | built |
| `GET /api/v1/daemon` | a signed-in session | no | `language` | none | no | no | DaemonView | `guards.lock_holder`, `cron.list`, `cron.history`, `trust.approval_list`, `promotion.candidates` | built |
| `GET /api/v1/budget` | a signed-in session | no | none | none | no | no | BudgetView | `guards.owner_budget` | built |
| `GET /api/v1/killswitch` | a signed-in session | no | none | none | no | no | Switches | `guards.killswitch_status` | built |
| `PUT /api/v1/killswitch` | a session started at this computer | no | none | `command_id`, `evolution_enabled`, `growth_enabled` | yes | no | Switches | `guards.set_killswitch` | built |
| `GET /api/v1/first-guide` | a session started at this computer | no | none | none | no | no | SiteFirstGuide | none | built |
| `POST /api/v1/first-guide` | a session started at this computer | no | none | `command_id` | yes | no | SiteFirstGuide | none | built |
| `GET /api/v1/capabilities` | a signed-in session | no | none | none | no | no | Capabilities | none | built |

## Sign-in

| Route | Who may call | Mobile | Query | Body | Command ID | Revision | Answer | Kernel methods | Status |
|---|---|---|---|---|---|---|---|---|---|
| `POST /api/v1/auth/session` | nobody (no session) | no | none | `code` | no | no | NewSession | none | built |
| `POST /api/v1/auth/ws-ticket` | a signed-in session | yes | none | none | no | no | NewTicket | none | built |
| `GET /api/v1/auth/session` | a signed-in session | yes | none | none | no | no | SessionView | none | built |
| `DELETE /api/v1/auth/session` | a signed-in session | yes | none | none | no | no | null | none | built |

## Devices

| Route | Who may call | Mobile | Query | Body | Command ID | Revision | Answer | Kernel methods | Status |
|---|---|---|---|---|---|---|---|---|---|
| `GET /api/v1/devices` | a session started at this computer | no | none | none | no | no | PairedDevices | `trust.device_list` | built |
| `POST /api/v1/devices/pair` | a session started at this computer | no | none | `acts_for_owner` | no | no | PairingCode | `trust.device_pair` | built |
| `POST /api/v1/devices/pair/redeem` | nobody (no session), over the home network alone | yes | none | `words`, `name` | no | no | NewDeviceSession | `trust.device_pair`, `trust.device_revoke` | built |
| `DELETE /api/v1/devices/:id` | a session started at this computer | no | none | `command_id` | yes | no | DeviceDropped | `trust.device_revoke` | built |

## Runs

| Route | Who may call | Mobile | Query | Body | Command ID | Revision | Answer | Kernel methods | Status |
|---|---|---|---|---|---|---|---|---|---|
| `GET /api/v1/runs` | a signed-in session | yes | `project_id`, `session_id`, `origin_id`, `open`, `outcome`, `branch`, `since`, `until`, `cursor`, `limit` | none | no | no | RunList with the names of the projects: the newest first; is_account marks an account of the harness, in which no program ever works; open=true leaves out what has ended, outcome is one way of ending, branch the git branch of the session, since and until a UTC time; has_more says that there are others, and next_cursor is the place to go on from (with project_id, or for a person who sees every project) | `run.list`, `ledger.session_get` | built |
| `POST /api/v1/runs` | a signed-in session | no | none | `command_id`, `goal`, `mode`, `local_only`, `pictures` | yes | no | Begun | `run.submit` | built |
| `GET /api/v1/runs/:id` | a signed-in session | yes | none | none | no | no | RunView. A phone gets PhoneRunView: where the run stands and what proves it, and no folder, command or cost | `run.review`, `ledger.session_get` | built |
| `GET /api/v1/runs/:id/events` | a signed-in session | yes | none | none | no | no | stream of RunEvent. A phone gets of each event only the parts that its page shows | `run.events` | built |
| `GET /api/v1/runs/:id/receipt` | a signed-in session | no | none | none | no | no | ResultReceipt | `run.receipt` | built |
| `POST /api/v1/runs/:id/cancel` | a signed-in session | no | none | `command_id`, `expected_revision`, `reason` | yes | yes | Run | `run.cancel` | built |
| `POST /api/v1/runs/:id/resume` | a signed-in session | no | none | `command_id`, `expected_revision` | yes | yes | Resumed | `run.resume` | built |
| `POST /api/v1/runs/:id/reconcile` | a signed-in session | no | none | `command_id`, `expected_revision`, `effect_id` | yes | yes | EffectRecord | `run.reconcile` | built |
| `GET /api/v1/runs/:id/costs` | a signed-in session | no | none | none | no | no | RunCosts: what the requests of the run and of every run below it were for (work, planning, retries, checks, learning), what a server read again from its cache, the time to the first word, and the routing decisions. What nobody measured is null | `run.get`, `run.list`, `run.events`, `ledger.query_trace`, `route.list` | built |
| `GET /api/v1/runs/:id/agents` | a signed-in session | no | none | none | no | no | RunAgents: who works for the run (its helpers, whoever does a part of it or judges it, and theirs), the oldest first: what each was asked, how it stands, what it has cost so far, and the newest events of one that works, without the words of its model | `run.get`, `run.list`, `run.events` | built |
| `GET /api/v1/costs` | a signed-in session | no | none | none | no | no | SiteCosts: the costs of this month for each kind of task, as the terminal's `costs` counts them; a cost that nobody measured is unknown, never 0. Read only | `route.list`, `run.get`, `guards.owner_budget` | built |
| `GET /api/v1/runs/:id/unread` | a signed-in session | no | none | none | no | no | { items: UnreadWords[], redacted }: what a person said to this run and it had ended before it read it. `redacted`: a stored secret is hidden in it | `run.get`, `ledger.outbox_pending` | built |
| `POST /api/v1/runs/:id/unread/forget` | a signed-in session | no | none | `command_id`, `message_id` | yes | no | { forgotten: boolean }: false when the words are not in the line any more | `run.get`, `ledger.outbox_ack` | built |

## Sessions and approvals

| Route | Who may call | Mobile | Query | Body | Command ID | Revision | Answer | Kernel methods | Status |
|---|---|---|---|---|---|---|---|---|---|
| `GET /api/v1/sessions` | a signed-in session | yes | `project_id`, `limit` | none | no | no | SessionList: the last changed first; has_more says that there are others. What `sessions archive` has taken out of the lists is not in it. A phone gets PhoneSessions: no folder and no model | `ledger.session_list` | built |
| `POST /api/v1/sessions` | a signed-in session | no | none | `command_id`, `project_id`, `mode`, `model_profile`, `worktree` | yes | no | Session | `ledger.session_create` | built |
| `GET /api/v1/sessions/:id` | a signed-in session | no | none | none | no | no | Session with its name | `ledger.session_get` | built |
| `PUT /api/v1/sessions/:id/name` | a signed-in session | no | none | `command_id`, `name` | no | no | the name as it is kept, or null when it is taken away | none | built |
| `POST /api/v1/sessions/:id/messages` | a signed-in session | yes | none | `command_id`, `text`, `mode`, `pictures` | yes | no | Begun; the run starts through the port that the command gives. ERR_RUN_OPEN while a run of the conversation has not ended: it is told by `steer` | `ledger.session_get` | built |
| `POST /api/v1/sessions/:id/compact` | a signed-in session | no | none | `command_id` | yes | no | { run_id }: the run that works now, or null. It is done before the next request to the model: of this run, or of the next one when this one asks no more | `ledger.session_get`, `run.list`, `ledger.outbox_enqueue` | built |
| `POST /api/v1/sessions/:id/cancel` | a signed-in session | no | none | `command_id`, `expected_revision`, `reason` | yes | yes | Run | `ledger.session_get`, `run.list`, `run.cancel` | built |
| `GET /api/v1/sessions/:id/events` | a signed-in session | no | none | none | no | no | stream of RunEvent | `ledger.session_get`, `run.list`, `run.events` | built |
| `POST /api/v1/pictures` | a signed-in session | yes | none | `command_id`, `picture`, `session_id` | yes | no | GivenPicture: the ID by which a message names it, and its size as it was made anew; `picture` is a PNG or JPEG of at most 8 MiB in base64. `session_id` names the conversation, whose own model counts. ERR_PICTURE_UNSEEN when the model gets no pictures | none | built |
| `GET /api/v1/sessions/search` | a signed-in session | no | `q`, `project_id`, `session_id`, `branch`, `outcome`, `since`, `until`, `limit`, `cursor` | none | no | no | Page of EntryHit | `ledger.session_search` | built |
| `POST /api/v1/sessions/:id/steer` | a signed-in session | yes | none | `command_id`, `text`, `pictures` | yes | no | { run_id }: the words wait for this run, which reads them after its current call. A run that ends before that leaves them unread | `ledger.session_get`, `run.list`, `ledger.outbox_enqueue` | built |
| `GET /api/v1/jobs` | a signed-in session | no | `session`, `limit` | none | no | no | { jobs: JobView[] }: the commands that run in the background, the newest first, with their session, their state, how they ended and how much they have printed | `jobs.list` | built |

## Approvals

| Route | Who may call | Mobile | Query | Body | Command ID | Revision | Answer | Kernel methods | Status |
|---|---|---|---|---|---|---|---|---|---|
| `GET /api/v1/approvals` | a signed-in session | yes | none | none | no | no | OpenApprovals | `trust.approval_list` | built |
| `GET /api/v1/approvals/:id/change` | a signed-in session | yes | none | none | no | no | ChangeCard: without lines it says why, and the yes is said at the computer | `trust.approval_list` | built |
| `GET /api/v1/approvals/:id/files` | a signed-in session | yes | none | none | no | no | FilesCard: a phone that does not get every line cannot say yes | `trust.approval_list`, `store.get_blob` | built |
| `GET /api/v1/approvals/:id/always` | a session started at this computer | no | none | none | no | no | AlwaysRule: the rule that it would be, judged by the kernel. Nothing is written | `trust.approval_list` | built |
| `POST /api/v1/approvals/:id/always` | a session started at this computer | no | none | `command_id`, `expected_revision`, `payload_sha256`, `rule_sha256` | yes | yes | Decided. The rule counts from here on, and the question has its yes | `trust.approval_list`, `trust.approval_resolve` | built |
| `POST /api/v1/approvals/:id/approve` | a signed-in session | yes | none | `command_id`, `expected_revision`, `payload_sha256`, `short_code` | yes | yes | Decided | `trust.approval_list`, `trust.approval_resolve` | built |
| `POST /api/v1/approvals/:id/deny` | a signed-in session | yes | none | `command_id`, `expected_revision`, `payload_sha256` | yes | yes | Decided | `trust.approval_list`, `trust.approval_resolve` | built |

## Time travel and blobs

| Route | Who may call | Mobile | Query | Body | Command ID | Revision | Answer | Kernel methods | Status |
|---|---|---|---|---|---|---|---|---|---|
| `GET /api/v1/sessions/:id/snapshots` | a signed-in session | no | `limit`, `cursor` | none | no | no | Page of TurnSummary | `ledger.session_turns` | built |
| `GET /api/v1/sessions/:id/snapshots/:turn` | a signed-in session | no | none | none | no | no | TurnSnapshot | `ledger.get_turn_snapshots` | built |
| `GET /api/v1/sessions/:id/fork` | a signed-in session | no | `turn` | none | no | no | Look: what a fork from that turn lacks, as codes with their values, once with the words only and once with the files in a copy, and what the record has of the turn (commit, changed files, model, tools, versions of the parts) | `ledger.session_get`, `ledger.get_turn_snapshots`, `run.events` | built |
| `POST /api/v1/sessions/:id/fork` | a signed-in session | no | none | `command_id`, `turn`, `files` | yes | no | Session with what it lacks (Way). With files: true it is ForkedFiles, and the files of the turn stand in a copy of the project | `ledger.fork_session` | built |
| `GET /api/v1/blobs/:sha256` | a signed-in session | no | `run`, `offset` | none | no | no | BlobPart | `store.get_blob` | built |

## Evolution and growth

| Route | Who may call | Mobile | Query | Body | Command ID | Revision | Answer | Kernel methods | Status |
|---|---|---|---|---|---|---|---|---|---|
| `GET /api/v1/evolve/queue` | a signed-in session | no | `artifact_id`, `cluster_id`, `status`, `limit`, `cursor` | none | no | no | ChangeQueue; status=awaiting_approval is everything that waits for the person: the changes that the gate has accepted, and the corrections that the person has taught, whose own status is staged or evaluating. That list has no cursor; has_more says that there are others | `promotion.candidates`, `store.check_drift` | built |
| `GET /api/v1/evolve/candidates/:id` | a signed-in session | no | none | none | no | no | CandidateView: { candidate_id, decision: GateDecision \| null, story: RolloutStory, standing }. The decision is null until the gate has said something, and the story is there for a lesson and for a change that is not judged yet; standing is where the change stands for the person (standingOf) | `promotion.decision`, `promotion.rollout` | built |
| `POST /api/v1/evolve/candidates/:id/approve` | a session started at this computer | no | none | `command_id`, `candidate_sha256` | yes | no | RolloutStory; a correction that the person has taught is in use at once | `promotion.candidates`, `promotion.approve`, `store.approve_and_promote` | built |
| `POST /api/v1/evolve/candidates/:id/reject` | a session started at this computer | no | none | `command_id`, `reason` | yes | no | EndedCandidate | `promotion.reject` | built |
| `POST /api/v1/evolve/rollback/:artifactId` | a session started at this computer | no | none | `command_id`, `reason`, `candidate_id`, `candidate_sha256`, `with_later`, `later`, `force_overwrite_drift`, `edited_sha256` | yes | no | RolloutStory and drift_copy. candidate_id names the change, else it is the promoted one of the part. later is the list of later changes that the person has seen: one more is refused with 409 ERR_LATER_CHANGES. A file that a person has edited stays (409), until force_overwrite_drift and edited_sha256 let exactly that edit go | `promotion.candidates`, `promotion.rollout`, `store.check_drift`, `promotion.roll_back` | built |
| `GET /api/v1/evolve/edits/:artifactId` | a signed-in session | no | none | none | no | no | SitePartEdits: whether a person has edited the files of the part that is in use, the digest of the files as they lie there now, and the lines of the edit | `store.check_drift`, `store.get_manifest` | built |
| `POST /api/v1/evolve/grow` | a session started at this computer | no | none | `command_id`, `capability`, `language`, `is_new`, `stop` | yes | no | { growing: Growing \| null }: the tool whose making has begun, or the one that is under way already; its steps and its end stand in `GET /evolve/gaps`. An empty `capability` looks for a tool that was missing again and again. With `stop` the work ends. What is made waits for its trial and for a yes | `ability.level`, `promotion.propose`, `promotion.check_part` | built |
| `GET /api/v1/evolve/gaps` | a signed-in session | no | `since` | none | no | no | { items: GapCount[], growing: Growing \| null }: the tool that is being made for this page, or the last one | `ledger.query_gaps` | built |
| `GET /api/v1/evolve/economics` | a signed-in session | no | `limit` | none | no | no | EvolutionAccounts | `promotion.accounts` | built |
| `POST /api/v1/evolve/go-on` | a session started at this computer | no | none | `command_id`, `began_at` | yes | no | The kernel's answer to promotion.go_on: { ended }, the pause that this has ended. The body names the pause that the page has shown by the moment it began (null when the kernel cannot read it); when that one is over or another one has begun, 409 ERR_STALE_BASE and nothing changes | `promotion.accounts`, `promotion.go_on` | built |
| `GET /api/v1/ability` | a signed-in session | no | `provider_id`, `model_id`, `version`, `quantization` | none | no | no | AbilityView: { hardware: HardwareAnswer, model: ModelLevel \| null }. The model is answered when the page names it with provider_id, model_id and version together; a model whose level was never measured is level 0, not an error | `ability.hardware`, `ability.level` | built |
| `GET /api/v1/ability/levels` | a signed-in session | no | none | none | no | no | { items: SiteModelLevel[] }: each model that is set up, the exact version that its server has now, and its level with the evidence and the reason | `ability.level` | built |
| `GET /api/v1/brake` | a signed-in session | no | none | none | no | no | { everybody: BrakeRow, models: BrakeOfModel[] }: the changes that failed one after the other, and the brake of each model | `ability.brake` | built |
| `POST /api/v1/brake/release` | a session started at this computer | no | none | `command_id`, `provider_id`, `model_id` | yes | no | The kernel's answer to ability.release_brake. With provider_id and model_id together the brake of that model is released; without them, the brake of everybody. The page shows what will change and asks first | `ability.release_brake` | built |
| `GET /api/v1/restore/preview` | a signed-in session | no | none | none | no | no | LastGood: the last good state, what a restore would move back now (back), and the edits of a person that stand in the way (compared). live_sha256 is the live version that the next restore must name | `store.last_good` | built |
| `POST /api/v1/restore` | a session started at this computer | no | none | `command_id`, `state_id`, `live_sha256` | yes | no | RestoreDone. Refused with 409 ERR_STALE_BASE when the live version is not the one the preview named. A file that a person has edited stays, and is named | `store.last_good`, `store.restore_good` | built |
| `GET /api/v1/evolve/candidates/:id/change` | a signed-in session | no | `lines` | none | no | no | The lines of a change, file by file: how each file changes (new, changed or deleted), its lines with a sign, and how many lines are left out. With lines=false the same files and numbers come without any line, for a list of many changes. A file of the store that is not what its manifest says is refused (409 ERR_LEARN_DRIFT) | `promotion.rollout`, `promotion.candidates`, `store.get_manifest` | built |
| `GET /api/v1/evolve/candidates/:id/bundle` | a signed-in session | no | none | none | no | no | What the engine has written about a change of the program: the REPORT.md of the bundle as text, its folder below the home, and its state (current or outdated, with why). 404 when there is none, and 503 ERR_UNAVAILABLE when the engine cannot compare it, as in an installed program without a checkout | `promotion.candidates`, `promotion.decision`, `promotion.check_part` | built |
| `GET /api/v1/ideas` | a signed-in session | no | `limit`, `cursor` | none | no | no | Page of IdeaCard | `ideas.list` | built |
| `GET /api/v1/autopromote` | a session started at this computer | no | none | none | no | no | AutoPromote | `guards.killswitch_status` | built |
| `PUT /api/v1/autopromote` | a session started at this computer | no | none | `command_id`, `enabled` | yes | no | AutoPromote | `guards.set_autopromote` | built |

## Organs, skills, hooks, soul and tokenizer

| Route | Who may call | Mobile | Query | Body | Command ID | Revision | Answer | Kernel methods | Status |
|---|---|---|---|---|---|---|---|---|---|
| `GET /api/v1/organs` | a signed-in session | no | `limit`, `cursor`, `language` | none | no | no | Page of organ IDs, with the IDs that are off in disabled; and `plugins`: the plugins as the terminal's `plugins` command accounts them, with the eight kinds of organ, the numbers of each plugin, what is on its way into use and waits for its trial (`coming`), what waits for the person, and why a plugin cannot be put away now. It takes about a second: the engine of the terminal is started for each read, so a page reads it once and does not ask again by time or focus | `store.list_organs` | built |
| `POST /api/v1/organs/:id/enable` | a session started at this computer | no | `language` | `command_id` | yes | no | OrganRestored. The engine of the terminal turns a plugin on again and writes its account anew, so its 30 days begin now. What has no account, for example a skill, the kernel turns on alone | `store.list_organs`, `store.enable_organ`, `ledger.record_organ` | built |
| `POST /api/v1/organs/:id/disable` | a session started at this computer | no | none | `command_id` | yes | no | OrganArchived | `store.disable_organ` | built |
| `POST /api/v1/organs/:id/archive` | a session started at this computer | no | `language` | `command_id` | yes | no | { organ_id, before, after }, as the terminal's plugins archive says it: the files go into the archive and the account of the plugin says so. A plugin that is pinned or at work is refused (409 ERR_PINNED, ERR_IN_USE), with the words of the terminal. This server knows its commands until it ends: a repeat after that is refused with 409 ERR_ARCHIVED, because the plugin is in the archive already, and nothing is done twice | `store.archive_organ`, `ledger.record_organ` | built |
| `POST /api/v1/organs/:id/restore` | a session started at this computer | no | `language` | `command_id` | yes | no | { organ_id, before, after }, as the terminal's plugins restore says it: every byte comes back and the 30 days of the plugin begin anew. The kernel decides what may come back. This server knows its commands until it ends: a repeat after that is refused with 409 ERR_INVALID_TRANSITION, because the plugin is not in the archive any more, and nothing is done twice | `store.restore_organ`, `store.enable_organ`, `ledger.record_organ` | built |
| `GET /api/v1/skills` | a signed-in session | no | none | none | no | no | the listing of the prompt, the skills and what is wrong with them | `store.list_organs`, `ledger.organ_accounts` | built |
| `POST /api/v1/skills/:id/pin` | a session started at this computer | no | none | `command_id` | yes | no | OrganAccount, as the curator keeps it | `ledger.pin_organ` | built |
| `POST /api/v1/skills/:id/unpin` | a session started at this computer | no | none | `command_id` | yes | no | OrganAccount, as the curator keeps it | `ledger.pin_organ` | built |
| `POST /api/v1/skills/:id/archive` | a session started at this computer | no | none | `command_id` | yes | no | OrganAccount, as the curator keeps it | `store.archive_organ`, `ledger.record_organ` | built |
| `POST /api/v1/skills/:id/restore` | a session started at this computer | no | none | `command_id` | yes | no | OrganAccount, as the curator keeps it | `store.restore_organ`, `ledger.record_organ` | built |
| `GET /api/v1/hooks` | a signed-in session | no | none | none | no | no | SiteHooks: is_on and the hooks, each with its state and its newest runs | `flags.list`, `run.list`, `ledger.query_trace`, `store.get_blob` | built |
| `GET /api/v1/permissions` | a session started at this computer | no | none | none | no | no | SitePermissions: the permission rules of the person, and what they have said about project folders. Taking one back is a command of the terminal | none | built |
| `GET /api/v1/folder` | a session started at this computer | no | none | none | no | no | { asks }: SiteFolderAsk, or null when the folder starts nothing. Nothing is started for it | none | built |
| `POST /api/v1/folder` | a session started at this computer | no | none | `command_id`, `sha256`, `answer` | yes | no | { asks }: SiteFolderAsk with the answer of the person. 409 when the folder starts something else by now | none | built |
| `GET /api/v1/context-policies` | a signed-in session | no | none | none | no | no | SitePolicies: the default, and what each model has | `profiles.list`, `store.list_artifacts` | built |
| `GET /api/v1/soul` | a session started at this computer | no | none | none | no | no | SoulText (the text, its revision, the version before it) | none | built |
| `PUT /api/v1/soul` | a session started at this computer | no | none | `command_id`, `expected_revision`, `text` | yes | no | SoulText | none | built |
| `POST /api/v1/soul/count` | a signed-in session | no | none | `text` | no | no | { kind: counted or estimated, tokens, limit } | none | built |

## Tokenizer

| Route | Who may call | Mobile | Query | Body | Command ID | Revision | Answer | Kernel methods | Status |
|---|---|---|---|---|---|---|---|---|---|
| `GET /api/v1/tokenizer/status` | a signed-in session | no | none | none | no | no | { items: TokenizerReport[] } | `tokenizer.list_profiles` | built |
| `POST /api/v1/tokenizer/calibrate` | a session started at this computer | no | none | `provider_id`, `model_id` | no | no | TokenizerDrift: what was learned, whether it is in use, and how often it would have helped | `tokenizer.calibrate_drift` | built |

## Providers, secrets, MCP and webhooks

| Route | Who may call | Mobile | Query | Body | Command ID | Revision | Answer | Kernel methods | Status |
|---|---|---|---|---|---|---|---|---|---|
| `GET /api/v1/providers` | a signed-in session | no | none | none | no | no | ModelsView | `trust.secret_status` | built |
| `PUT /api/v1/providers` | a session started at this computer | no | none | `command_id`, `expected_revision`, `default`, `providers` | yes | no | ModelsView | none | built |
| `GET /api/v1/providers/models` | a signed-in session | no | none | none | no | no | { items: ProviderModel[] } | none | built |
| `GET /api/v1/providers/answering` | a session started at this computer | no | none | none | no | no | SiteAnswering: the model servers that answer on this computer now | none | built |
| `GET /api/v1/network` | a signed-in session | no | none | none | no | no | SiteNetwork: the table of what may use the network, and whether each row may connect now | none | built |
| `GET /api/v1/mcp` | a signed-in session | no | none | none | no | no | SiteToolServers: the servers of the person and of the project, and what was left out | none | built |
| `POST /api/v1/mcp` | a session started at this computer | no | none | `command_id`, `name`, `settings`, `replaces` | yes | no | SiteToolServers | none | built |
| `DELETE /api/v1/mcp` | a session started at this computer | no | none | `command_id`, `name` | yes | no | SiteToolServers | none | built |
| `GET /api/v1/webhooks` | a signed-in session | no | none | none | no | no | { items: SiteSender[] } | `trust.secret_status`, `ledger.outbox_pending` | built |
| `POST /api/v1/webhooks` | a session started at this computer | no | none | `command_id`, `name`, `event`, `secret`, `replaces` | yes | no | the sender; value has a secret that was made here, and it is shown this one time | `trust.secret_set` | built |
| `DELETE /api/v1/webhooks` | a session started at this computer | no | none | `command_id`, `name` | yes | no | { items: SiteSender[] } | `trust.secret_delete` | built |

## Secrets

| Route | Who may call | Mobile | Query | Body | Command ID | Revision | Answer | Kernel methods | Status |
|---|---|---|---|---|---|---|---|---|---|
| `POST /api/v1/secrets` | a session started at this computer | no | none | `command_id`, `name`, `value` | yes | no | SecretState | `trust.secret_set` | built |
| `DELETE /api/v1/secrets/:name` | a session started at this computer | no | none | `command_id` | yes | no | SecretDropped | `trust.secret_delete` | built |

## Memory

| Route | Who may call | Mobile | Query | Body | Command ID | Revision | Answer | Kernel methods | Status |
|---|---|---|---|---|---|---|---|---|---|
| `GET /api/v1/memory/search` | a signed-in session | no | `project_id`, `q`, `mode`, `limit` | none | no | no | MemorySearch: items of MemoryHit (with score and parts), mode, worker | `memory.fts_search` | built |
| `GET /api/v1/memory/galaxy` | a signed-in session | no | `project_id`, `limit` | none | no | no | NoteGraph | `memory.graph` | built |
| `GET /api/v1/memory/note` | a signed-in session | no | `project_id`, `path` | none | no | no | SiteMemoryNote, by path | none | built |
| `GET /api/v1/memory/probation` | a signed-in session | no | `project_id`, `limit`, `cursor` | none | no | no | Page of NoteHeader | `memory.list_probation` | built |
| `POST /api/v1/memory/probation/:id/approve` | a session started at this computer | no | none | `command_id`, `content_sha256` | yes | no | ApprovedNote | `memory.approve_probation` | built |
| `POST /api/v1/memory/probation/:id/reject` | a session started at this computer | no | none | `command_id`, `content_sha256`, `reason` | yes | no | NoteHeader | `memory.reject_probation` | built |
| `POST /api/v1/memory/notes/:id/correct` | a session started at this computer | no | none | `command_id`, `content_sha256`, `layer`, `title`, `body`, `tags` | yes | no | Remembered: the corrected note, whether it is new, and why it waits (empty when it does not) | `memory.get_note` | built |
| `POST /api/v1/memory/notes/:id/forget` | a session started at this computer | no | none | `command_id`, `content_sha256` | yes | no | Forgotten: the note, the copies of the database that may still have it, and the notes made from it | `memory.get_note` | built |
| `POST /api/v1/memory/rebuild` | a session started at this computer | no | none | `command_id` | yes | no | { items: MemoryProblem[] }: the files that the index could not take in, and why | none | built |

## Cron, gateways and voice

| Route | Who may call | Mobile | Query | Body | Command ID | Revision | Answer | Kernel methods | Status |
|---|---|---|---|---|---|---|---|---|---|
| `GET /api/v1/cron` | a signed-in session | no | `limit`, `cursor` | none | no | no | CronPage | `cron.list` | built |
| `POST /api/v1/cron` | a session started at this computer | no | none | `command_id`, `name`, `trigger`, `timezone`, `origin_kind`, `blueprint_sha256`, `delivery_channel`, `quiet_hours`, `missed_run_policy`, `permissions`, `next_run_utc` | yes | no | CronJob | `cron.register` | built |
| `POST /api/v1/cron/:id/trigger` | a session started at this computer | no | none | `command_id`, `event` | yes | no | CronJob | `cron.trigger_now` | built |
| `POST /api/v1/cron/:id/pause` | a session started at this computer | no | none | `command_id`, `expected` | yes | no | CronJob | `cron.pause` | built |
| `POST /api/v1/cron/:id/resume` | a session started at this computer | no | none | `command_id`, `expected`, `next_run_utc`, `replaces_utc` | yes | no | CronJob | `cron.resume` | built |
| `GET /api/v1/cron/view` | a signed-in session | no | `limit`, `cursor`, `language` | none | no | no | JobsPage | `cron.list`, `cron.history` | built |
| `POST /api/v1/cron/proposals` | a session started at this computer | no | none | `name`, `when`, `text`, `timezone` | no | no | JobProposal | none | built |
| `POST /api/v1/cron/new` | a session started at this computer | no | none | `command_id`, `name`, `when`, `text`, `timezone`, `shown` | yes | no | CronJob | `store.put_blob`, `cron.register` | built |

## Gateways

| Route | Who may call | Mobile | Query | Body | Command ID | Revision | Answer | Kernel methods | Status |
|---|---|---|---|---|---|---|---|---|---|
| `GET /api/v1/gateways/whatsapp/status` | a session started at this computer | no | none | none | no | no | WhatsAppStatus: the switch, the numbers (only whether they are given), the library, the paired device, the connection, whether the account answers for the owner, the messages that wait, and the pairing that is under way with its code | `flags.get`, `trust.device_list`, `ledger.outbox_pending` | built |
| `POST /api/v1/gateways/whatsapp/pair` | a session started at this computer | no | none | `command_id`, `stop` | yes | no | WhatsAppPairing: the pairing that has begun, or the one that is under way already. With `stop` it ends, and nothing of it is kept. A pairing that cannot begin is refused with the next step (409 ERR_PAIRING) | `flags.get` | built |

## Voice

| Route | Who may call | Mobile | Query | Body | Command ID | Revision | Answer | Kernel methods | Status |
|---|---|---|---|---|---|---|---|---|---|
| `GET /api/v1/voice` | a signed-in session | no | none | none | no | no | what the voice program has: the engines that are there and those that are not, what speaks each language, ffmpeg and the sandbox | none | built |
| `POST /api/v1/voice/transcribe` | a signed-in session | yes | none | `command_id`, `sound` | yes | no | Heard: the words, or the code of why there are none; `sound` is a wav of at most a minute in base64 | none | built |
| `POST /api/v1/voice/speak` | a signed-in session | yes | none | `command_id`, `text`, `form` | yes | no | Spoken: the sound in base64 with its form (ogg or wav), or the code of why there is none. With `form` wav it is no Ogg | none | built |

## Telemetry and hardware

| Route | Who may call | Mobile | Query | Body | Command ID | Revision | Answer | Kernel methods | Status |
|---|---|---|---|---|---|---|---|---|---|
| `GET /api/v1/traces` | a signed-in session | no | `project_id`, `limit`, `cursor` | none | no | no | Page of TraceSummary | `ledger.list_traces` | built |
| `GET /api/v1/traces/:traceId` | a signed-in session | no | none | none | no | no | { items: SpanRecord[] } | `ledger.query_trace` | built |
| `GET /metrics` | nobody (no session) | no | none | none | no | no | text of Prometheus | none | built |
| `GET /api/v1/hardware/status` | a signed-in session | no | none | none | no | no | HardwareStatus | `ability.hardware`, `kernel.resource_status` | built |

## Arena, flags and profiles

| Route | Who may call | Mobile | Query | Body | Command ID | Revision | Answer | Kernel methods | Status |
|---|---|---|---|---|---|---|---|---|---|
| `GET /api/v1/arena/runs` | a signed-in session | no | `limit`, `cursor` | none | no | no | Page of ArenaRunRow | `arena.list_runs` | built |
| `GET /api/v1/arena/runs/:id` | a signed-in session | no | none | none | no | no | ArenaRunReport | `arena.get_run` | built |
| `GET /api/v1/flags` | a signed-in session | no | `limit`, `cursor` | none | no | no | Page of FeatureFlag | `flags.list` | built |
| `PUT /api/v1/flags` | a session started at this computer | no | none | `command_id`, `flag_id`, `model_id`, `value`, `default_value`, `proven_benefit`, `evidence_run_id`, `expected` | yes | no | FeatureFlag | `flags.get`, `flags.set` | built |
| `GET /api/v1/profiles` | a signed-in session | no | `limit`, `cursor` | none | no | no | Page of ModelProfile | `profiles.list` | built |

## Files and preview

| Route | Who may call | Mobile | Query | Body | Command ID | Revision | Answer | Kernel methods | Status |
|---|---|---|---|---|---|---|---|---|---|
| `GET /api/v1/storage` | a signed-in session | no | none | none | no | no | SiteStorage: the folders of the home with their sizes and what a person may delete, what has no row, and the newest copy of the ledger | none | built |
| `GET /api/v1/files/tree` | a signed-in session | no | `path`, `run` | none | no | no | FileTree | `run.get` | built |
| `GET /api/v1/files/content` | a signed-in session | no | `path`, `run` | none | no | no | FileText | `run.get` | built |
| `GET /api/v1/files/diff` | a signed-in session | yes | `run` | none | no | no | DiffView | `run.review` | built |
| `GET /api/v1/files/made` | a signed-in session | no | `run` | none | no | no | MadeView | `run.review` | built |
| `GET /api/v1/files/order` | a signed-in session | no | `run` | none | no | no | OrderView | `run.review` | built |
| `POST /api/v1/files/preview` | a signed-in session | no | none | `kind`, `text`, `path`, `sha256`, `run`, `theme`, `language` | no | no | NewPreview | `run.get`, `store.get_blob` | built |
| `GET /api/v1/files/preview/:id` | nobody (no session) | no | none | none | no | no | a page that runs in a sandbox, without the origin of this one and without a network | none | built |

## Further routes

The plan of the program does not name these routes. The page uses them, or asks what the server has.

| Route | Who may call | Mobile | Query | Body | Command ID | Revision | Answer | Kernel methods | Status |
|---|---|---|---|---|---|---|---|---|---|
| `GET /api/v1/auth/session` | a signed-in session | yes | none | none | no | no | SessionView | none | built |
| `DELETE /api/v1/auth/session` | a signed-in session | yes | none | none | no | no | null | none | built |
| `POST /api/v1/devices/pair/redeem` | nobody (no session), over the home network alone | yes | none | `words`, `name` | no | no | NewDeviceSession | `trust.device_pair`, `trust.device_revoke` | built |
| `GET /api/v1/mobile/status` | a signed-in session | yes | none | none | no | no | PhoneStatus: a part that could not be read now is null | `kernel.away_mode_status`, `guards.killswitch_status`, `kernel.resource_status`, `cron.list`, `guards.lock_holder` | built |
| `POST /api/v1/mobile/away` | a signed-in session | yes | none | `command_id`, `enabled` | yes | no | PhoneAway: on for ten hours and for the scheduled jobs; a mode that is on already stays as it is | `kernel.away_mode_status`, `kernel.away_mode_set`, `kernel.resource_status` | built |
| `GET /api/v1/record-numbers` | a signed-in session | no | none | none | no | no | { recorded: RecordedNumbers \| null } | `run.list`, `run.get`, `kernel.resource_status`, `promotion.candidates` | built |
| `GET /api/v1/daemon` | a signed-in session | no | `language` | none | no | no | DaemonView | `guards.lock_holder`, `cron.list`, `cron.history`, `trust.approval_list`, `promotion.candidates` | built |
| `GET /api/v1/budget` | a signed-in session | no | none | none | no | no | BudgetView | `guards.owner_budget` | built |
| `GET /api/v1/runs` | a signed-in session | yes | `project_id`, `session_id`, `origin_id`, `open`, `outcome`, `branch`, `since`, `until`, `cursor`, `limit` | none | no | no | RunList with the names of the projects: the newest first; is_account marks an account of the harness, in which no program ever works; open=true leaves out what has ended, outcome is one way of ending, branch the git branch of the session, since and until a UTC time; has_more says that there are others, and next_cursor is the place to go on from (with project_id, or for a person who sees every project) | `run.list`, `ledger.session_get` | built |
| `GET /api/v1/runs/:id/costs` | a signed-in session | no | none | none | no | no | RunCosts: what the requests of the run and of every run below it were for (work, planning, retries, checks, learning), what a server read again from its cache, the time to the first word, and the routing decisions. What nobody measured is null | `run.get`, `run.list`, `run.events`, `ledger.query_trace`, `route.list` | built |
| `GET /api/v1/runs/:id/agents` | a signed-in session | no | none | none | no | no | RunAgents: who works for the run (its helpers, whoever does a part of it or judges it, and theirs), the oldest first: what each was asked, how it stands, what it has cost so far, and the newest events of one that works, without the words of its model | `run.get`, `run.list`, `run.events` | built |
| `GET /api/v1/costs` | a signed-in session | no | none | none | no | no | SiteCosts: the costs of this month for each kind of task, as the terminal's `costs` counts them; a cost that nobody measured is unknown, never 0. Read only | `route.list`, `run.get`, `guards.owner_budget` | built |
| `GET /api/v1/runs/:id/unread` | a signed-in session | no | none | none | no | no | { items: UnreadWords[], redacted }: what a person said to this run and it had ended before it read it. `redacted`: a stored secret is hidden in it | `run.get`, `ledger.outbox_pending` | built |
| `POST /api/v1/runs/:id/unread/forget` | a signed-in session | no | none | `command_id`, `message_id` | yes | no | { forgotten: boolean }: false when the words are not in the line any more | `run.get`, `ledger.outbox_ack` | built |
| `PUT /api/v1/sessions/:id/name` | a signed-in session | no | none | `command_id`, `name` | no | no | the name as it is kept, or null when it is taken away | none | built |
| `GET /api/v1/approvals/:id/change` | a signed-in session | yes | none | none | no | no | ChangeCard: without lines it says why, and the yes is said at the computer | `trust.approval_list` | built |
| `GET /api/v1/approvals/:id/files` | a signed-in session | yes | none | none | no | no | FilesCard: a phone that does not get every line cannot say yes | `trust.approval_list`, `store.get_blob` | built |
| `GET /api/v1/approvals/:id/always` | a session started at this computer | no | none | none | no | no | AlwaysRule: the rule that it would be, judged by the kernel. Nothing is written | `trust.approval_list` | built |
| `POST /api/v1/approvals/:id/always` | a session started at this computer | no | none | `command_id`, `expected_revision`, `payload_sha256`, `rule_sha256` | yes | yes | Decided. The rule counts from here on, and the question has its yes | `trust.approval_list`, `trust.approval_resolve` | built |
| `GET /api/v1/sessions/:id/fork` | a signed-in session | no | `turn` | none | no | no | Look: what a fork from that turn lacks, as codes with their values, once with the words only and once with the files in a copy, and what the record has of the turn (commit, changed files, model, tools, versions of the parts) | `ledger.session_get`, `ledger.get_turn_snapshots`, `run.events` | built |
| `GET /api/v1/evolve/edits/:artifactId` | a signed-in session | no | none | none | no | no | SitePartEdits: whether a person has edited the files of the part that is in use, the digest of the files as they lie there now, and the lines of the edit | `store.check_drift`, `store.get_manifest` | built |
| `GET /api/v1/permissions` | a session started at this computer | no | none | none | no | no | SitePermissions: the permission rules of the person, and what they have said about project folders. Taking one back is a command of the terminal | none | built |
| `GET /api/v1/folder` | a session started at this computer | no | none | none | no | no | { asks }: SiteFolderAsk, or null when the folder starts nothing. Nothing is started for it | none | built |
| `POST /api/v1/folder` | a session started at this computer | no | none | `command_id`, `sha256`, `answer` | yes | no | { asks }: SiteFolderAsk with the answer of the person. 409 when the folder starts something else by now | none | built |
| `POST /api/v1/soul/count` | a signed-in session | no | none | `text` | no | no | { kind: counted or estimated, tokens, limit } | none | built |
| `GET /api/v1/providers/answering` | a session started at this computer | no | none | none | no | no | SiteAnswering: the model servers that answer on this computer now | none | built |
| `GET /api/v1/first-guide` | a session started at this computer | no | none | none | no | no | SiteFirstGuide | none | built |
| `POST /api/v1/first-guide` | a session started at this computer | no | none | `command_id` | yes | no | SiteFirstGuide | none | built |
| `GET /api/v1/storage` | a signed-in session | no | none | none | no | no | SiteStorage: the folders of the home with their sizes and what a person may delete, what has no row, and the newest copy of the ledger | none | built |
| `GET /api/v1/network` | a signed-in session | no | none | none | no | no | SiteNetwork: the table of what may use the network, and whether each row may connect now | none | built |
| `POST /api/v1/memory/notes/:id/correct` | a session started at this computer | no | none | `command_id`, `content_sha256`, `layer`, `title`, `body`, `tags` | yes | no | Remembered: the corrected note, whether it is new, and why it waits (empty when it does not) | `memory.get_note` | built |
| `POST /api/v1/memory/notes/:id/forget` | a session started at this computer | no | none | `command_id`, `content_sha256` | yes | no | Forgotten: the note, the copies of the database that may still have it, and the notes made from it | `memory.get_note` | built |
| `POST /api/v1/memory/rebuild` | a session started at this computer | no | none | `command_id` | yes | no | { items: MemoryProblem[] }: the files that the index could not take in, and why | none | built |
| `GET /api/v1/cron/view` | a signed-in session | no | `limit`, `cursor`, `language` | none | no | no | JobsPage | `cron.list`, `cron.history` | built |
| `POST /api/v1/cron/proposals` | a session started at this computer | no | none | `name`, `when`, `text`, `timezone` | no | no | JobProposal | none | built |
| `POST /api/v1/cron/new` | a session started at this computer | no | none | `command_id`, `name`, `when`, `text`, `timezone`, `shown` | yes | no | CronJob | `store.put_blob`, `cron.register` | built |
| `GET /api/v1/voice` | a signed-in session | no | none | none | no | no | what the voice program has: the engines that are there and those that are not, what speaks each language, ffmpeg and the sandbox | none | built |
| `POST /api/v1/pictures` | a signed-in session | yes | none | `command_id`, `picture`, `session_id` | yes | no | GivenPicture: the ID by which a message names it, and its size as it was made anew; `picture` is a PNG or JPEG of at most 8 MiB in base64. `session_id` names the conversation, whose own model counts. ERR_PICTURE_UNSEEN when the model gets no pictures | none | built |
| `POST /api/v1/evolve/go-on` | a session started at this computer | no | none | `command_id`, `began_at` | yes | no | The kernel's answer to promotion.go_on: { ended }, the pause that this has ended. The body names the pause that the page has shown by the moment it began (null when the kernel cannot read it); when that one is over or another one has begun, 409 ERR_STALE_BASE and nothing changes | `promotion.accounts`, `promotion.go_on` | built |
| `GET /api/v1/ability` | a signed-in session | no | `provider_id`, `model_id`, `version`, `quantization` | none | no | no | AbilityView: { hardware: HardwareAnswer, model: ModelLevel \| null }. The model is answered when the page names it with provider_id, model_id and version together; a model whose level was never measured is level 0, not an error | `ability.hardware`, `ability.level` | built |
| `GET /api/v1/ability/levels` | a signed-in session | no | none | none | no | no | { items: SiteModelLevel[] }: each model that is set up, the exact version that its server has now, and its level with the evidence and the reason | `ability.level` | built |
| `GET /api/v1/brake` | a signed-in session | no | none | none | no | no | { everybody: BrakeRow, models: BrakeOfModel[] }: the changes that failed one after the other, and the brake of each model | `ability.brake` | built |
| `POST /api/v1/brake/release` | a session started at this computer | no | none | `command_id`, `provider_id`, `model_id` | yes | no | The kernel's answer to ability.release_brake. With provider_id and model_id together the brake of that model is released; without them, the brake of everybody. The page shows what will change and asks first | `ability.release_brake` | built |
| `GET /api/v1/restore/preview` | a signed-in session | no | none | none | no | no | LastGood: the last good state, what a restore would move back now (back), and the edits of a person that stand in the way (compared). live_sha256 is the live version that the next restore must name | `store.last_good` | built |
| `POST /api/v1/restore` | a session started at this computer | no | none | `command_id`, `state_id`, `live_sha256` | yes | no | RestoreDone. Refused with 409 ERR_STALE_BASE when the live version is not the one the preview named. A file that a person has edited stays, and is named | `store.last_good`, `store.restore_good` | built |
| `GET /api/v1/evolve/candidates/:id/change` | a signed-in session | no | `lines` | none | no | no | The lines of a change, file by file: how each file changes (new, changed or deleted), its lines with a sign, and how many lines are left out. With lines=false the same files and numbers come without any line, for a list of many changes. A file of the store that is not what its manifest says is refused (409 ERR_LEARN_DRIFT) | `promotion.rollout`, `promotion.candidates`, `store.get_manifest` | built |
| `GET /api/v1/evolve/candidates/:id/bundle` | a signed-in session | no | none | none | no | no | What the engine has written about a change of the program: the REPORT.md of the bundle as text, its folder below the home, and its state (current or outdated, with why). 404 when there is none, and 503 ERR_UNAVAILABLE when the engine cannot compare it, as in an installed program without a checkout | `promotion.candidates`, `promotion.decision`, `promotion.check_part` | built |
| `GET /api/v1/files/made` | a signed-in session | no | `run` | none | no | no | MadeView | `run.review` | built |
| `GET /api/v1/files/order` | a signed-in session | no | `run` | none | no | no | OrderView | `run.review` | built |
| `POST /api/v1/files/preview` | a signed-in session | no | none | `kind`, `text`, `path`, `sha256`, `run`, `theme`, `language` | no | no | NewPreview | `run.get`, `store.get_blob` | built |
| `GET /api/v1/files/preview/:id` | nobody (no session) | no | none | none | no | no | a page that runs in a sandbox, without the origin of this one and without a network | none | built |
| `GET /api/v1/capabilities` | a signed-in session | no | none | none | no | no | Capabilities | none | built |
