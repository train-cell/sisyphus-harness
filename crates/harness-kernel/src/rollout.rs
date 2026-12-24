//! The steps of an accepted change into use and back (plan §10.1 steps 8 to 11, §10.4, Appendix J4). Before each one everything that it
//! stands on is looked at again: the switches of the owner, the seal, the brake, the levels of the models, the word of the gate, the yes of
//! the owner, the live files. Whoever asks names a change, and cannot send a number, a verdict or an approval.
//!
//! What has only to wait is refused with its reason, and the change stays where it is. When the world has moved on, so that the trial says
//! nothing any more, the change is given up and may come again. What the sessions or the owner say against it takes it back.

use crate::ability::{Policy, lowest_in};
use crate::app::App;
use crate::errors::KernelError;
use crate::gate::{self, Rules};
use harness_guards::away::Work;
use harness_guards::killswitch::Part;
use harness_ledger::evolution::brake;
use harness_ledger::evolution::canary::Verdict;
use harness_ledger::evolution::candidates::{
    self, CandidateRecord, CandidateStatus as Status, Mode, TrustRing,
};
use harness_ledger::evolution::goods::{self, Items};
use harness_ledger::evolution::look::Look;
use harness_ledger::evolution::rollout::{self, DecidedBy, Rollout, Story};
use harness_ledger::evolution::{gate as kept, proposals};
use harness_ledger::{LedgerError, Transaction, journal};
use harness_store::ErrorCode;

/// A change of one of these kinds decides between things, so a shadow can show what it would choose. For the others a shadow has nothing
/// to show, and it is over as soon as it has begun.
const CHOOSES: [&str; 3] = ["context_policy", "routing_policy", "skill"];
/// So many of the versions that were live before are compared with a new change.
const MOST_BEFORE: u32 = 100;

/// One change on its way.
pub struct Way<'a> {
    app: &'a App,
    candidate: CandidateRecord,
    way: Option<Rollout>,
}

/// Whether a step can be taken now.
enum Checked {
    /// With the lowest level of the authors.
    Yes(u8),
    /// The world has moved on, and this is how.
    TooLate(&'static str),
}

fn refused(rpc: i32, code: &'static str, message: impl Into<String>) -> LedgerError {
    LedgerError::Refused {
        code,
        rpc,
        message: message.into(),
    }
}

/// The switch that this change belongs to.
#[must_use]
pub fn part_of(candidate: &CandidateRecord) -> Part {
    if candidate.mode == Mode::OrganicGrowth {
        Part::Growth
    } else {
        Part::Evolution
    }
}

/// Whether new sessions may get a version that is only tried. What cannot be read is a no.
#[must_use]
pub fn may_serve(app: &App, tx: &Transaction<'_>, candidate: &CandidateRecord) -> bool {
    let is_let_on = || -> harness_ledger::Result<()> {
        check_brake(tx)?;
        let authors = proposals::load(tx, &candidate.candidate_id)?.authors;
        let needed = needed_level(candidate.trust_ring);
        lowest_in(tx, &authors, needed, app.ledger.now_ms()).map(drop)
    };
    app.guards.kill_switch.allows(part_of(candidate)).is_ok() && is_let_on().is_ok()
}

/// So many changes have failed one after the other that all of them wait for the owner (J4). Rules that do not read let nothing on.
pub fn check_brake(tx: &Transaction<'_>) -> harness_ledger::Result<()> {
    let most = Policy::built_in().map_or(0, |policy| policy.in_a_row.all);
    let failed = brake::in_a_row(tx, None)?.failed;
    if failed < most {
        return Ok(());
    }
    Err(refused(
        -32005,
        "ERR_CHANGE_BRAKE",
        format!(
            "{failed} changes in a row have failed, and nothing goes on until the owner has looked"
        ),
    ))
}

/// A change that brings back what was live before runs in a circle (J4). Who wants that version takes the later changes back.
pub fn check_circle(
    app: &App,
    tx: &Transaction<'_>,
    artifact_id: &str,
    key: &str,
) -> harness_ledger::Result<()> {
    for sha256 in journal::were_live_on(tx, artifact_id, MOST_BEFORE)? {
        // A version that somebody has removed from the store has nothing left to compare.
        let Ok(before) = app.store.artifacts.change(artifact_id, None, &sha256) else {
            continue;
        };
        if before.key == key {
            return Err(refused(
                -32002,
                "ERR_CHANGE_KNOWN",
                "this content was live before; take the later changes back to have it again",
            ));
        }
    }
    Ok(())
}

/// The live version of each part.
pub fn live_items(app: &App) -> Result<Items, KernelError> {
    let artifacts = &app.store.artifacts;
    let mut items = Items::new();
    for id in artifacts.list()? {
        if let Some(sha256) = artifacts.current(&id)? {
            items.insert(id, sha256);
        }
    }
    Ok(items)
}

impl<'a> Way<'a> {
    /// The caller holds `App::store_acts`, so no live version moves meanwhile.
    pub fn of(app: &'a App, candidate_id: &str) -> Result<Self, KernelError> {
        let candidate = candidates::get(&app.ledger, candidate_id)?;
        let way = rollout::get(&app.ledger, candidate_id)?;
        Ok(Self {
            app,
            candidate,
            way,
        })
    }

    #[must_use]
    pub const fn status(&self) -> Status {
        self.candidate.status
    }

    #[must_use]
    pub fn is_lesson(&self) -> bool {
        brake::is_lesson(&self.candidate.cluster_id)
    }

    fn write<T>(
        &self,
        work: impl FnOnce(&Transaction<'_>) -> harness_ledger::Result<T>,
    ) -> Result<T, KernelError> {
        Ok(self.app.ledger.write(work)?)
    }

    /// Nobody decides about it but the gate and the sessions.
    fn is_automatic(&self) -> Result<bool, KernelError> {
        if let Some(way) = &self.way {
            return Ok(way.decided_by == DecidedBy::Automatic);
        }
        let said = kept::latest(&self.app.ledger, &self.candidate.candidate_id)?;
        Ok(said.is_some_and(|said| said["decides"] == "automatic"))
    }

    /// A change that waits for the word of its person goes nowhere.
    fn check_asked(&self) -> Result<(), KernelError> {
        let waits = match self.status() {
            Status::AwaitingApproval => true,
            Status::Staged => self.is_lesson(),
            Status::Evaluating => !self.is_automatic()?,
            _ => false,
        };
        if waits {
            let what = "the owner has not said yes to this change";
            return Err(LedgerError::ApprovalRequired(what.into()).into());
        }
        Ok(())
    }

    fn wrong_step(&self, to: &str) -> KernelError {
        let from = serde_json::to_value(self.status()).unwrap_or_default();
        LedgerError::InvalidTransition {
            from: from.as_str().unwrap_or_default().to_owned(),
            to: to.to_owned(),
        }
        .into()
    }

    /// The yes of the owner to exactly this version. An owner decides after they have read it, so they name it.
    pub fn approve(&self, seen_sha256: &str) -> Result<(), KernelError> {
        if seen_sha256 != self.candidate.candidate_sha256 {
            return Err(LedgerError::StaleBase.into());
        }
        match self.status() {
            Status::Approved | Status::Shadow | Status::Canary | Status::Promoted => return Ok(()),
            Status::Evaluating | Status::Staged | Status::AwaitingApproval => {}
            Status::Rejected | Status::RolledBack | Status::Undecided => {
                return Err(self.wrong_step("approved"));
            }
        }
        self.app
            .guards
            .kill_switch
            .allows(part_of(&self.candidate))?;
        let approvals = self.app.trust.approvals()?;
        let ledger = &self.app.ledger;
        let id = &self.candidate.candidate_id;
        let authors = proposals::get(ledger, id)?.authors;
        self.write(|tx| {
            if self.status() != Status::AwaitingApproval {
                let level = lowest_in(tx, &authors, 0, ledger.now_ms())?;
                rollout::ask_owner_in(ledger, tx, id, i64::from(level))?;
            }
            let decision = rollout::load_on(tx, id)?.decision_sha256;
            let at = ledger.now();
            let yes = rollout::yes_of(&self.candidate, decision.as_deref(), &at);
            let mark = approvals
                .mark_change(&yes)
                .map_err(|error| LedgerError::Internal(error.message().to_owned()))?;
            rollout::approve_in(ledger, tx, id, &at, &mark)
        })
    }

    /// The new version shows what it would choose, beside the live one. A change that the owner decides goes to the owner first.
    pub fn shadow(&self, pilot_project_id: &str) -> Result<(), KernelError> {
        let ledger = &self.app.ledger;
        let id = &self.candidate.candidate_id;
        match self.status() {
            Status::Shadow | Status::Canary | Status::Promoted => return Ok(()),
            Status::AwaitingApproval => return Ok(()),
            Status::Evaluating if !self.is_automatic()? => {
                let authors = proposals::get(ledger, id)?.authors;
                return self.write(|tx| {
                    let level = lowest_in(tx, &authors, 0, ledger.now_ms())?;
                    rollout::ask_owner_in(ledger, tx, id, i64::from(level))
                });
            }
            _ => {}
        }
        if self.candidate.trust_ring == TrustRing::Ring1 {
            return Err(KernelError::new(
                -32005,
                "ERR_OWNER_MERGES",
                "a change of the core is merged by the owner and has a preview of its own",
            ));
        }
        self.go(|tx, level| rollout::shadow_in(ledger, tx, id, pilot_project_id, level))
    }

    /// Some new sessions of the pilot project get the new version.
    pub fn canary(&self) -> Result<(), KernelError> {
        let ledger = &self.app.ledger;
        let id = &self.candidate.candidate_id;
        if matches!(self.status(), Status::Canary | Status::Promoted) {
            return Ok(());
        }
        self.check_asked()?;
        let rules = gate::rules()?.watch;
        if let (Status::Shadow, Some(way)) = (self.status(), &self.way) {
            let watched = rollout::story(ledger, id)?.watched;
            if watched.errors > 0 {
                let reason = "the new version could not choose where the old one could";
                return self.write(|tx| rollout::take_back_in(ledger, tx, id, reason));
            }
            let has_shown = watched.sessions >= rules.shadow_sessions;
            if self.chooses() && !has_shown {
                return self.wait(way.shadow_at.as_deref(), rules.shadow_days);
            }
        }
        self.go(|tx, _| rollout::canary_in(ledger, tx, id, &rules))
    }

    fn chooses(&self) -> bool {
        CHOOSES.contains(&self.candidate.artifact_type.as_str())
    }

    /// Too few sessions up to now. After so many days nobody waits any longer.
    fn wait(&self, since: Option<&str>, days: i64) -> Result<(), KernelError> {
        let ledger = &self.app.ledger;
        if !rollout::is_over(since, days, ledger.now_ms()) {
            return Ok(());
        }
        let reason = format!("too few sessions in {days} days");
        self.give_up(&reason)
    }

    fn give_up(&self, reason: &str) -> Result<(), KernelError> {
        let (ledger, id) = (&self.app.ledger, &self.candidate.candidate_id);
        self.write(|tx| rollout::give_up_in(ledger, tx, id, reason))
    }

    /// The new version becomes the live one, after a canary that ended well. A lesson only needs its yes.
    pub fn promote(&self) -> Result<(), KernelError> {
        let app = self.app;
        let (ledger, id) = (&app.ledger, &self.candidate.candidate_id);
        if self.status() == Status::Promoted {
            return Ok(());
        }
        self.check_asked()?;
        if self.status() == Status::Canary {
            let rules = gate::rules()?;
            let look = self.write(|tx| look_in(app, tx, id, rules))?;
            match look.verdict {
                Verdict::RollBack => return Ok(()),
                Verdict::Undecided => {
                    let since = self.way.as_ref().and_then(|way| way.canary_at.as_deref());
                    return self.wait(since, rules.watch.days);
                }
                Verdict::Keep => {}
            }
        }
        let items = live_items(app)?;
        let mut may = false;
        self.go(|tx, level| {
            rollout::check_step(tx, id, Status::Promoted)?;
            if !self.is_lesson() {
                self.check_day(tx, level)?;
            }
            // Before the first change of all: whatever comes, there is a way back to here.
            if goods::newest_on(tx)?.is_none() {
                goods::keep_in(ledger, tx, goods::Why::First, &items, None)?;
            }
            may = true;
            Ok(())
        })?;
        if may {
            crate::fault::point("kernel.promote.before_switch");
            let (part, version) = (
                &self.candidate.artifact_id,
                &self.candidate.candidate_sha256,
            );
            if let Err(error) = app.store.artifacts.promote_for(part, version, Some(id)) {
                // The ledger is asked once more when the switch begins. When it was the one that said no, its answer is the better one.
                ledger.read(|connection| rollout::check_step(connection, id, Status::Promoted))?;
                return Err(error.into());
            }
            crate::fault::point("kernel.promote.after_switch");
        }
        Ok(())
    }

    /// Takes one step when everything still holds, and gives the change up when the world has moved on.
    fn go(
        &self,
        step: impl FnOnce(&Transaction<'_>, i64) -> harness_ledger::Result<()>,
    ) -> Result<(), KernelError> {
        match self.check()? {
            Checked::TooLate(reason) => self.give_up(reason),
            Checked::Yes(level) => self.write(|tx| step(tx, i64::from(level))),
        }
    }

    /// Everything that a step stands on, but what the ledger itself looks at (`rollout::check_step`).
    fn check(&self) -> Result<Checked, KernelError> {
        let app = self.app;
        let (ledger, candidate) = (&app.ledger, &self.candidate);
        let is_automatic = self.is_automatic()? && !self.is_lesson();
        app.guards.kill_switch.allows(part_of(candidate))?;
        if is_automatic {
            app.guards.auto_promote.allows()?;
            app.guards.allow_background(ledger, Work::Trials)?;
        }
        let rules = gate::rules()?;
        let said = kept::latest(ledger, &candidate.candidate_id)?;
        if !self.is_lesson()
            && said.is_some_and(|said| said["policy_sha256"] != rules.sha256.as_str())
        {
            return Ok(Checked::TooLate("the rules of the gate are others now"));
        }
        let artifacts = &app.store.artifacts;
        let live = artifacts.current(&candidate.artifact_id)?;
        if live != candidate.baseline_sha256 {
            return Ok(Checked::TooLate(
                "another version has become the live one meanwhile",
            ));
        }
        let version = Some(candidate.candidate_sha256.as_str());
        match artifacts.check_change(&candidate.artifact_id, version) {
            Ok(_) => {}
            Err(error) if is_broken(error.code()) => {
                return Ok(Checked::TooLate("the new version is not whole any more"));
            }
            Err(error) => return Err(error.into()),
        }
        self.check_yes()?;
        let authors = proposals::get(ledger, &candidate.candidate_id)?.authors;
        let needed = if self.is_lesson() {
            0
        } else {
            needed_level(candidate.trust_ring)
        };
        let level = self.write(|tx| {
            if !self.is_lesson() {
                check_brake(tx)?;
            }
            if goods::open_restore_on(tx)?.is_some() {
                let what = "the way back to the last good state is not at its end";
                return Err(LedgerError::ReconcileRequired(what.into()));
            }
            if is_automatic && goods::due_on(tx, &when(rules), ledger.now_ms())?.is_some() {
                return Err(refused(
                    -32002,
                    "ERR_DRIFT_CHECK_DUE",
                    "the live versions are first compared with the last good state",
                ));
            }
            lowest_in(tx, &authors, needed, ledger.now_ms())
        })?;
        Ok(Checked::Yes(level))
    }

    /// A yes in the ledger counts only with the mark of this kernel, for this version and this word of the gate.
    fn check_yes(&self) -> Result<(), KernelError> {
        let Some(way) = &self.way else {
            return Ok(());
        };
        if way.decided_by != DecidedBy::Owner {
            return Ok(());
        }
        let ledger = &self.app.ledger;
        let id = &self.candidate.candidate_id;
        let Some((at, mark)) = rollout::yes(ledger, id)? else {
            // The ledger refuses the step.
            return Ok(());
        };
        let yes = rollout::yes_of(&self.candidate, way.decision_sha256.as_deref(), &at);
        if self.app.trust.approvals()?.is_marked_change(&yes, &mark)? {
            return Ok(());
        }
        Err(KernelError::new(
            -32001,
            "ERR_APPROVAL_TAMPERED",
            "the yes of the owner was changed outside of this program",
        ))
    }

    /// A day has room for so many changes, fewer for models that may do only small ones (J4).
    fn check_day(&self, tx: &Transaction<'_>, level: i64) -> harness_ledger::Result<()> {
        let ledger = &self.app.ledger;
        let most = Policy::built_in().map_or(0, |policy| match level {
            2 => policy.daily.level_2,
            1 => policy.daily.level_1,
            _ => 0,
        });
        let today = brake::promoted_since(tx, level, &rollout::days_ago(ledger, 1))?;
        if today < most {
            return Ok(());
        }
        Err(refused(
            -32004,
            "ERR_DAILY_LIMIT",
            format!(
                "{today} changes by models of level {level} came into use in the last 24 hours, and {most} is the most"
            ),
        ))
    }

    /// Takes a change back. No switch is asked: going back makes the harness older and never newer. The later changes of the same part
    /// stand on this one, so they go with it, and only when the caller has said so.
    pub fn roll_back(&self, reason: &str, with_later: bool) -> Result<(), KernelError> {
        let app = self.app;
        let (ledger, id) = (&app.ledger, &self.candidate.candidate_id);
        match self.status() {
            Status::RolledBack | Status::Rejected => return Ok(()),
            Status::Promoted => {}
            Status::Undecided => return Err(self.wrong_step("rolled_back")),
            _ => return self.write(|tx| rollout::take_back_in(ledger, tx, id, reason)),
        }
        let story = rollout::story(ledger, id)?;
        if !story.later.is_empty() && !with_later {
            return Err(KernelError::new(
                -32002,
                "ERR_LATER_CHANGES",
                crate::errors::short(&format!(
                    "these changes came after it and go with it: {}",
                    story.later.join(", ")
                )),
            ));
        }
        let part = &self.candidate.artifact_id;
        let before = story.before_sha256.as_deref();
        // A file that a person has edited stays, and nothing is written down.
        app.store.artifacts.check_change(part, before)?;
        self.write(|tx| {
            for later in &story.later {
                let why = format!("taken back together with {id}");
                rollout::intend_undo_in(tx, later, &why, Some(id))?;
            }
            rollout::intend_undo_in(tx, id, reason, None)
        })?;
        crate::fault::point("kernel.roll_back.before_switch");
        match before {
            Some(version) => app.store.artifacts.rollback(part, version).map(drop)?,
            None => app.store.artifacts.withdraw(part).map(drop)?,
        }
        Ok(())
    }
}

/// The level that every author of a change of this ring needs.
#[must_use]
pub const fn needed_level(ring: TrustRing) -> u8 {
    match ring {
        TrustRing::Ring1 => 2,
        TrustRing::Ring2a | TrustRing::Ring2b => 1,
    }
}

const fn is_broken(code: ErrorCode) -> bool {
    matches!(
        code,
        ErrorCode::NotFound | ErrorCode::ArtifactCorrupt | ErrorCode::ManifestMismatch
    )
}

pub const fn when(rules: &Rules) -> goods::When {
    goods::When {
        promotions: rules.drift.promotions,
        days: rules.drift.days,
        most_lost: rules.drift.most_lost,
    }
}

/// Looks at the sessions of a canary, keeps what they show, and takes the change back when they speak against it.
pub fn look_in(
    app: &App,
    tx: &Transaction<'_>,
    candidate_id: &str,
    rules: &Rules,
) -> harness_ledger::Result<Look> {
    let look = rollout::look_on(tx, candidate_id, &rules.watch)?;
    rollout::keep_look_in(tx, candidate_id, &look)?;
    if look.verdict == Verdict::RollBack {
        let codes = look.triggers.iter().map(|one| one.code.as_str());
        let codes: Vec<&str> = look
            .safety
            .iter()
            .map(String::as_str)
            .chain(codes)
            .collect();
        let reason = format!("the sessions with it were worse: {}", codes.join(", "));
        rollout::take_back_in(&app.ledger, tx, candidate_id, &reason)?;
    }
    Ok(look)
}

/// What a change waits for, for whoever shows it.
#[must_use]
pub fn waits_for(story: &Story, artifact_type: &str, rules: &Rules) -> Option<&'static str> {
    let look = story.way.as_ref().and_then(|way| way.look.as_ref());
    match story.status {
        Status::AwaitingApproval => Some("owner"),
        Status::Shadow
            if CHOOSES.contains(&artifact_type)
                && story.watched.sessions < rules.watch.shadow_sessions =>
        {
            Some("choices")
        }
        Status::Canary if look.is_none_or(|look| look.verdict == Verdict::Undecided) => {
            Some("sessions")
        }
        _ => None,
    }
}
