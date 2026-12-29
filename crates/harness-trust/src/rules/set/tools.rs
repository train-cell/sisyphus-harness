//! Rules about one value of a tool of a server (`[[tool]]`): `create_issue` of `github`, when `repo` is `me/mine`.
//!
//! Such a rule names a member at the top of the values and the exact texts that it can have. It has no patterns and no numbers, so nobody can read it
//! in two ways. An allowance counts only when the call cannot be read in two ways either. A question or a refusal also looks deeper: where the value
//! stands in another place or form, nobody knows what the server makes of it, and the owner is asked.

use super::{Hit, NameForm, Verdict, invalid, wrong_example};
use crate::error::Result;
use crate::text::fold;
use serde::Deserialize;
use serde_json::{Map, Value};
use std::collections::BTreeMap;

/// A call of a tool of a server, as the program of the run has it from the model.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ServerCall {
    /// The name of the server in the file that names it.
    pub server: String,
    /// The name of the tool, as the server says it.
    pub name: String,
    /// Whether the run took the server from the file of the owner. One of a project can have the same name and the same command, and another
    /// environment or another place at the same host, which nobody sees in a request. It alone allows nothing: the kernel looks into the file too.
    #[serde(default)]
    pub is_own: bool,
    /// Nothing when they are too long to be looked at.
    #[serde(default)]
    pub values: Option<Map<String, Value>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ToolForm {
    pub id: String,
    decision: Verdict,
    server: String,
    tool: String,
    when: BTreeMap<String, NameForm>,
    pub reason: String,
    #[serde(rename = "match")]
    pub fits: Vec<Map<String, Value>>,
    pub not_match: Vec<Map<String, Value>>,
}

#[derive(Debug, Clone)]
pub(super) struct ToolRule {
    pub hit: Hit,
    server: String,
    tool: String,
    when: BTreeMap<String, Vec<String>>,
}

/// Whether a call is one that a rule means.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Fit {
    No,
    /// A value stands in another place or form, or nobody has seen the values.
    Unclear,
    Yes,
}

pub(super) fn tool_rule(form: ToolForm) -> Result<ToolRule> {
    let id = form.id;
    if form.server.is_empty() || form.tool.is_empty() {
        return Err(invalid(format!(
            "rule {id} names a server and one of its tools"
        )));
    }
    let when: BTreeMap<String, Vec<String>> = form
        .when
        .into_iter()
        .map(|(member, texts)| (member, texts.into_names()))
        .collect();
    let has_gap = |(member, texts): (&String, &Vec<String>)| {
        member.is_empty() || texts.is_empty() || texts.iter().any(String::is_empty)
    };
    if when.is_empty() || when.iter().any(has_gap) {
        return Err(invalid(format!(
            "rule {id}: when has a member and its exact text, or a list of texts"
        )));
    }
    let rule = ToolRule {
        hit: Hit {
            verdict: form.decision,
            rule_id: id.clone(),
            reason: form.reason,
            reads_only: false,
            ring_2b: false,
            by_owner: false,
        },
        server: form.server,
        tool: form.tool,
        when,
    };
    let text = |example: &Map<String, Value>| Value::Object(example.clone()).to_string();
    if let Some(example) = form.fits.iter().find(|one| rule.fit(one) != Fit::Yes) {
        return Err(wrong_example(&id, &text(example), "match"));
    }
    if let Some(example) = form.not_match.iter().find(|one| rule.fit(one) != Fit::No) {
        return Err(wrong_example(&id, &text(example), "not_match"));
    }
    Ok(rule)
}

impl ToolRule {
    /// What this rule says about a call, or nothing when it does not mean it.
    pub fn judge(&self, call: &ServerCall) -> Option<Hit> {
        if call.server != self.server || call.name != self.tool {
            return None;
        }
        match call
            .values
            .as_ref()
            .map_or(Fit::Unclear, |all| self.fit(all))
        {
            Fit::Yes => Some(self.hit.clone()),
            Fit::Unclear if self.hit.verdict != Verdict::Allow => Some(Hit {
                verdict: Verdict::Ask,
                reason: format!(
                    "a value of this call stands in another place or form than in your rule, or is too long to be looked at: {}",
                    self.hit.reason
                ),
                ..self.hit.clone()
            }),
            Fit::Unclear | Fit::No => None,
        }
    }

    fn fit(&self, values: &Map<String, Value>) -> Fit {
        let each = self
            .when
            .iter()
            .map(|(member, texts)| self.fit_of(values, member, texts));
        each.min().unwrap_or(Fit::No)
    }

    fn fit_of(&self, values: &Map<String, Value>, member: &str, texts: &[String]) -> Fit {
        let is_exact = values
            .get(member)
            .and_then(Value::as_str)
            .is_some_and(|value| texts.iter().any(|text| text == value));
        let mut others = Vec::new();
        find(values, &fold(member), &mut others);
        if self.hit.verdict == Verdict::Allow {
            // A second member of this name could be the one that the server takes.
            return if is_exact && others.len() == 1 {
                Fit::Yes
            } else {
                Fit::No
            };
        }
        let is_like = |value: &str| {
            let value = fold(value.trim());
            texts.iter().any(|text| fold(text.trim()) == value)
        };
        if is_exact {
            Fit::Yes
        } else if others
            .iter()
            .any(|value| value.as_str().is_none_or(is_like))
        {
            Fit::Unclear
        } else {
            Fit::No
        }
    }
}

/// The values of every member with this name, in any spelling and at any depth.
fn find<'a>(values: &'a Map<String, Value>, member: &str, found: &mut Vec<&'a Value>) {
    for (name, value) in values {
        if fold(name) == member {
            found.push(value);
        }
        find_in(value, member, found);
    }
}

fn find_in<'a>(value: &'a Value, member: &str, found: &mut Vec<&'a Value>) {
    match value {
        Value::Object(values) => find(values, member, found),
        Value::Array(items) => {
            for item in items {
                find_in(item, member, found);
            }
        }
        _ => {}
    }
}
