//! The steps of an accepted change into use and back (plan §10.1 steps 8 to 11, §10.4, Appendix J4). Before each one everything that it
//! stands on is looked at again: the switches of the owner, the seal, the brake, the levels of the models, the word of the gate, the yes of
//! the owner, the live files. Whoever asks names a change, and cannot send a number, a verdict or an approval.
//!
//! What has only to wait is refused with its reason, and the change stays where it is. When the world has moved on, so that the trial says
//! nothing any more, the change is given up and may come again. What the sessions or the owner say against it takes it back.

use crate::ability::{Policy, lowest_in};
use crate::app::App;
use crate::core_base::{self, Stands};
use crate::errors::KernelError;
use crate::gate::{self, Rules};
use crate::left;
use crate::word;
use harness_guards::away::Work;
use harness_guards::killswitch::Part;
use harness_ledger::evolution::accounts;
use harness_ledger::evolution::brake;
use harness_ledger::evolution::canary::Verdict;
use harness_ledger::evolution::candidates::{
    self, CandidateRecord, CandidateStatus as Status, Mode, TrustRing,
};
use harness_ledger::evolution::gate as kept;
use harness_ledger::evolution::goods::{self, Items};
use harness_ledger::evolution::proposals::{self, Proposal};
use harness_ledger::evolution::rollout::{self, DecidedBy, Rollout, Story, Yes};
use harness_ledger::{Connection, LedgerError, Space, Transaction, journal};
use harness_store::ErrorCode;

/// A change of one of these kinds decides between things, so a shadow can show what it would choose. For the others a shadow has nothing
/// to show, and it is over as soon as it has begun.
const CHOOSES: [&str; 3] = ["context_policy", "routing_policy", "skill"];
/// So many of the versions that were live before are compared with a new change.
const MOST_BEFORE: u32 = 100;
/// The base of a change of the core is not there any more.
const MOVED_ON: &str = "the code that this change starts from is another one now";
/// Why nobody waits any longer for the sessions.
const TOO_FEW: &str = "too few sessions";
const NO_CLEAR_ANSWER: &str = "the sessions gave no clear answer";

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

pub fn refused(rpc: i32, code: &'static str, message: impl Into<String>) -> LedgerError {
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
pub fn may_serve(app: &App, tx: &Transaction<'_>, proposal: &Proposal) -> bool {
    let candidate = &proposal.candidate;
    let is_let_on = || -> harness_ledger::Result<()> {
        check_brake(tx)?;
        let needed = needed_level(candidate.trust_ring);
        lowest_in(tx, &proposal.authors, needed, app.ledger.now_ms()).map(drop)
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

/// The keys of the contents that a part has had before. To read them takes long, so nobody waits for the ledger meanwhile: a version that is
/// live later can only be the one that the change starts from, and that is asked again (`proposed::starts_from_live`).
pub fn keys_before(app: &App, artifact_id: &str) -> Result<Vec<String>, KernelError> {
    let read =
        |connection: &Connection| journal::were_live_on(connection, artifact_id, MOST_BEFORE);
    let mut keys = Vec::new();
    for sha256 in app.ledger.read(read)? {
        match app.store.artifacts.change(artifact_id, None, &sha256) {
            Ok(before) => keys.push(before.key),
            // A version that somebody has removed from the store has nothing left to compare.
            Err(error) if error.code() == ErrorCode::NotFound => {}
            // One that is damaged could be the very same content, so nothing goes on until somebody has looked.
            Err(error) => return Err(error.into()),
        }
    }
    Ok(keys)
}

/// A change that brings back what was live before runs in a circle (J4). Who wants that version takes the later changes back.
pub fn check_circle(before: &[String], key: &str) -> harness_ledger::Result<()> {
    if before.iter().any(|one| one == key) {
        return Err(refused(
            -32002,
            "ERR_CHANGE_KNOWN",
            "this content was live before; take the later changes back to have it again",
        ));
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

/// The same for whoever goes on without the parts of which nobody can say what is live. These are named beside the others.
pub fn readable_items(app: &App) -> Result<(Items, Vec<String>), KernelError> {
    let artifacts = &app.store.artifacts;
    let (mut items, mut unreadable) = (Items::new(), Vec::new());
    for id in artifacts.list()? {
        match artifacts.current(&id) {
            Ok(Some(sha256)) => drop(items.insert(id, sha256)),
            Ok(None) => {}
            Err(_) => unreadable.push(id),
        }
    }
    Ok((items, unreadable))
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
        self.candidate.is_lesson()
    }

    #[must_use]
    pub const fn candidate(&self) -> &CandidateRecord {
        &self.candidate
    }

    /// A question to the owner can be asked about it now, and its answer can count: it waits for the owner, it is no change of the core, the
    /// word of the gate has the mark of this kernel, and it still starts from the live version.
    pub fn check_question(&self) -> Result<(), KernelError> {
        if self.status() != Status::AwaitingApproval {
            return Err(wrong_step(self.status(), "approved").into());
        }
        if self.candidate.trust_ring == TrustRing::Ring1 {
            return Err(owner_merges(NOT_FROM_A_DEVICE));
        }
        self.check_word()?;
        // The ring above is what a row says. The word of the gate has the mark of this kernel, and it says who decides too.
        let said = kept::latest(&self.app.ledger, &self.candidate.candidate_id)?;
        if said.is_none_or(|said| said["decides"] != "owner") {
            return Err(owner_merges(NOT_FROM_A_DEVICE));
        }
        let live = self
            .app
            .store
            .artifacts
            .current(&self.candidate.artifact_id)?;
        if live != self.candidate.baseline_sha256 {
            return Err(LedgerError::StaleBase.into());
        }
        Ok(())
    }

    /// The word of the gate on which it waits, by its digest.
    #[must_use]
    pub fn decision_sha256(&self) -> Option<&str> {
        self.way.as_ref()?.decision_sha256.as_deref()
    }

    /// The moment and the mark of a yes of the owner to this change, for whoever writes it down (`rollout::approve_in`).
    pub fn mark_yes(&self) -> Result<(String, String), KernelError> {
        self.check_switch()?;
        let at = self.app.ledger.now();
        let yes = rollout::yes_of(&self.candidate, self.decision_sha256(), &at);
        let mark = self.app.trust.approvals()?.mark_change(&yes)?;
        Ok((at, mark))
    }

    fn check_switch(&self) -> Result<(), KernelError> {
        let part = part_of(&self.candidate);
        Ok(self.app.guards.kill_switch.allows(part)?)
    }

    fn write<T>(
        &self,
        work: impl FnOnce(&Transaction<'_>) -> harness_ledger::Result<T>,
    ) -> Result<T, KernelError> {
        Ok(self.app.ledger.write(work)?)
    }

    /// The end of a change. A harmful version must not stay because the disk is full.
    fn end(
        &self,
        work: impl FnOnce(&Transaction<'_>) -> harness_ledger::Result<()>,
    ) -> Result<(), KernelError> {
        Ok(self.app.ledger.write_with(Space::Reserve, work)?)
    }

    /// Nobody decides about it but the gate and the sessions. The gate has to have said so: a row of the ledger alone makes nothing automatic.
    /// A change that the owner was asked about stays with them, whatever the gate says.
    fn is_automatic(&self) -> Result<bool, KernelError> {
        if self.is_lesson() {
            return Ok(false);
        }
        let read = |connection: &Connection| rollout::who_decides(connection, &self.candidate);
        let of_the_gate = self.app.ledger.read(read)?;
        let of_the_row = self.way.as_ref().map(|way| way.decided_by);
        Ok(
            of_the_gate == DecidedBy::Automatic
                && of_the_row.is_none_or(|said| said == of_the_gate),
        )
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

    /// The yes of the owner to exactly this version. An owner decides after they have read it, so they name it.
    pub fn approve(&self, seen_sha256: &str) -> Result<(), KernelError> {
        if seen_sha256 != self.candidate.candidate_sha256 {
            return Err(LedgerError::StaleBase.into());
        }
        match self.status() {
            Status::Approved | Status::Shadow | Status::Canary | Status::Promoted => return Ok(()),
            Status::Evaluating | Status::Staged | Status::AwaitingApproval => {}
            Status::Rejected | Status::RolledBack | Status::Undecided => {
                return Err(wrong_step(self.status(), "approved").into());
            }
        }
        self.check_switch()?;
        self.check_word()?;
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
            Status::Evaluating | Status::AwaitingApproval | Status::Approved
                if self.has_moved_on()? =>
            {
                return self.give_up(MOVED_ON);
            }
            Status::AwaitingApproval => return Ok(()),
            Status::Evaluating if !self.is_automatic()? => {
                self.check_word()?;
                let authors = proposals::get(ledger, id)?.authors;
                return self.write(|tx| {
                    let level = lowest_in(tx, &authors, 0, ledger.now_ms())?;
                    rollout::ask_owner_in(ledger, tx, id, i64::from(level))
                });
            }
            _ => {}
        }
        if self.candidate.trust_ring == TrustRing::Ring1 {
            return self.merged();
        }
        self.go(|tx, level| rollout::shadow_in(ledger, tx, id, pilot_project_id, level))
    }

    /// Somebody has changed the code of the core that this change starts from, and has not merged the change. Of every other change the live
    /// version says the same (`check`).
    fn has_moved_on(&self) -> Result<bool, KernelError> {
        Ok(self.candidate.trust_ring == TrustRing::Ring1
            && core_base::stands(self.app, &self.candidate)? == Some(Stands::Neither))
    }

    /// A change of the core is in use as soon as its person has merged it. The kernel looks for its files in the checkout out of which it runs,
    /// and never puts them there.
    fn merged(&self) -> Result<(), KernelError> {
        self.check_word()?;
        self.check_yes()?;
        if core_base::stands(self.app, &self.candidate)? != Some(Stands::New) {
            return Err(owner_merges("the owner merges a change of the core"));
        }
        let (ledger, id) = (&self.app.ledger, &self.candidate.candidate_id);
        self.write(|tx| rollout::merged_in(ledger, tx, id))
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
                return self.end(|tx| rollout::take_back_in(ledger, tx, id, reason));
            }
            let has_shown = watched.sessions >= rules.shadow_sessions;
            if self.chooses() && !has_shown {
                return self.wait(way.shadow_at.as_deref(), rules.shadow_days, TOO_FEW);
            }
        }
        self.go(|tx, _| rollout::canary_in(ledger, tx, id, &rules))
    }

    fn chooses(&self) -> bool {
        CHOOSES.contains(&self.candidate.artifact_type.as_str())
    }

    /// The sessions have said nothing clear up to now. After so many days nobody waits any longer, and `what` is written down.
    fn wait(&self, since: Option<&str>, days: i64, what: &str) -> Result<(), KernelError> {
        let ledger = &self.app.ledger;
        if !rollout::is_over(since, days, ledger.now_ms()) {
            return Ok(());
        }
        let reason = format!("{what} in {days} days");
        self.give_up(&reason)
    }

    fn give_up(&self, reason: &str) -> Result<(), KernelError> {
        let (ledger, id) = (&self.app.ledger, &self.candidate.candidate_id);
        self.end(|tx| rollout::give_up_in(ledger, tx, id, reason))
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
            let look = ledger.write_with(Space::Reserve, |tx| {
                rollout::look_in(ledger, tx, id, &rules.watch)
            })?;
            match look.verdict {
                Verdict::RollBack => return Ok(()),
                Verdict::Undecided => {
                    let since = self.way.as_ref().and_then(|way| way.canary_at.as_deref());
                    let is_enough =
                        look.old.sessions.min(look.new.sessions) >= rules.watch.sessions;
                    let what = if is_enough { NO_CLEAR_ANSWER } else { TOO_FEW };
                    return self.wait(since, rules.watch.days, what);
                }
                Verdict::Keep => {}
            }
        }
        let items = live_items(app)?;
        let mut may = false;
        self.go(|tx, level| {
            rollout::check_step(tx, id, Status::Promoted)?;
            // The level of this moment, by which the changes of a day are counted.
            rollout::keep_level_in(tx, id, level)?;
            if !self.is_lesson() {
                self.check_day(tx, level)?;
            }
            // Its canary has shown what it saves.
            accounts::record_in(ledger, tx)?;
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
        self.check_word()?;
        let is_automatic = self.is_automatic()?;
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
        // The live version says nothing about the world while a switch of the part is not at its end.
        left::check_none(app, &candidate.artifact_id)?;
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

    /// The gate never sees a lesson, so a word about one is not asked for.
    fn check_word(&self) -> Result<(), KernelError> {
        if self.is_lesson() {
            return Ok(());
        }
        word::check(self.app, &self.candidate.candidate_id)
    }

    /// A yes in the ledger counts only with the mark of this kernel, for this version and this word of the gate.
    fn check_yes(&self) -> Result<(), KernelError> {
        let Some(way) = &self.way else {
            return Ok(());
        };
        if self.is_automatic()? {
            return Ok(());
        }
        let tampered = |what| Err(KernelError::new(-32001, "ERR_APPROVAL_TAMPERED", what));
        if way.decided_by == DecidedBy::Automatic {
            return tampered(
                "the gate has given this change to the owner, and the ledger says something else",
            );
        }
        let changed = "the yes of the owner was changed outside of this program";
        match rollout::yes(&self.app.ledger, &self.candidate.candidate_id)? {
            // The ledger refuses the step.
            Yes::None => Ok(()),
            Yes::Halved => tampered(changed),
            Yes::Marked(at, mark) => {
                let yes = rollout::yes_of(&self.candidate, way.decision_sha256.as_deref(), &at);
                if self.app.trust.approvals()?.is_marked_change(&yes, &mark)? {
                    return Ok(());
                }
                tampered(changed)
            }
        }
    }

    /// A day has room for so many changes, whoever wrote them, and for fewer by models that may do only small ones (J4).
    fn check_day(&self, tx: &Transaction<'_>, level: i64) -> harness_ledger::Result<()> {
        let today = brake::promoted_since(tx, &rollout::days_ago(&self.app.ledger, 1))?;
        // Rules that do not read let nothing on.
        let (all, small) = Policy::built_in().map_or((0, 0), |policy| {
            (policy.daily.level_2, policy.daily.level_1)
        });
        let full = if today.all >= all {
            format!(
                "{} changes came into use in the last 24 hours, and {all} is the most",
                today.all
            )
        } else if level <= 1 && today.of_level_1 >= small {
            format!(
                "{} changes by models of level 1 came into use in the last 24 hours, and {small} is the most",
                today.of_level_1
            )
        } else {
            return Ok(());
        };
        Err(refused(-32004, "ERR_DAILY_LIMIT", full))
    }
}

/// How somebody takes a change back.
#[derive(Clone, Copy)]
pub struct Undo<'a> {
    pub reason: &'a str,
    /// The later changes of the same part go too.
    pub with_later: bool,
    /// The owner lets the files go that somebody has edited since. It is their digest, or `None` inside when they were deleted.
    pub edited: Option<Option<&'a str>>,
}

/// Takes a change back. No switch is asked: going back makes the harness older and never newer. The later changes of the same part stand on
/// this one, so they go with it, and only when the caller has said so. It works from what the ledger knows in plain columns, because a record
/// that does not read any more is one more reason to take a change back. It works on a full disk. The caller holds `App::store_acts`.
pub fn roll_back(app: &App, id: &str, undo: Undo<'_>) -> Result<(), KernelError> {
    let Undo {
        reason, with_later, ..
    } = undo;
    let ledger = &app.ledger;
    let story = rollout::story(ledger, id)?;
    match story.status {
        Status::RolledBack | Status::Rejected => return Ok(()),
        Status::Promoted => {}
        Status::Undecided => return Err(wrong_step(story.status, "rolled_back").into()),
        // Its person has merged it, and no step has seen that yet.
        _ if is_merged(app, id) => return Err(owner_merges(IN_THE_CODE)),
        _ => {
            let take_back = |tx: &Transaction<'_>| rollout::take_back_in(ledger, tx, id, reason);
            return Ok(ledger.write_with(Space::Reserve, take_back)?);
        }
    }
    let candidate = ledger.read(|connection| candidates::columns_on(connection, id))?;
    if candidate.is_some_and(|one| one.trust_ring == Some(TrustRing::Ring1)) {
        return unmerge(app, id, reason);
    }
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
    let (part, before) = (&story.artifact_id, story.before_sha256.as_deref());
    // A switch that was cut off leads nowhere any more. It can have been the way back of this very change.
    if left::give_up(app, part)? {
        return roll_back(app, id, undo);
    }
    proposals::check_reason(reason)?;
    let live = live_before(app, part, before, undo.edited)?;
    ledger.write_with(Space::Reserve, |tx| {
        for later in &story.later {
            let why = format!("taken back together with {id}");
            rollout::intend_undo_in(tx, later, &why, before, Some(id))?;
        }
        rollout::intend_undo_in(tx, id, reason, before, None)
    })?;
    crate::fault::point("kernel.roll_back.before_switch");
    if live.as_deref() == before {
        return Ok(journal::follow(ledger, part, before, gate::watch())?);
    }
    match before {
        Some(version) => app.store.artifacts.rollback(part, version).map(drop)?,
        None => app.store.artifacts.withdraw(part).map(drop)?,
    }
    Ok(())
}

/// A person has merged this change, so a person takes it out of the code. Then the record says so too.
fn unmerge(app: &App, id: &str, reason: &str) -> Result<(), KernelError> {
    let ledger = &app.ledger;
    match core_base::stands(app, &candidates::get(ledger, id)?)? {
        Some(Stands::Old) => {}
        Some(Stands::New) => return Err(owner_merges(IN_THE_CODE)),
        _ => return Err(owner_merges(MOVED_SINCE)),
    }
    Ok(ledger.write_with(Space::Reserve, |tx| {
        rollout::unmerged_in(ledger, tx, id, reason)
    })?)
}

/// Whether a change of the core stands in the code. When nobody can say it, nothing keeps the change from going back.
fn is_merged(app: &App, id: &str) -> bool {
    let change = candidates::get(&app.ledger, id);
    change.is_ok_and(|change| matches!(core_base::stands(app, &change), Ok(Some(Stands::New))))
}

const IN_THE_CODE: &str = "this change is in the code; take it out there first, with `git revert`";
const MOVED_SINCE: &str =
    "the code has moved on since this change, so nobody can say whether it is still in it";
/// A device is asked about a change of the core in no form.
const NOT_FROM_A_DEVICE: &str =
    "a change of the core is merged by the owner and has a preview of its own";

fn owner_merges(message: &'static str) -> KernelError {
    KernelError::new(-32005, "ERR_OWNER_MERGES", message)
}

/// The live version, when nothing speaks against a switch to `before`. A file that a person has edited stays, and nothing is written down.
/// Only when the owner has seen these very files and lets them go, the store puts a copy of them aside and writes the live version anew.
fn live_before(
    app: &App,
    part: &str,
    before: Option<&str>,
    edited: Option<Option<&str>>,
) -> Result<Option<String>, KernelError> {
    let store = &app.store.artifacts;
    let drifted = match store.check_change(part, before) {
        Err(error) if error.code() == ErrorCode::HumanDriftDetected => error,
        done => return Ok(done?),
    };
    let Some(seen) = edited else {
        return Err(drifted.into());
    };
    if store.check_drift(part)?.live.as_deref() != seen {
        return Err(KernelError::new(
            -32002,
            "ERR_HUMAN_DRIFT_DETECTED",
            "the files were edited once more, so look at them again",
        ));
    }
    store.force_overwrite_drift(part)?;
    crate::fault::point("kernel.roll_back.after_overwrite");
    Ok(store.check_change(part, before)?)
}

/// Which change a device of the owner may take back: one that somebody has let in, or that waits for the owner. A change of the core goes back at
/// the computer, where its bundle and its tests are. So does one that is still tried out, and a lesson that waits for its yes: `promotion.reject`
/// keeps them from a device, and this is no way around it.
pub fn check_device_undoes(app: &App, id: &str) -> Result<(), KernelError> {
    let read = |connection: &Connection| candidates::columns_on(connection, id);
    let found = app.ledger.read(read)?;
    let found = found.ok_or_else(|| LedgerError::NotFound(format!("candidate {id}")))?;
    // A ring that does not read could be the core.
    if !matches!(
        found.trust_ring,
        Some(TrustRing::Ring2a | TrustRing::Ring2b)
    ) {
        return Err(owner_merges(NOT_FROM_A_DEVICE));
    }
    if matches!(found.status, Status::Staged | Status::Evaluating) {
        return Err(wrong_step(found.status, "rolled_back").into());
    }
    Ok(())
}

pub fn wrong_step(from: Status, to: &str) -> LedgerError {
    let from = serde_json::to_value(from).unwrap_or_default();
    LedgerError::InvalidTransition {
        from: from.as_str().unwrap_or_default().to_owned(),
        to: to.to_owned(),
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

/// What a change waits for, for whoever shows it.
#[must_use]
pub fn waits_for(story: &Story, rules: &Rules) -> Option<&'static str> {
    let look = story.way.as_ref().and_then(|way| way.look.as_ref());
    match story.status {
        Status::AwaitingApproval => Some("owner"),
        Status::Shadow
            if CHOOSES.contains(&story.artifact_type.as_str())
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
