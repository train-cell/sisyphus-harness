//! Plays a provider: a real tokenizer file counts what a session sends, as the server behind a model does. The texts are pieces of our own
//! files, in three parts: the first is the prompt and the tools, which every request has, the second is what the calibration sees, and the
//! third is what nobody has seen. The joins of the two tokenizers were trained once on the texts of this repository.
//! stands in: the provider, because no test may ask a real one.
#![allow(dead_code)]

use harness_protocol::contracts_generated::tokenizer_generated::TextClass;
use harness_tokenizer::count::{Encoder, guess};
use harness_tokenizer::growth::{Correction, Count, Pair, weigh_body};
use serde_json::{Value, json};

pub const DAY: i64 = 86_400_000;

/// Numbers that look like chance and are the same in every run.
pub struct Dice(pub u64);

impl Dice {
    pub fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut mixed = self.0;
        mixed = (mixed ^ (mixed >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        mixed = (mixed ^ (mixed >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        mixed ^ (mixed >> 31)
    }

    pub fn below(&mut self, limit: usize) -> usize {
        (self.next() % limit.max(1) as u64) as usize
    }

    pub fn share(&mut self) -> f64 {
        self.below(1 << 20) as f64 / f64::from(1 << 20)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Kind {
    English,
    Greek,
    Code,
    Json,
}

const TEXTS: [(Kind, &str); 4] = [
    (Kind::English, include_str!("texts/english.txt")),
    (Kind::Greek, include_str!("texts/greek.txt")),
    (Kind::Code, include_str!("texts/code.txt")),
    (Kind::Json, include_str!("texts/json.txt")),
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Part {
    Always,
    Seen,
    Unseen,
}

pub fn texts(kind: Kind, part: Part) -> Vec<&'static str> {
    let all = TEXTS.iter().find(|(one, _)| *one == kind).unwrap().1;
    let third = part as usize;
    let of_part = |(at, _): &(usize, &str)| at % 3 == third;
    let blocks = all.split('\u{c}').map(|block| block.trim_matches('\n'));
    blocks
        .enumerate()
        .filter(of_part)
        .map(|(_, text)| text)
        .collect()
}

/// A byte-level BPE file with these joins, in their order. It cuts a text into words first, as GPT-2 does.
pub fn file_of(merges: &str) -> Value {
    let mut file = crate::common::tokenizer(&[]);
    let mut next = 258;
    let mut joins = Vec::new();
    for (left, right) in merges.lines().filter_map(|line| line.split_once(' ')) {
        let joined = format!("{left}{right}");
        if file["model"]["vocab"].get(&joined).is_none() {
            file["model"]["vocab"][&joined] = json!(next);
            next += 1;
        }
        joins.push(json!([left, right]));
    }
    file["model"]["merges"] = json!(joins);
    file["pre_tokenizer"]["use_regex"] = json!(true);
    file
}

/// The provider: it writes its marks around every message and counts all of it.
pub struct Provider(Encoder);

impl Provider {
    pub fn new(file: &Value) -> Self {
        Self(Encoder::read(file.to_string().as_bytes()).unwrap())
    }

    /// It was trained on English, Greek, code and JSON: 9000 joins.
    pub fn of_today() -> Self {
        Self::new(&file_of(include_str!("today.merges")))
    }

    /// An older and smaller one, trained on English and code. It has never seen Greek, so each Greek letter is two tokens.
    pub fn of_yesterday() -> Self {
        Self::new(&file_of(include_str!("yesterday.merges")))
    }

    pub fn tokens(&self, text: &str) -> u64 {
        self.0.count(text).unwrap().tokens
    }

    fn message(&self, role: &str, text: &str) -> u64 {
        self.tokens(&format!("<|start|>{role}\n{text}<|end|>\n"))
    }
}

/// What a session is about: how often a text of each kind comes.
pub type Mix = [(Kind, f64); 4];

pub const EVERYDAY: Mix = [
    (Kind::Code, 5.0),
    (Kind::Json, 1.5),
    (Kind::English, 1.0),
    (Kind::Greek, 2.0),
];

/// A session is about something: today there is much Greek in it, tomorrow none.
pub fn mix_of_a_day(dice: &mut Dice) -> Mix {
    EVERYDAY.map(|(kind, share)| (kind, share * dice.share() * 2.0))
}

/// A conversation that grows, as the harness sends it.
#[derive(Clone)]
pub struct Session {
    messages: Vec<Value>,
    tools: Value,
    /// What the harness has counted for each text, in the form in which it asks: the content of a message as JSON.
    pub asked: Vec<(String, Option<TextClass>)>,
    pub real: u64,
}

/// The form in which the harness counts a message.
pub fn asked(text: &str) -> String {
    json!([{"type": "text", "text": text}]).to_string()
}

fn tools() -> Value {
    let words = texts(Kind::English, Part::Always);
    let tool = |at: usize, name: &str, values: &[(&str, &str)]| {
        let about: String = words[at]
            .chars()
            .filter(|letter| *letter != '\n')
            .take(230)
            .collect();
        let properties: serde_json::Map<String, Value> = values
            .iter()
            .map(|(value, kind)| {
                (
                    (*value).to_owned(),
                    json!({"type": kind, "description": format!("The {value} of the call.")}),
                )
            })
            .collect();
        json!({"type": "function", "function": {"name": name, "description": about, "parameters":
            {"type": "object", "properties": properties, "required": [values[0].0], "additionalProperties": false}}})
    };
    json!([
        tool(
            0,
            "read",
            &[
                ("path", "string"),
                ("from_line", "integer"),
                ("lines", "integer")
            ]
        ),
        tool(
            1,
            "edit",
            &[
                ("path", "string"),
                ("old_text", "string"),
                ("new_text", "string")
            ]
        ),
        tool(
            2,
            "search",
            &[
                ("pattern", "string"),
                ("folder", "string"),
                ("most", "integer")
            ]
        ),
        tool(3, "run", &[("command", "string"), ("seconds", "integer")]),
        tool(4, "remember", &[("title", "string"), ("text", "string")]),
        tool(5, "ask", &[("question", "string")]),
    ])
}

impl Session {
    pub fn new(provider: &Provider) -> Self {
        let prompt = texts(Kind::English, Part::Always)[6..14].join("\n\n");
        let tools = tools();
        let real = provider.message("system", &prompt) + provider.tokens(&tools.to_string());
        Self {
            messages: vec![json!({"role": "system", "content": prompt})],
            asked: vec![
                (tools.to_string(), Some(TextClass::ToolSchema)),
                (prompt, None),
            ],
            tools,
            real,
        }
    }

    pub fn add(&mut self, provider: &Provider, role: &str, text: &str) {
        self.messages.push(json!({"role": role, "content": text}));
        self.asked
            .push((json!([{"type": "text", "text": text}]).to_string(), None));
        self.real += provider.message(role, text);
    }

    /// One turn: the result of a tool or a text of the person, and what the model says about it.
    pub fn turn(&mut self, provider: &Provider, dice: &mut Dice, part: Part, mix: &Mix) {
        let all: f64 = mix.iter().map(|(_, share)| share).sum();
        let mut left = dice.share() * all;
        let mut kind = mix[0].0;
        for (one, share) in mix {
            if left < *share {
                kind = *one;
                break;
            }
            left -= share;
        }
        let pool = texts(kind, part);
        let long = (0..=dice.below(4))
            .map(|_| pool[dice.below(pool.len())])
            .collect::<Vec<_>>()
            .join("\n\n");
        self.add(provider, "user", &long);
        let greek = mix.iter().find(|(kind, _)| *kind == Kind::Greek).unwrap().1;
        let says = if dice.share() * all < greek {
            Kind::Greek
        } else {
            Kind::English
        };
        let pool = texts(says, part);
        let short: String = pool[dice.below(pool.len())]
            .chars()
            .take(60 + dice.below(500))
            .collect();
        self.add(provider, "assistant", &short);
    }

    pub fn body(&self) -> String {
        json!({"model": "played", "stream": true, "max_tokens": 4096, "messages": self.messages, "tools": self.tools})
            .to_string()
    }

    pub fn pair(&self, at_ms: i64) -> Pair {
        let found = weigh_body(&self.body()).expect("a body without pictures");
        Pair {
            guesses: found.guesses(),
            bound: found.bound(),
            reported: Some(self.real),
            window: None,
            at_ms,
        }
    }

    /// What the harness believes with this correction about the texts from this one on. The counter of the context adds them up like this.
    pub fn counted(&self, correction: &Correction, from: usize) -> Count {
        let counts = self.asked[from..]
            .iter()
            .map(|(text, told)| correction.count(text, *told));
        counts.fold(
            Count {
                tokens: 0,
                upper: 0,
            },
            |sum, one| Count {
                tokens: sum.tokens + one.tokens,
                upper: sum.upper + one.upper,
            },
        )
    }

    /// The same without a correction.
    pub fn guessed(&self, from: usize) -> u64 {
        self.asked[from..]
            .iter()
            .map(|(text, _)| guess(text).tokens)
            .sum()
    }
}

/// How wrong the plain guess and the correction are about requests with texts that the calibration has not seen: the mean of each.
pub fn errors_on_unseen(
    provider: &Provider,
    correction: &Correction,
    seed: u64,
    sessions: usize,
    turns: usize,
) -> (f64, f64) {
    let mut dice = Dice(seed);
    let (mut before, mut after) = (0.0, 0.0);
    for _ in 0..sessions {
        let mut session = Session::new(provider);
        let mix = mix_of_a_day(&mut dice);
        let (mut from, mut guessed, mut counted) = (0, 0, 0);
        for _ in 0..turns {
            session.turn(provider, &mut dice, Part::Unseen, &mix);
            guessed += session.guessed(from);
            counted += session.counted(correction, from).tokens;
            from = session.asked.len();
            let wrong = |one: u64| (one as f64 - session.real as f64).abs() / session.real as f64;
            before += wrong(guessed);
            after += wrong(counted);
        }
    }
    let requests = (sessions * turns) as f64;
    (before / requests, after / requests)
}

/// The pairs of some sessions over some days, one after the other.
pub fn history(
    provider: &Provider,
    seed: u64,
    sessions: usize,
    turns: usize,
    from_ms: i64,
) -> Vec<Pair> {
    let mut dice = Dice(seed);
    let mut pairs = Vec::new();
    for session in 0..sessions {
        let mut running = Session::new(provider);
        let mix = mix_of_a_day(&mut dice);
        for turn in 0..turns {
            running.turn(provider, &mut dice, Part::Seen, &mix);
            let at = from_ms + (session as i64) * DAY + (turn as i64) * 60_000;
            pairs.push(running.pair(at));
        }
    }
    pairs
}
