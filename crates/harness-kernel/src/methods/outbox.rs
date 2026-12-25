//! `ledger.outbox_*`: the messages that wait to leave this computer, for a person or for a session. Only the system principal may call them.

use super::ledger::{stored, to_value};
use super::{Context, ledger_call, write, write_with};
use crate::errors::KernelError;
use crate::session::MAX_LINE;
use harness_ledger::error::LedgerError;
use harness_ledger::{Space, outbox};
use harness_protocol::canonical_json;
use harness_protocol::error::{Code, ContractError};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Serialize, Deserialize)]
struct OutboxRequest {
    target: String,
    key: String,
    payload: Value,
    next_retry_utc: String,
}

/// What a row of the outbox needs in an answer besides its target, its key and its payload. All of it is short.
const ROW_ROOM: usize = 8 * 1024;

/// `ledger.outbox_enqueue`. A message leaves this computer or waits for a person, so no stored secret of the owner is in it (plan Appendix B,
/// "Redaction"). Only what goes to a session stays as it was written: it is for the model of that session, and nothing delivers it outward.
pub fn enqueue(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let member = |name: &str| params.get(name).and_then(Value::as_str).unwrap_or("");
    let (target, key) = (member("target"), member("key"));
    let clean = |payload: &Value| {
        if target.starts_with(&outbox::session_target("")) {
            return Ok(payload.clone());
        }
        Ok::<_, KernelError>(context.app.trust.redactor()?.value(payload))
    };
    // Nobody else can write while a transaction is open, and a long message is looked through for a second or more. So this comes first.
    let payload = clean(params.get("payload").unwrap_or(&Value::Null))?;
    let words = canonical_json(&payload).len() + canonical_json(&json!([target, key])).len();
    if words > MAX_LINE - ROW_ROOM {
        return Err(KernelError::params(&ContractError::new(
            Code::SchemaLength,
            "/payload",
            "no line of 4 MiB could give the message back to whoever delivers it",
        )));
    }
    let mut is_taken = false;
    let written = write(
        context,
        "ledger.outbox_enqueue",
        params,
        |ledger, tx, request: OutboxRequest| {
            let (target, key) = (&request.target, &request.key);
            let done =
                outbox::enqueue_in(ledger, tx, target, key, &payload, &request.next_retry_utc);
            is_taken = matches!(done, Err(LedgerError::CommandConflict));
            let (record, repeated) = done?;
            Ok(json!({"outbox": stored(&record)?, "created": !repeated}))
        },
    );
    if !is_taken {
        return written;
    }
    // It can be the same words, and a secret that was stored after the first time: it still stands in that row.
    let first = outbox::under_key(&context.app.ledger, key).map_err(KernelError::from)?;
    if first.target != target || clean(&first.payload)? != payload {
        return written;
    }
    Ok(json!({"outbox": to_value(&first)?, "created": false}))
}

#[derive(Serialize, Deserialize)]
struct OutboxPending {
    target: String,
    limit: u32,
    #[serde(default)]
    after: Option<String>,
}

/// `ledger.outbox_pending`: what waits for one target, oldest first. `after` is the last row of the page before.
pub fn pending(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: OutboxPending| {
        outbox::pending_after(
            ledger,
            &request.target,
            request.after.as_deref(),
            request.limit,
        )
    })
}

#[derive(Serialize, Deserialize)]
struct OutboxAck {
    outbox_id: String,
}

pub fn ack(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    write_with(
        Space::Reserve,
        context,
        "ledger.outbox_ack",
        params,
        |ledger, tx, request: OutboxAck| stored(&outbox::ack_in(ledger, tx, &request.outbox_id)?),
    )
}
