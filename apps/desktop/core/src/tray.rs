//! What the menu bar says, read from the server, and which of its acts ask first. What nobody knows is unknown, and unknown is never on.
use crate::language::Language;
use crate::session::CallError;
use harness_protocol::brand::COMMAND;
use serde_json::Value;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Switch {
    On,
    Off,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct State {
    /// Whether new parts may be tried.
    pub growth: Switch,
    /// Whether changes of the parts that are there may be tried.
    pub evolution: Switch,
    pub away: Switch,
    /// How many questions wait for the person.
    pub questions: Option<usize>,
}

impl State {
    pub const UNKNOWN: State = State {
        growth: Switch::Unknown,
        evolution: Switch::Unknown,
        away: Switch::Unknown,
        questions: None,
    };
}

/// What a person can do from the menu bar. `true` turns it on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Act {
    Growth(bool),
    Evolution(bool),
    Away(bool),
    Notify(bool),
}

fn switch(answer: &Value, name: &str) -> Switch {
    match answer.get(name) {
        Some(Value::Bool(true)) => Switch::On,
        Some(Value::Bool(false)) => Switch::Off,
        _ => Switch::Unknown,
    }
}

/// The answer of `GET /killswitch`: new parts, then changes. A server that finds its own file damaged knows neither.
pub fn read_switches(answer: &Value) -> (Switch, Switch) {
    let found = (
        switch(answer, "growth_enabled"),
        switch(answer, "evolution_enabled"),
    );
    // With a fault, as in a new home where nobody has chosen yet, the kernel holds both off. It can never say "on" then.
    match (answer.get("fault"), found) {
        (None | Some(Value::Null), _) | (Some(_), (Switch::Off, Switch::Off)) => found,
        _ => (Switch::Unknown, Switch::Unknown),
    }
}

/// The answer of `GET /away`.
pub fn read_away(answer: &Value) -> Switch {
    switch(answer, "is_on")
}

/// What is turned on asks first, because it lets something work that did not. Turning off goes at once.
pub fn asks_first(act: Act) -> bool {
    matches!(
        act,
        Act::Growth(true) | Act::Evolution(true) | Act::Away(true) | Act::Notify(true)
    )
}

/// One line of the menu. Without an act it only says something.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Line {
    pub text: String,
    pub is_on: bool,
    pub act: Option<Act>,
}

/// The lines between "open" and "quit". An act is the other way of what is known. What nobody knows can only be turned off.
pub fn lines(state: &State, tells: bool, language: Language) -> Vec<Line> {
    let is_greek = language == Language::El;
    let say = |en: &str, el: &str| {
        if is_greek {
            el.to_string()
        } else {
            en.to_string()
        }
    };
    let waiting = match state.questions {
        None => say("Open questions: unknown", "Ανοιχτές ερωτήσεις: άγνωστο"),
        Some(0) => say("No open questions", "Καμία ανοιχτή ερώτηση"),
        Some(count) => format!("{}: {count}", say("Open questions", "Ανοιχτές ερωτήσεις")),
    };
    let line = |name: String, found: Switch, act: fn(bool) -> Act| Line {
        text: format!("{name}: {}", word(found, language)),
        is_on: found == Switch::On,
        act: Some(act(found == Switch::Off)),
    };
    let told = if tells { Switch::On } else { Switch::Off };
    vec![
        Line {
            text: waiting,
            is_on: false,
            act: None,
        },
        line(
            say("Tries new parts", "Δοκιμάζει νέα μέρη"),
            state.growth,
            Act::Growth,
        ),
        line(
            say(
                "Tries changes of its parts",
                "Δοκιμάζει αλλαγές στα μέρη του",
            ),
            state.evolution,
            Act::Evolution,
        ),
        line(say("Away mode", "Λείπω"), state.away, Act::Away),
        line(say("Notifications", "Ειδοποιήσεις"), told, Act::Notify),
    ]
}

pub fn word(found: Switch, language: Language) -> &'static str {
    match (found, language) {
        (Switch::On, Language::En) => "on",
        (Switch::Off, Language::En) => "off",
        (Switch::Unknown, Language::En) => "unknown",
        (Switch::On, Language::El) => "ναι",
        (Switch::Off, Language::El) => "όχι",
        (Switch::Unknown, Language::El) => "άγνωστο",
    }
}

/// So long away mode lasts when it is turned on here. The page can say another time.
pub const AWAY_HOURS: u64 = 8;

/// What the person is asked before something is turned on.
pub fn question(act: Act, language: Language) -> String {
    let (en, el) = match act {
        Act::Growth(_) => (
            "Let it try new parts? What it finds waits for your yes before it is used.".to_string(),
            "Να δοκιμάζει νέα μέρη; Ό,τι βρει περιμένει το ναι σου πριν χρησιμοποιηθεί.".to_string(),
        ),
        Act::Evolution(_) => (
            "Let it try changes of its own parts? A change waits for your yes before it is used.".to_string(),
            "Να δοκιμάζει αλλαγές στα μέρη του; Κάθε αλλαγή περιμένει το ναι σου πριν χρησιμοποιηθεί.".to_string(),
        ),
        Act::Away(_) => (
            format!(
                "Turn away mode on for {AWAY_HOURS} hours? Scheduled jobs go on, nothing that costs money is done, and the computer stays awake."
            ),
            format!(
                "Να ανοίξει το «λείπω» για {AWAY_HOURS} ώρες; Οι προγραμματισμένες εργασίες συνεχίζουν, τίποτα που κοστίζει χρήματα δεν γίνεται, και ο υπολογιστής μένει ξύπνιος."
            ),
        ),
        Act::Notify(_) => (
            "Show a notification when a question waits for you or a scheduled job has ended? It never says what is in them.".to_string(),
            "Να έρχεται ειδοποίηση όταν σε περιμένει ερώτηση ή τελειώσει προγραμματισμένη εργασία; Δεν λέει ποτέ τι γράφουν μέσα.".to_string(),
        ),
    };
    if language == Language::El { el } else { en }
}

/// What the person hears when an act of the menu bar has no good answer. Without an answer nobody knows whether it was done.
pub fn came_to(error: &CallError, language: Language) -> &'static str {
    let is_known = matches!(error, CallError::SignedOut | CallError::Refused { .. });
    match (is_known, language) {
        (true, Language::En) => "It was not done. The page says more.",
        (true, Language::El) => "Δεν έγινε. Η σελίδα λέει περισσότερα.",
        (false, Language::En) => {
            "Nobody knows whether it was done, because no answer came. The menu says what holds as soon as it knows."
        }
        (false, Language::El) => {
            "Κανείς δεν ξέρει αν έγινε, γιατί δεν ήρθε απάντηση. Το μενού θα πει τι ισχύει μόλις το μάθει."
        }
    }
}

/// What the person hears before the window quits: how many tasks go on without it. Nothing when none does.
pub fn goes_on(open: Option<usize>, language: Language) -> Option<String> {
    match (open, language) {
        (Some(0), _) => None,
        (None, Language::En) => Some(format!(
            "Nobody knows now whether a task goes on without the window. In a terminal, \"{COMMAND} history\" shows it."
        )),
        (None, Language::El) => Some(format!(
            "Κανείς δεν ξέρει τώρα αν κάποια δουλειά συνεχίζει χωρίς το παράθυρο. Στο τερματικό, η εντολή «{COMMAND} history» το δείχνει."
        )),
        (Some(1), Language::En) => Some(format!(
            "One task goes on without the window. In a terminal, \"{COMMAND} history\" shows it."
        )),
        (Some(1), Language::El) => Some(format!(
            "Μία δουλειά συνεχίζει χωρίς το παράθυρο. Στο τερματικό, η εντολή «{COMMAND} history» τη δείχνει."
        )),
        (Some(count), Language::En) => Some(format!(
            "{count} tasks go on without the window. In a terminal, \"{COMMAND} history\" shows them."
        )),
        (Some(count), Language::El) => Some(format!(
            "{count} δουλειές συνεχίζουν χωρίς το παράθυρο. Στο τερματικό, η εντολή «{COMMAND} history» τις δείχνει."
        )),
    }
}
