//! `trust.approval_*` and `trust.device_*` (plan Appendix A and B): a question reaches one person, who answers it over a connection of their own.

use super::guarded::once;
use super::trust::{Addressee, Command, Judge, value_of, wrong};
use super::{Context, decode, id_param, only_keys};
use crate::errors::KernelError;
use crate::session::Principal;
use crate::trust::{call, owner};
use harness_ledger::{Ledger, devices, sealed_approvals};
use harness_protocol::contracts_generated::eval_generated::{
    ApprovalDecision, ApprovalRecord, ApprovalStatus,
};
use harness_protocol::contracts_generated::rpc_generated::Id;
use harness_protocol::error::Code;
use harness_protocol::validate;
use harness_trust::approvals::{Decider, Device, DeviceToken, Question};
use harness_trust::rules::Verdict;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::time::Duration;

/// How long a question waits for its answer.
const LIFE_MS: u64 = 15 * 60 * 1000;
const LONGEST_LIFE_MS: u64 = 7 * 24 * 3600 * 1000;

fn question(question: &Question) -> Result<Value, KernelError> {
    Ok(json!({"approval": value_of(&question.record)?, "short_code": question.short_code}))
}

#[derive(Debug, Serialize, Deserialize)]
struct CreateAsk {
    #[serde(flatten)]
    command: Command,
    #[serde(default)]
    life_ms: Option<u64>,
    /// A paired device that answers instead of the owner at this computer.
    #[serde(default)]
    device_id: Option<String>,
}

/// `trust.approval_create`: asks a person about a command that the rules do not allow by themselves. The same question is asked once: while it
/// is open the first one is the answer, and there are never two answers for one action.
pub fn approval_create(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let ask: CreateAsk = decode(params)?;
    let app = context.app;
    let judge = Judge::of(context, &ask.command.run_id)?;
    ask.command.check(context, &judge.run)?;
    let decision = judge.engine.check_value(&ask.command.request);
    match decision.verdict {
        Verdict::Ask => {}
        Verdict::Deny => {
            decision.into_result()?;
        }
        Verdict::Allow => {
            return Err(KernelError::contract_rule(
                "/request",
                "the rules allow this, so there is nothing to ask",
            ));
        }
    }
    if ask.command.request.get("command").is_none() {
        return Err(KernelError::contract_rule(
            "/request/command",
            "this build uses an approval only for a command in the sandbox",
        ));
    }
    let to = match &ask.device_id {
        None => Addressee::owner(),
        Some(device_id) => {
            check_device(&app.ledger, device_id)?;
            Addressee {
                principal: Id(device_id.clone()),
                grant_id: Some(Id(device_id.clone())),
            }
        }
    };
    let life_ms = ask.life_ms.unwrap_or(LIFE_MS);
    if !(1..=LONGEST_LIFE_MS).contains(&life_ms) {
        return Err(wrong(
            Code::SchemaRange,
            "/life_ms",
            "a question waits between a moment and seven days",
        ));
    }
    let life = Duration::from_millis(life_ms);
    once(
        context,
        "trust.approval_create",
        params,
        || Ok(json!({})),
        || {
            let action = judge.action(&ask.command, &to)?;
            let approvals = app.trust.approvals()?;
            let now_ms = app.ledger.now_ms();
            let is_same = |record: &ApprovalRecord| {
                record.run_id == action.run_id && record.payload == action.payload
            };
            let waiting = call(|| approvals.pending(now_ms))?;
            if let Some(open) = waiting.questions.iter().find(|open| is_same(&open.record)) {
                return if Addressee::of(&open.record) == to {
                    question(open)
                } else {
                    Err(taken("this question waits for somebody else already"))
                };
            }
            let is_answered = sealed_approvals::open(&app.ledger)?
                .iter()
                .any(|record| record.status == ApprovalStatus::Approved && is_same(record));
            if is_answered {
                return Err(taken("this action has a yes that was not used yet"));
            }
            question(&call(|| approvals.create(&action, now_ms, life))?)
        },
    )
}

fn taken(why: &str) -> KernelError {
    KernelError::new(-32002, "ERR_COMMAND_CONFLICT", why)
}

/// A device that is paired now.
fn check_device(ledger: &Ledger, device_id: &str) -> Result<(), KernelError> {
    let found = devices::get(ledger, device_id)?;
    if found.revoked_at_utc.is_some() {
        return Err(harness_ledger::LedgerError::NotFound("device".into()).into());
    }
    Ok(())
}

/// `trust.approval_resolve`: the answer of a person, over the connection of that person. The system can ask and cannot answer.
pub fn approval_resolve(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    validate("ApprovalDecision", params).map_err(|error| KernelError::params(&error))?;
    let decision: ApprovalDecision =
        serde_json::from_value(params.clone()).map_err(|_| KernelError::internal())?;
    let decider = match context.principal {
        Principal::Owner => Decider {
            principal: owner(),
            grant_id: None,
        },
        Principal::Device(device_id) => crate::trust::device(device_id),
        Principal::Anonymous | Principal::System | Principal::Worker(_) => {
            return Err(KernelError::denied());
        }
    };
    let answer = |status: &Value, revision: i64| json!({"approval_id": decision.approval_id.0, "status": status, "decision_revision": revision});
    once(
        context,
        "trust.approval_resolve",
        params,
        || {
            let status = value_of(&decision.decision)?;
            Ok(json!({
                "approval_id": decision.approval_id.0,
                "answer": answer(&status, decision.decision_revision.saturating_add(1)),
            }))
        },
        || {
            let approvals = context.app.trust.approvals()?;
            let now_ms = context.app.ledger.now_ms();
            let decided = call(|| approvals.decide(&decider, &decision, now_ms))?;
            Ok(answer(
                &value_of(&decided.status)?,
                decided.decision_revision,
            ))
        },
    )
}

/// What waits for a person in a run, for `run.review`. A row that somebody changed is named and never shown as a question. When the key of the
/// seal cannot be read, the rest of the review still answers.
pub(super) fn questions(context: &Context<'_>, run_id: &str) -> Result<Value, KernelError> {
    let app = context.app;
    let is_of_run =
        |record: &ApprovalRecord| record.run_id.as_ref().is_some_and(|id| id.0 == run_id);
    if sealed_approvals::open(&app.ledger)?.is_empty() {
        return Ok(json!({"questions": [], "tampered": [], "fault": null}));
    }
    let approvals = match app.trust.approvals() {
        Ok(approvals) => approvals,
        Err(error) => {
            return Ok(json!({"questions": [], "tampered": [], "fault": error.code().as_str()}));
        }
    };
    let waiting = call(|| approvals.pending(app.ledger.now_ms()))?;
    let questions: Vec<Value> = waiting
        .questions
        .iter()
        .filter(|open| is_of_run(&open.record))
        .map(question)
        .collect::<Result<_, _>>()?;
    // A changed row can also say that it belongs to another run, so each of them is named here.
    Ok(json!({"questions": questions, "tampered": waiting.tampered, "fault": null}))
}

/// A device as the ledger has it, so that everybody is told the same time.
fn device_value(ledger: &Ledger, device: &Device) -> Result<Value, KernelError> {
    let stored = devices::get(ledger, &device.device_id.0)?;
    Ok(json!({
        "device_id": stored.device_id,
        "name": stored.device_name,
        "paired_at": stored.paired_at_utc,
    }))
}

fn once_shown(token: DeviceToken) -> Value {
    Value::String(token.show_once().as_str().to_owned())
}

/// `trust.device_pair`: without an invitation the owner gets one, and with it a device gets its token. Both are shown once and kept nowhere, so a
/// repeat cannot give them again.
pub fn device_pair(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &["invitation", "name"])?;
    let trust = &context.app.trust;
    let now_ms = context.app.ledger.now_ms();
    let _one_at_a_time = trust.one_act();
    if params.get("invitation").is_none() && params.get("name").is_none() {
        if *context.principal != Principal::Owner {
            return Err(KernelError::denied());
        }
        let invitation = trust.devices.invite(now_ms)?;
        return Ok(json!({
            "invitation": {"code": once_shown(invitation.code), "expires_at": invitation.expires_at},
            "device": null,
            "device_token": null,
        }));
    }
    let text = |key: &str| {
        params.get(key).and_then(Value::as_str).ok_or_else(|| {
            wrong(
                Code::SchemaRequired,
                &format!("/{key}"),
                "a device needs its invitation and a name",
            )
        })
    };
    let (invitation, name) = (text("invitation")?, text("name")?);
    let (device, token) = call(|| trust.devices.pair(invitation, name, now_ms))?;
    Ok(
        json!({"invitation": null, "device": device_value(&context.app.ledger, &device)?, "device_token": once_shown(token)}),
    )
}

/// `trust.device_verify`: which device has this token?
pub fn device_verify(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &["device_token"])?;
    let token = params
        .get("device_token")
        .and_then(Value::as_str)
        .ok_or_else(|| {
            wrong(
                Code::SchemaRequired,
                "/device_token",
                "device_token is missing",
            )
        })?;
    let device = call(|| context.app.trust.devices.verify(token))?;
    device_value(&context.app.ledger, &device)
}

/// `trust.device_revoke`: the device is gone at once, and with it every question that waits for it and every yes of it that was not used.
pub fn device_revoke(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &["device_id"])?;
    let device_id = Id(id_param(params, "device_id")?.to_owned());
    once(
        context,
        "trust.device_revoke",
        params,
        || Ok(json!({})),
        || {
            let app = context.app;
            // The device goes first and needs no key. Its approvals need the key, and without one nobody can use them either.
            let approvals = app.trust.approvals();
            let approvals = match approvals {
                Ok(approvals) => approvals,
                Err(error) => {
                    let removed = devices::revoke(&app.ledger, &device_id.0).map(|_| ());
                    return Err(removed.map_or_else(KernelError::from, |()| error.into()));
                }
            };
            let now_ms = app.ledger.now_ms();
            let ended = call(|| app.trust.devices.revoke(&device_id, &approvals, now_ms))?;
            Ok(json!({"device_id": device_id.0, "ended_approvals": ended}))
        },
    )
}
