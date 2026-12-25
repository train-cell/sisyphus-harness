//! The seal over a record and the short code for people.

use super::{Device, Sealed};
use crate::error::{Code, Result, TrustError};
use crate::secrets::{Secret, SecretName, SecretStatus, SecretStore};
use harness_protocol::canonical_json;
use harness_protocol::contracts_generated::eval_generated::Mac;
use hmac::{Hmac, KeyInit, Mac as _};
use serde_json::{Value, json};
use sha2::Sha256;
use std::fmt;
use subtle::ConstantTimeEq;
use zeroize::Zeroizing;

/// Each form of what is sealed has a name of its own, so no row passes for one of another form. Everything is sealed with the
/// second form. The first one had no list of devices, and its rows stay readable as "nobody but the owner".
const RECORD: [&str; 2] = ["harness-approval-v1\n", "harness-approval-v2\n"];
const SHORT_CODE: [&str; 2] = ["harness-approval-code-v1\n", "harness-approval-code-v2\n"];
/// The mark of a device that acts for the owner.
const OWNER_DEVICE: &str = "harness-owner-device-v1\n";
/// The mark of the owner's yes to a change of the harness.
const CHANGE: &str = "harness-change-yes-v1\n";
/// The name of the key in the store of secrets.
const NAME: &str = "approval-key";
/// The key of the seal. It lives in the store of secrets and nowhere else.
pub struct ApprovalKey(Zeroizing<[u8; 32]>);

impl fmt::Debug for ApprovalKey {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        out.write_str("***")
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes
        .iter()
        .flat_map(|byte| [byte >> 4, byte & 15])
        .map(|half| char::from(b"0123456789abcdef"[usize::from(half)]))
        .collect()
}

fn from_hex(text: &[u8]) -> Option<[u8; 32]> {
    let digit = |byte: u8| {
        char::from(byte)
            .to_digit(16)
            .and_then(|digit| u8::try_from(digit).ok())
    };
    let mut found = [0; 32];
    let (pairs, rest) = text.as_chunks::<2>();
    if pairs.len() != found.len() || !rest.is_empty() {
        return None;
    }
    for (byte, [high, low]) in found.iter_mut().zip(pairs) {
        *byte = digit(*high)? << 4 | digit(*low)?;
    }
    Some(found)
}

impl ApprovalKey {
    /// The key of this installation. The first call makes it. Whoever deletes it ends every open approval.
    pub fn of(store: &dyn SecretStore) -> Result<Self> {
        let name = SecretName::own(NAME)?;
        if store.status(&name)? == SecretStatus::Missing {
            let fresh = Zeroizing::new(rand::random::<[u8; 32]>());
            store.set(&name, Secret::new(hex(fresh.as_ref()).into_bytes())?)?;
        }
        // Read again also after a write, so that a store that keeps nothing is noticed here. Only the one kernel of an
        // installation may call this: of two first calls at the same moment one can keep a key that the other replaced. Its
        // approvals are then refused after the next start, and none is accepted that should not be.
        let stored = crate::secrets::needed(store, &name)?;
        let key = from_hex(stored.expose()).ok_or_else(|| {
            TrustError::new(
                Code::SecretInvalid,
                "the stored key for approvals is no key",
            )
        })?;
        Ok(Self(Zeroizing::new(key)))
    }

    fn mac(&self, purpose: &str, value: &Value) -> Result<Hmac<Sha256>> {
        let mut mac = Hmac::<Sha256>::new_from_slice(self.0.as_ref()).map_err(|_| failed())?;
        mac.update(purpose.as_bytes());
        mac.update(canonical_json(value).as_bytes());
        Ok(mac)
    }

    /// Over everything in an approval but the seal itself, in the form that it has.
    fn over(&self, purposes: [&str; 2], sealed: &Sealed) -> Result<Hmac<Sha256>> {
        let mut record = serde_json::to_value(&sealed.record).map_err(|_| failed())?;
        if let Value::Object(members) = &mut record {
            members.remove("receipt_mac");
        }
        match &sealed.bound {
            None => self.mac(purposes[0], &record),
            Some(bound) => self.mac(purposes[1], &json!({"record": record, "bound": bound})),
        }
    }

    pub(super) fn seal(&self, sealed: &mut Sealed) -> Result<()> {
        // Whatever is written from now on has the second form.
        sealed.bound.get_or_insert_default();
        let mac = self.over(RECORD, sealed)?;
        sealed.record.receipt_mac = Mac(hex(&mac.finalize().into_bytes()));
        Ok(())
    }

    pub(super) fn check(&self, sealed: &Sealed) -> Result<()> {
        let mac = self.over(RECORD, sealed)?;
        let is_right = from_hex(sealed.receipt_mac.0.as_bytes())
            .is_some_and(|seal| mac.verify_slice(&seal).is_ok());
        if is_right {
            Ok(())
        } else {
            let why = format!(
                "the approval {} was changed outside of this program",
                sealed.approval_id.0
            );
            Err(TrustError::new(Code::ApprovalTampered, why))
        }
    }

    /// Eight characters from everything that an open question says, so another action has another code.
    pub(super) fn short_code(&self, sealed: &Sealed) -> Result<String> {
        let mac = self.over(SHORT_CODE, sealed)?;
        let text = hex(&mac.finalize().into_bytes()[..4]).to_uppercase();
        Ok(format!("{}-{}", &text[..4], &text[4..]))
    }

    /// Over the device as it is: with another token or another name it is another device.
    fn over_device(&self, device: &Device) -> Result<Hmac<Sha256>> {
        let what = json!({
            "device_id": device.device_id,
            "name": device.name,
            "token_sha256": device.token_sha256,
        });
        self.mac(OWNER_DEVICE, &what)
    }

    pub(super) fn mark(&self, device: &Device) -> Result<String> {
        Ok(hex(&self.over_device(device)?.finalize().into_bytes()))
    }

    /// True when the owner has said, through this program, that the device acts for the owner. A mark that somebody wrote into the
    /// store is none.
    pub(super) fn is_marked(&self, device: &Device) -> Result<bool> {
        let Some(mark) = device
            .owner_mark
            .as_ref()
            .and_then(|mark| from_hex(mark.as_bytes()))
        else {
            return Ok(false);
        };
        Ok(self.over_device(device)?.verify_slice(&mark).is_ok())
    }

    pub(super) fn mark_change(&self, yes: &Value) -> Result<String> {
        Ok(hex(&self.mac(CHANGE, yes)?.finalize().into_bytes()))
    }

    pub(super) fn is_marked_change(&self, yes: &Value, mark: &str) -> Result<bool> {
        let mac = self.mac(CHANGE, yes)?;
        Ok(from_hex(mark.as_bytes()).is_some_and(|mark| mac.verify_slice(&mark).is_ok()))
    }
}

fn failed() -> TrustError {
    TrustError::new(Code::Internal, "the approval cannot be sealed")
}

/// Reads a code as people type it: in small letters, with spaces, and with letters of another alphabet that look the same.
/// The answer is nothing for a text that can be no code.
pub(super) fn read_code(typed: &str) -> Option<String> {
    let letters = typed
        .chars()
        .filter(|letter| !letter.is_whitespace() && !matches!(letter, '-' | '–' | '—' | '_'));
    let read = |letter: char| match letter {
        'Α' | 'α' | 'А' | 'а' => 'A',
        'Β' | 'β' | 'В' | 'в' => 'B',
        'С' | 'с' => 'C',
        'Ε' | 'ε' | 'Е' | 'е' => 'E',
        'O' | 'o' | 'Ο' | 'ο' | 'О' | 'о' => '0',
        'I' | 'i' | 'l' | 'L' | 'Ι' | 'ι' => '1',
        other => other.to_ascii_uppercase(),
    };
    let found: String = letters.take(9).map(read).collect();
    let is_code = found.len() == 8 && found.bytes().all(|byte| byte.is_ascii_hexdigit());
    is_code.then(|| format!("{}-{}", &found[..4], &found[4..]))
}

/// Compares two codes in the same time, wherever they differ.
pub(super) fn is_same(code: &str, typed: Option<&str>) -> bool {
    typed.is_some_and(|typed| code.as_bytes().ct_eq(typed.as_bytes()).into())
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

    use super::*;
    use crate::approvals::{
        Action, ApprovalStore, Approvals, Bound, Decider, Devices, Effect, MemoryApprovals,
        MemoryDevices,
    };
    use crate::secrets::MemoryStore;
    use harness_protocol::contracts_generated::eval_generated::{ApprovalDecision, ApprovalStatus};
    use std::sync::Arc;

    /// One minute after the rows below were asked.
    const NOW: i64 = 1_767_323_105_000;

    /// A row, sealed with a key that only this test has. The digests were made by another program, from the description of
    /// the seal, so both programs would have to be wrong in the same way.
    fn row(more: Value, mac: &str) -> Sealed {
        let mut record = json!({
            "approval_id": "apr_00000000000000000000000000000001", "session_id": "s1", "project_id": "p1", "run_id": "r1",
            "kind": "tool_exec", "summary": "Τρέχει make", "payload": {"command": {"shell": "make"}}, "principal": "owner",
            "payload_sha256": "099cb883b0f471131142ec5632e3922f1078954b46fef0f81440d2a23c192b64",
            "target": "/Users/example/έργο", "scopes": ["process_exec"], "policy_version": "1.0.0", "nonce": "0".repeat(64),
            "expires_at_utc": "2026-01-02T03:14:05Z", "status": "pending", "resolved_by_surface": null, "base_revision": null,
            "issuer": {"kind": "system", "id": "system"}, "decision_revision": 0, "created_at": "2026-01-02T03:04:05Z",
            "receipt_mac": mac,
        });
        for (name, value) in more.as_object().unwrap() {
            record[name] = value.clone();
        }
        let record = serde_json::from_value(record).unwrap();
        Sealed {
            record,
            bound: None,
        }
    }

    fn old_question() -> Sealed {
        let mac = "aabac0c8ad914b1a2130606a2d7d819112e18f10c4fa63fc4f683bd6186d18b8";
        row(json!({}), mac)
    }

    struct Place {
        rows: Arc<MemoryApprovals>,
        approvals: Arc<Approvals>,
        phone: Device,
    }

    /// The approvals of a home with this row, and a device that acts for the owner now.
    fn place(row: &Sealed) -> Place {
        let secrets = MemoryStore::default();
        let key = Secret::new("5a".repeat(32).into_bytes()).unwrap();
        secrets.set(&SecretName::own(NAME).unwrap(), key).unwrap();
        let rows = Arc::new(MemoryApprovals::default());
        rows.insert(row).unwrap();
        let paired = Arc::new(MemoryDevices::default());
        let key = ApprovalKey::of(&secrets).unwrap();
        let approvals = Arc::new(Approvals::new(rows.clone(), paired.clone(), key));
        let devices = Devices::new(paired);
        let code = devices.invite(true, NOW).unwrap().code.show_once();
        let of_place = || Ok(Arc::clone(&approvals));
        let (phone, _) = devices.pair(&code, "Κινητό", of_place, NOW).unwrap();
        Place {
            rows,
            approvals,
            phone,
        }
    }

    fn owner() -> Decider {
        Decider {
            principal: serde_json::from_value(json!({"kind": "owner", "id": "owner"})).unwrap(),
            grant_id: None,
        }
    }

    impl Place {
        fn yes(&self, by: &Decider, row: &Sealed) -> Result<Sealed> {
            let yes: ApprovalDecision = serde_json::from_value(json!({
                "approval_id": row.approval_id, "decision": "approved", "decided_by": by.principal,
                "decided_by_surface": "tui", "decision_revision": 0, "decided_utc": row.created_at,
            }))
            .unwrap();
            self.approvals.decide(by, &yes, NOW)
        }

        fn run(&self, row: &Sealed) -> Result<Sealed> {
            let now = Action {
                session_id: row.session_id.clone(),
                project_id: row.project_id.clone(),
                run_id: row.run_id.clone(),
                kind: row.kind,
                ring: None,
                summary: row.summary.clone(),
                payload: row.payload.clone(),
                principal: row.principal.clone(),
                grant_id: row.grant_id.clone(),
                target: row.target.clone(),
                scopes: row.scopes.clone(),
                policy_version: row.policy_version.clone(),
                base_revision: None,
                eval_receipt_sha256: None,
                critic_receipt_sha256: None,
                issuer: row.issuer.clone(),
            };
            let effect = Effect {
                command_id: row.approval_id.clone(),
                kind: "process_exec".to_owned(),
                value: json!({}),
            };
            self.approvals.consume(&row.approval_id, &now, effect, NOW)
        }
    }

    #[test]
    fn a_question_with_the_old_seal_is_for_nobody_but_the_owner() {
        let old = old_question();
        let place = place(&old);
        let listed = place.approvals.pending(NOW).unwrap();
        assert_eq!((listed.questions.len(), listed.tampered), (1, vec![]));
        // The code that was on the screen before the change is still its code.
        assert_eq!(listed.questions[0].short_code, "D08D-C896");
        assert_eq!(listed.questions[0].record.owner_devices(), []);
        let phone = place.phone.decider();
        assert_eq!(place.yes(&phone, &old).unwrap_err().code(), Code::Denied);
        let answered = place.yes(&owner(), &old).unwrap();
        // From here on it has the new form, which says who answered.
        let bound = Bound {
            owner_devices: Vec::new(),
            answered_by: Some(owner().principal),
            review: None,
        };
        assert_eq!(answered.bound, Some(bound));
        assert_eq!(place.rows.load(&old.approval_id).unwrap(), Some(answered));
        place.run(&old).unwrap();
        assert_eq!(place.rows.effects().len(), 1);
    }

    #[test]
    fn a_yes_with_the_old_seal_is_used_once() {
        let mac = "a35cf043a19d47f375b45d2ef87bfffbaf396ff2c5d8477fdbc9cf265eb14aaa";
        let more =
            json!({"status": "approved", "resolved_by_surface": "tui", "decision_revision": 1});
        let old = row(more, mac);
        let place = place(&old);
        let used = place.run(&old).unwrap();
        assert_eq!(
            (used.status, used.answered_by()),
            (ApprovalStatus::Approved, None)
        );
        assert_eq!(place.run(&old).unwrap_err().code(), Code::CommandConflict);
    }

    #[test]
    fn a_device_that_an_old_question_names_still_answers_it() {
        let mac = "d3e84770370e81dca078114d440705bb6e50173bc07f8157b7b25efc68f95d4c";
        let old = row(json!({"principal": "dev_1", "grant_id": "dev_1"}), mac);
        let place = place(&old);
        assert_eq!(
            place.yes(&place.phone.decider(), &old).unwrap_err().code(),
            Code::Denied
        );
        assert_eq!(place.yes(&owner(), &old).unwrap_err().code(), Code::Denied);
        let mut named = place.phone.clone();
        named.device_id.0 = "dev_1".to_owned();
        place.yes(&named.decider(), &old).unwrap();
    }

    /// Nobody makes a row of one form pass for the other one, in either direction.
    #[test]
    fn a_seal_belongs_to_its_form() {
        let old = old_question();
        let place = place(&old);
        let with =
            |mac: &str, devices: Vec<harness_protocol::contracts_generated::rpc_generated::Id>| {
                let mut row = old.clone();
                row.record.receipt_mac.0 = mac.to_owned();
                row.bound = Some(Bound {
                    owner_devices: devices,
                    ..Bound::default()
                });
                row
            };
        let dev = || serde_json::from_value(json!(["dev_1"])).unwrap();
        let new = "4ee4ab6bfc72a987fd7295d1e1f31da431baa1b739eba918a823797751611ab9";
        let key = &place.approvals.key;
        key.check(&old).unwrap();
        key.check(&with(new, dev())).unwrap();
        let mut without = with(new, dev());
        without.bound = None;
        for wrong in [
            with(&old.receipt_mac.0, Vec::new()),
            with(&old.receipt_mac.0, dev()),
            with(new, Vec::new()),
            without,
        ] {
            assert_eq!(
                key.check(&wrong).unwrap_err().code(),
                Code::ApprovalTampered
            );
        }
    }

    /// The yes to a change is bound to everything that stands in it, and no other mark of this program passes for one.
    #[test]
    fn a_yes_to_a_change_is_only_for_this_change() {
        let place = place(&old_question());
        let yes = json!({"candidate_id": "cand-1", "candidate_sha256": "a", "approved_at": "τώρα"});
        let approvals = &place.approvals;
        let mark = approvals.mark_change(&yes).unwrap();
        assert!(approvals.is_marked_change(&yes, &mark).unwrap());
        let mut other = yes.clone();
        other["candidate_sha256"] = json!("b");
        assert!(!approvals.is_marked_change(&other, &mark).unwrap());
        let device = place.phone.owner_mark.clone().unwrap();
        for wrong in ["", "a", &device, &mark.replace(|_| true, "0"), &mark[..62]] {
            assert!(!approvals.is_marked_change(&yes, wrong).unwrap(), "{wrong}");
        }
    }

    #[test]
    fn a_code_is_read_as_people_type_it() {
        // Greek and Cyrillic letters that look like the ones on the screen, and the two digits that look like letters.
        for typed in [
            "A9F3-C21B",
            "a9f3c21b",
            " A9F3 C21B ",
            "Α9F3–С2IΒ",
            "а9f3_с21в",
        ] {
            assert_eq!(read_code(typed).as_deref(), Some("A9F3-C21B"), "{typed}");
        }
        for (typed, code) in [("ΕΟοО-еεoO", "E000-EE00"), ("ΙιlL-αВβb", "1111-ABBB")] {
            assert_eq!(read_code(typed).as_deref(), Some(code), "{typed}");
        }
        for typed in [
            "",
            "A9F3-C21",
            "A9F3-C21B0",
            "A9F3-C21G",
            "Ω9F3-C21B",
            "A9F3-C21B-A9F3-C21B",
        ] {
            assert_eq!(read_code(typed), None, "{typed}");
        }
    }
}
