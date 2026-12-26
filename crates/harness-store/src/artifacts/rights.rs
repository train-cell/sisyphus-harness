//! What a version asks for beyond the one before it (plan §6.1, §10.1 step 4, H3): programs, addresses, tools and settings. It is read from the
//! files of both versions and never from what somebody says about them.
//!
//! A right belongs to its place in a file: what one permission may touch says nothing about another one. And a rule that went can have been the one
//! that protected somebody. So every member that came, went or changed counts, except a few of which we know that they give nobody a right.

use super::ring;
use super::{Part, Parts, head};
use crate::names::is_invisible;
use harness_protocol::reader::{DEFAULT_MAX_BYTES, parse_strict};
use serde_json::{Map, Value};
use std::collections::{BTreeMap, BTreeSet};

/// What a person taught, with the place in our own record where they said it. No program reads a right out of it.
const LESSONS: &str = "lessons.json";
/// The examples of a plugin, which only its own tests read. What the plugin may do stands in the file that makes the folder one.
const EXAMPLES: &str = "cases.json";
const PLUGIN: &str = "organ.json";
/// Members of our own files that give nobody a right, and texts that say what something is. Only when a plain value stands there.
const HARMLESS: &[(&str, &str)] = &[
    ("compaction.json", "/procedural_allowance_tokens"),
    ("compaction.json", "/template_id"),
    ("compaction.json", "/trigger_ratio"),
    (PLUGIN, "/purpose"),
    (PLUGIN, "/version"),
    ("", "/description"),
    ("", "/title"),
];
/// What a plugin says of each of its files. The store holds a list of its own, taken from the bytes, and what can run is read from there. Whoever
/// reads a plugin makes this list new, and a digest in it changes with every word of the plugin.
///
/// Every other member of [`PLUGIN`] counts. `permissions`, `kind`, `ring` and `entry` are what the plugin may do and where it starts. Another
/// `organ_id` or `owner` is the plugin of somebody else. `tests` names programs that are started, and somebody carries `uninstall` out.
/// `inputs` and `outputs` say what comes to it and from it. `flags` are switches that hold it back, and one could be missing. `compatibility` and
/// `prompt_cost_tokens` are limits to which the kit holds it: a wider one takes a refusal away, and more tokens go into every request.
const OF_A_FILE: &[&str] = &["bytes", "executable", "path", "sha256"];
/// The same as in [`HARMLESS`], for the head of a skill. The phrases say for which requests it is offered.
const HARMLESS_IN_A_HEAD: &[&str] = &[
    "/description",
    "/metadata/not-for",
    "/metadata/triggers-el",
    "/metadata/triggers-en",
];
const TOOLS: &str = "allowed-tools";
/// Settings in a form that the kernel does not read. Some program may read them.
const OTHER_SETTINGS: &[&str] = &[
    "cfg", "conf", "env", "ini", "json5", "jsonc", "jsonl", "plist", "toml", "xml", "yaml", "yml",
];
/// Names of members whose values are nobody's business.
const PRIVATE: &[&str] = &[
    "auth",
    "cookie",
    "credential",
    "env",
    "header",
    "key",
    "password",
    "secret",
    "token",
];
/// A value that is longer than this is not repeated.
const LONGEST: usize = 64;

/// Everything that `new` asks for and `old` did not, for a person to read: the names and the places, and only short values.
pub(super) fn more(old: &Parts, new: &Parts) -> Vec<String> {
    let mut found = BTreeSet::new();
    let known: BTreeSet<String> = old.values().flat_map(addresses).collect();
    let paths: BTreeSet<&String> = old.keys().chain(new.keys()).collect();
    for path in paths {
        let (before, after) = (old.get(path), new.get(path));
        let runs = |part: Option<&Part>| part.is_some_and(|part| is_program(path, part));
        if runs(after) && !runs(before) {
            found.insert(format!("runs: {path}"));
        }
        if before.map(|part| &part.bytes) == after.map(|part| &part.bytes) {
            continue;
        }
        // A person who is asked about a hundred examples reads none of the rights.
        if path == EXAMPLES && new.contains_key(PLUGIN) {
            found.insert(format!("{path}: other examples for its tests"));
        } else {
            in_file(path, before, after, &mut found);
        }
        let there = after.into_iter().flat_map(addresses);
        found.extend(
            there
                .filter(|address| !known.contains(address))
                .map(|address| format!("address: {}", shown(&address))),
        );
    }
    found.into_iter().collect()
}

fn is_program(path: &str, part: &Part) -> bool {
    ring::is_program(path, part.executable, part.bytes.starts_with(b"#!"))
}

/// What is asked for in a file that is not the same.
fn in_file(path: &str, before: Option<&Part>, after: Option<&Part>, found: &mut BTreeSet<String>) {
    let extension = path
        .rsplit_once('.')
        .map(|(_, end)| end.to_ascii_lowercase());
    let extension = extension.unwrap_or_default();
    let texts = (text_of(before), text_of(after));
    let (Some(old), Some(new)) = texts else {
        found.insert(format!("{path}: unreadable"));
        return;
    };
    if path == LESSONS {
        return;
    }
    if OTHER_SETTINGS.contains(&extension.as_str()) {
        found.insert(format!("{path}: settings that the kernel does not read"));
    } else if extension == "json" {
        in_json(path, old, new, found);
    } else {
        in_head(path, old, new, found);
    }
}

/// The text of a file, which is empty when there is no such file.
fn text_of(part: Option<&Part>) -> Option<&str> {
    part.map_or(Some(""), |part| std::str::from_utf8(&part.bytes).ok())
}

fn in_json(path: &str, old: &str, new: &str, found: &mut BTreeSet<String>) {
    let read = |text: &str| match text {
        "" => Ok(Value::Object(Map::new())),
        text => parse_strict(text, DEFAULT_MAX_BYTES),
    };
    let (Ok(old), Ok(new)) = (read(old), read(new)) else {
        found.insert(format!("{path}: unreadable"));
        return;
    };
    let is_harmless = |place: &str, steps: &[Step], _| {
        HARMLESS
            .iter()
            .any(|(file, member)| (file.is_empty() || *file == path) && *member == place)
            || (path == PLUGIN && is_of_a_file(steps))
    };
    changed(path, &old, &new, is_harmless, found);
}

/// Whether the place is one plain member of one item in the list of files.
fn is_of_a_file(steps: &[Step]) -> bool {
    matches!(steps, [Step::Name(list), Step::Item(_), Step::Name(member)]
        if list == "files" && OF_A_FILE.contains(&member.as_str()))
}

/// The tools that a skill names are a set. Everything else in its head is compared as a setting.
fn in_head(path: &str, old: &str, new: &str, found: &mut BTreeSet<String>) {
    let (old, new) = (head::of(old), head::of(new));
    let raw = |head: &Option<head::Head<'_>>| head.as_ref().map(|head| head.raw.to_owned());
    if raw(&old) == raw(&new) {
        return;
    }
    let members = |head: Option<head::Head<'_>>| head.map_or(Some(Map::new()), |head| head.members);
    let read = |head| {
        let mut members = members(head)?;
        let tools = members.remove(TOOLS).unwrap_or(Value::Array(Vec::new()));
        let tools = head::words(&tools)?
            .into_iter()
            .map(|tool| tool.to_lowercase());
        Some((Value::Object(members), tools.collect::<BTreeSet<String>>()))
    };
    let (Some((old, had)), Some((new, wants))) = (read(old), read(new)) else {
        found.insert(format!("{path}: a head that is not written plainly"));
        return;
    };
    found.extend(
        wants
            .difference(&had)
            .map(|tool| format!("{TOOLS}: {}", shown(tool))),
    );
    // Each new part has a name. Another name for an old one could be the name of something else.
    let is_harmless = |place: &str, _: &[Step], is_new: bool| {
        HARMLESS_IN_A_HEAD.contains(&place) || (place == "/name" && is_new)
    };
    changed(path, &old, &new, is_harmless, found);
}

/// The places whose values are not the same.
fn changed(
    path: &str,
    old: &Value,
    new: &Value,
    is_harmless: impl Fn(&str, &[Step], bool) -> bool,
    found: &mut BTreeSet<String>,
) {
    let (mut before, mut after) = (BTreeMap::new(), BTreeMap::new());
    places(old, &mut Vec::new(), &mut before);
    places(new, &mut Vec::new(), &mut after);
    let all: BTreeSet<&Vec<Step>> = before.keys().chain(after.keys()).collect();
    for steps in all {
        let (was, is) = (before.get(steps), after.get(steps));
        let place = place_of(steps);
        let is_plain = was.is_none_or(is_one) && is.is_none_or(is_one);
        if was == is || (is_plain && is_harmless(&place, steps, was.is_none())) {
            continue;
        }
        let is_private = steps
            .iter()
            .any(|step| matches!(step, Step::Name(name) if is_private(name)));
        found.insert(match is {
            // A folder of places that went or came empty stands for all of them.
            None => format!("{path} {place}: gone"),
            Some(_) if is_private => format!("{path} {place}"),
            Some(value) => format!("{path} {place}: {}", value_shown(value)),
        });
    }
}

/// One step from the top of a JSON text to a value. The name `0` and the first item of a list are two things.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
enum Step {
    Name(String),
    Item(usize),
}

/// Every value that holds no other one, by its place. An empty list or object is such a value too.
fn places<'a>(value: &'a Value, above: &mut Vec<Step>, found: &mut BTreeMap<Vec<Step>, &'a Value>) {
    match value {
        Value::Object(members) if !members.is_empty() => {
            for (name, value) in members {
                above.push(Step::Name(name.clone()));
                places(value, above, found);
                above.pop();
            }
        }
        Value::Array(items) if !items.is_empty() => {
            for (at, value) in items.iter().enumerate() {
                above.push(Step::Item(at));
                places(value, above, found);
                above.pop();
            }
        }
        // Nothing at all asks for nothing.
        Value::Object(_) if above.is_empty() => {}
        _ => {
            found.insert(above.clone(), value);
        }
    }
}

const fn is_one(value: &&Value) -> bool {
    !matches!(value, Value::Object(_) | Value::Array(_))
}

/// The place in the form of a JSON pointer.
fn place_of(steps: &[Step]) -> String {
    let steps = steps.iter().map(|step| match step {
        Step::Name(name) => shown(&name.replace('~', "~0").replace('/', "~1")),
        Step::Item(at) => at.to_string(),
    });
    steps.map(|step| format!("/{step}")).collect()
}

fn is_private(name: &str) -> bool {
    let name = name.to_lowercase();
    PRIVATE.iter().any(|word| name.contains(word))
}

fn value_shown(value: &Value) -> String {
    match value {
        Value::String(text) => shown(text),
        other => other.to_string(),
    }
}

/// A word that is short. Of anything else only its length is told: it stands in the file, and the file stays where it is.
fn shown(text: &str) -> String {
    let letters = text.chars().count();
    let is_word = letters <= LONGEST
        && !text
            .chars()
            .any(|sign| sign.is_whitespace() || sign.is_control() || is_invisible(sign));
    let is_of_a_person = ["/Users/", "/home/", "~/"]
        .iter()
        .any(|home| text.contains(home));
    match text {
        _ if is_of_a_person => "a place in the folder of a person".into(),
        // What a flag is set to can be a secret.
        text if is_word && text.starts_with('-') => match text.split_once('=') {
            Some((flag, _)) => format!("{flag}=…"),
            None => text.into(),
        },
        text if is_word => text.into(),
        _ => format!("a text of {letters} letters"),
    }
}

/// The hosts of all addresses in a file. In JSON they are looked for in the texts as a program reads them.
fn addresses(part: &Part) -> BTreeSet<String> {
    let mut found = BTreeSet::new();
    let Ok(text) = std::str::from_utf8(&part.bytes) else {
        return found;
    };
    let plain = text.replace("\\/", "/");
    found.extend(addresses_in(&plain));
    if text.contains('\\')
        && let Ok(value) = parse_strict(text, DEFAULT_MAX_BYTES)
    {
        each_text(&value, &mut |text| found.extend(addresses_in(text)));
    }
    found
}

fn each_text(value: &Value, see: &mut impl FnMut(&str)) {
    match value {
        Value::String(text) => see(text),
        Value::Array(items) => items.iter().for_each(|item| each_text(item, see)),
        Value::Object(members) => {
            for (name, value) in members {
                see(name);
                each_text(value, see);
            }
        }
        _ => {}
    }
}

/// The hosts of every address in a text, with their ports and without the names of people before an `@`. `session://` is no address: it
/// is the place in our own record where a person taught a lesson.
fn addresses_in(text: &str) -> Vec<String> {
    let ends = |letter: char| {
        letter.is_whitespace() || "/?#\"'`<>()[]{}|\\,;".contains(letter) || letter.is_control()
    };
    let is_own = |before: &str| {
        before.strip_suffix("session").is_some_and(|rest| {
            !rest.ends_with(|letter: char| letter.is_alphanumeric() || "+-.".contains(letter))
        })
    };
    text.match_indices("://")
        .filter(|(at, _)| !is_own(&text[..*at]))
        .map(|(at, mark)| {
            let rest = &text[at + mark.len()..];
            // The address of a computer in its newest form stands in brackets.
            let host = match rest.strip_prefix('[') {
                Some(inner) => inner.split(']').next().unwrap_or_default(),
                None => rest.split(ends).next().unwrap_or_default(),
            };
            let host = host.rsplit('@').next().unwrap_or_default();
            host.trim_end_matches(['.', ':']).to_lowercase()
        })
        .filter(|host| !host.is_empty())
        .collect()
}
