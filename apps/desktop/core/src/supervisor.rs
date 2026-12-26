//! Everything that the window does but drawing: it holds the child, the session of the menu bar and what is known. When the child ends,
//! nothing starts another one behind the back of the person; a new one begins only when they open the window again.
use crate::address::Origin;
use crate::child::{ChildError, Ending, Launch, Web};
use crate::notify::{Notice, Watch};
use crate::session::{CallError, Session};
use crate::tray::{AWAY_HOURS, Act, State, read_away, read_switches};
use serde_json::{Value, json};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const CODE_WAIT: Duration = Duration::from_secs(10);
/// A new code makes the one before it worth nothing. So the menu bar asks for none while the page may still be on its way in with its own.
const PAGE_SIGNS_IN: Duration = Duration::from_secs(20);
/// So long the goodbye waits for the number of the tasks that go on.
const GOODBYE: Duration = Duration::from_secs(3);
const JOBS: &str = "/runs?origin_id=cron_run&limit=100";
const OPEN_WORK: &str = "/runs?origin_id=user&open=true&limit=100";

pub struct Supervisor {
    web: Web,
    session: Option<Session>,
    watch: Watch,
    page_code_at: Option<Instant>,
    ending: Ending,
}

/// What one look has found.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Look {
    pub state: State,
    pub notices: Vec<Notice>,
    /// Whether the child still runs. Without it the page is dead, and only the person opens a new one.
    pub has_child: bool,
}

impl Supervisor {
    /// Starts the child and signs the menu bar in with the first code. The page gets a code of its own.
    pub fn start(launch: &Launch, timeout: Duration) -> Result<Supervisor, ChildError> {
        let web = Web::start(launch, timeout)?;
        let start = web.start_line();
        let session = start
            .code
            .as_deref()
            .and_then(|code| Session::sign_in(&start.origin, code).ok());
        Ok(Supervisor {
            web,
            session,
            watch: Watch::default(),
            page_code_at: None,
            ending: launch.ending.clone(),
        })
    }

    pub fn origin(&self) -> &Origin {
        &self.web.start_line().origin
    }

    /// The address that signs the page in, good for one use.
    pub fn page(&mut self) -> Result<String, ChildError> {
        let code = self.web.next_code(CODE_WAIT)?;
        self.page_code_at = Some(Instant::now());
        Ok(format!("{}#code={code}", self.origin().url()))
    }

    pub fn has_child(&mut self) -> bool {
        self.web.is_running()
    }

    /// Ends the child in the middle of its work, as a crash does.
    pub fn kill_child(&mut self) {
        // intentionally ignored: a child that has ended already is what this wants
        let _ = self.web.kill();
    }

    pub fn look(&mut self) -> Look {
        let mut look = Look {
            state: State::UNKNOWN,
            notices: Vec::new(),
            has_child: self.has_child(),
        };
        if !look.has_child {
            self.session = None;
            return look;
        }
        // A server that has no answer to the first question is not asked the others: each of them could wait as long.
        let Ok(switches) = self.get("/killswitch") else {
            return look;
        };
        (look.state.growth, look.state.evolution) = read_switches(&switches);
        if let Ok(away) = self.get("/away") {
            look.state.away = read_away(&away);
        }
        if let Ok(questions) = self.get("/approvals") {
            look.state.questions = questions["questions"].as_array().map(Vec::len);
            look.notices.extend(self.watch.questions(&questions));
        }
        if let Ok(jobs) = self.get(JOBS) {
            look.notices.extend(self.watch.jobs(&jobs));
        }
        look
    }

    /// Does what the person has chosen. What it is afterwards says the next look, and not this answer.
    pub fn act(&mut self, act: Act) -> Result<(), CallError> {
        let (method, path, wish) = match act {
            Act::Growth(on) => ("PUT", "/killswitch", json!({ "growth_enabled": on })),
            Act::Evolution(on) => ("PUT", "/killswitch", json!({ "evolution_enabled": on })),
            Act::Away(false) => ("POST", "/away", json!({ "enabled": false })),
            Act::Away(true) => ("POST", "/away", away_from(SystemTime::now())),
            // The window keeps this one itself.
            Act::Notify(_) => return Ok(()),
        };
        self.with_session(|session| session.change(method, path, &wish))
            .map(|_| ())
    }

    /// How many tasks of the person go on in the background, or `None` when nobody knows. It is asked for the goodbye, so it waits less.
    pub fn open_work(&mut self) -> Option<usize> {
        let found = self
            .with_session(|session| session.get_within(OPEN_WORK, GOODBYE))
            .ok()?;
        found["runs"].as_array().map(Vec::len)
    }

    /// Ends the page and its server. The kernel and the tasks in the background go on.
    pub fn quit(mut self) -> Option<std::process::ExitStatus> {
        self.web.end()
    }

    /// For the looks. After the person has quit there are no more.
    fn get(&mut self, path: &str) -> Result<Value, CallError> {
        if self.ending.has_begun() {
            return Err(CallError::Unreachable);
        }
        self.with_session(|session| session.get(path))
    }

    /// With the session that is there, or with a new one when it has ended: after twelve hours, or because the server ended all of them.
    fn with_session(
        &mut self,
        ask: impl Fn(&Session) -> Result<Value, CallError>,
    ) -> Result<Value, CallError> {
        if let Some(session) = &self.session {
            match ask(session) {
                Err(CallError::SignedOut) => self.session = None,
                answer => return answer,
            }
        }
        let is_page_on_its_way = self
            .page_code_at
            .is_some_and(|at| at.elapsed() < PAGE_SIGNS_IN);
        if is_page_on_its_way {
            return Err(CallError::SignedOut);
        }
        // Without a session nothing was asked for, so this is never the answer of which nobody knows what was done.
        let code = self
            .web
            .next_code(CODE_WAIT)
            .map_err(|_| CallError::SignedOut)?;
        let session = Session::sign_in(self.origin(), &code).map_err(|_| CallError::SignedOut)?;
        let answer = ask(&session);
        self.session = Some(session);
        answer
    }
}

/// Away for some hours: scheduled jobs go on, trials do not, and nothing that costs money is done. More than that is chosen on the page.
fn away_from(now: SystemTime) -> Value {
    let seconds = now.duration_since(UNIX_EPOCH).unwrap_or_default().as_secs();
    json!({
        "enabled": true,
        "until_utc": utc(seconds + AWAY_HOURS * 3600),
        "reason": "from the menu bar",
        "may_run": ["cron"],
        "max_cost_usd": 0,
    })
}

/// Seconds since 1970 as `2026-12-26T09:00:00Z`.
pub fn utc(seconds: u64) -> String {
    let (days, rest) = (seconds / 86_400, seconds % 86_400);
    // Years begin in March here, so that the day that some years have more is the last one (Howard Hinnant, `civil_from_days`).
    let shifted = days + 719_468;
    let era = shifted / 146_097;
    let day_of_era = shifted % 146_097;
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted_month = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * shifted_month + 2) / 5 + 1;
    let month = if shifted_month < 10 {
        shifted_month + 3
    } else {
        shifted_month - 9
    };
    let year = year_of_era + era * 400 + u64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        rest / 3600,
        rest % 3600 / 60,
        rest % 60
    )
}
