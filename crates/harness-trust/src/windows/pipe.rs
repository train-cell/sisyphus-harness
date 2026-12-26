//! Who may talk with the kernel on Windows: the name of its pipe, who gets in, and what each side asks about the other one.
//!
//! A pipe has no folder that belongs to somebody. Every program of the computer sees its name and can take that name first, so the kernel
//! says that it wants to be the first one, and a client looks whose pipe it has met before it says a word.

use crate::error::{Code, Result, TrustError};
use crate::text::fold;
use crate::windows::names::Place;
use harness_protocol::brand::BUNDLE_ID;
use sha2::{Digest, Sha256};

/// The least trust that a program of a person has when they start it as usual (`SECURITY_MANDATORY_MEDIUM_RID`). A browser gives its pages
/// less, and so does everything that opens what comes from outside.
pub const USUAL_TRUST: u32 = 0x2000;

/// The account of a person as Windows knows it: `S-1-5-21-…` here or in a company, `S-1-12-1-…` in Entra ID.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Account(String);

impl Account {
    /// A group, a service or the system itself is refused: a kernel for everybody would act for everybody.
    pub fn new(sid: &str) -> Result<Self> {
        let is_person = ["S-1-5-21-", "S-1-12-1-"].into_iter().any(|start| {
            sid.strip_prefix(start).is_some_and(|rest| {
                let numbers: Vec<&str> = rest.split('-').collect();
                numbers.len() == 4 && numbers.iter().all(|number| is_number(number))
            })
        });
        if is_person {
            Ok(Self(sid.to_owned()))
        } else {
            Err(TrustError::new(
                Code::Denied,
                "the kernel runs for the account of a person, and this is another one",
            ))
        }
    }

    #[must_use]
    pub fn sid(&self) -> &str {
        &self.0
    }
}

/// As Windows writes it: no sign, no zero before it, and no more than a number of 32 bits.
fn is_number(text: &str) -> bool {
    text.parse::<u32>()
        .is_ok_and(|number| number.to_string() == text)
}

/// The name of the pipe of one home. It shows neither the account nor the home. Every program of the computer can read it, and one that
/// guesses both can work it out, so it tells that a kernel runs. Two homes whose names only look the same (`Place::holds`) share one name,
/// and then only one of them has a kernel.
#[must_use]
pub fn name_of(account: &Account, home: &Place) -> String {
    let mut hash = Sha256::new();
    for part in [account.sid(), &fold(&home.text())] {
        hash.update(part.as_bytes());
        hash.update([0]);
    }
    let digest: String = hash.finalize()[..16]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    format!(r"\\.\pipe\{BUNDLE_ID}.{digest}")
}

/// Who gets in, in the language of Windows for access rules: the account owns the pipe and is the only one that may use it. Whoever comes
/// from the network is refused before that, and so is a program with less trust than usual. A program in a container needs a rule of
/// its own, and there is none.
#[must_use]
pub fn rules_of(account: &Account) -> String {
    let sid = account.sid();
    format!("O:{sid}G:{sid}D:P(D;;GA;;;NU)(A;;GA;;;{sid})S:(ML;;NRNWNX;;;ME)")
}

/// What Windows says about a program.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Who {
    /// As Windows wrote it.
    pub sid: String,
    /// It runs in a container, like a command of a model.
    pub is_contained: bool,
    /// How much Windows trusts it (`TokenIntegrityLevel`).
    pub trust: u32,
    /// It came over the network.
    pub is_remote: bool,
}

/// The same question on both sides. A client asks it too: whoever took the name first would get everything that the client says.
pub fn check(ours: &Account, other: &Who) -> Result<()> {
    let why = if other.is_remote {
        "the program at the other end is on another computer"
    } else if other.sid != ours.sid() {
        "the program at the other end belongs to another account"
    } else if other.is_contained || other.trust < USUAL_TRUST {
        "the program at the other end is locked in, and what is locked in does not talk with the kernel"
    } else {
        return Ok(());
    };
    Err(TrustError::new(Code::Denied, why))
}

/// The kernel asks this about a client, with its own trust. What a kernel does, it does with all rights that it has itself.
pub fn check_guest(ours: &Account, trust: u32, other: &Who) -> Result<()> {
    check(ours, other)?;
    if other.trust < trust {
        return Err(TrustError::new(
            Code::Denied,
            "the program at the other end has fewer rights than the kernel",
        ));
    }
    Ok(())
}

/// A client asks this about the pipe itself. Windows names only the number of the program that made it. That one can end and leave the
/// pipe to another one, and then its number goes to any program of the person. The owner of the pipe stays, and only an administrator can
/// make a pipe that belongs to somebody else.
pub fn check_owner(ours: &Account, owner: &str) -> Result<()> {
    if owner == ours.sid() {
        return Ok(());
    }
    Err(TrustError::new(
        Code::Denied,
        "the pipe of the kernel belongs to another account",
    ))
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]
mod tests {
    use super::*;

    const ONE: &str = "S-1-5-21-1004336348-1177238915-682003330-1001";
    const TWO: &str = "S-1-5-21-1004336348-1177238915-682003330-1002";

    fn person(sid: &str) -> Account {
        Account::new(sid).unwrap()
    }

    #[test]
    fn a_kernel_runs_for_a_person_and_for_nobody_else() {
        for sid in [
            ONE,
            "S-1-12-1-111111111-1222222222-333333333-444444444",
            "S-1-5-21-0-0-0-500",
        ] {
            assert_eq!(person(sid).sid(), sid);
        }
        let others = [
            "S-1-1-0",
            "S-1-5-18",
            "S-1-5-19",
            "S-1-5-11",
            "S-1-5-32-544",
            "S-1-15-2-1",
            "S-1-5-21-1-2-3",
            "S-1-5-21-1-2-3-4-5",
            "S-1-5-21-1-2-3-04",
            "S-1-5-21-1-2-3-+4",
            "S-1-5-21-1-2-3-4294967296",
            "S-1-5-21-1-2-3-)(A;;GA;;;WD",
            "S-1-5-21-1-2-3-4 ",
            "s-1-5-21-1-2-3-4",
            "",
        ];
        for sid in others {
            let refused = Account::new(sid).unwrap_err();
            assert_eq!(refused.code(), Code::Denied, "{sid}");
        }
    }

    #[test]
    fn each_home_has_a_pipe_of_its_own() {
        let home = Place::new(r"C:\People\Μαρία\.home").unwrap();
        let name = name_of(&person(ONE), &home);
        let rest = name.strip_prefix(r"\\.\pipe\").unwrap();
        assert!(!rest.contains('\\') && name.len() < 256, "{name}");
        assert!(!name.contains("Μαρία") && !name.contains("1001"), "{name}");
        // The same home in another spelling is the same home.
        let again = Place::new("c:/people/ΜΑΡΊΑ/.HOME/").unwrap();
        assert_eq!(name_of(&person(ONE), &again), name);
        let second = Place::new(r"C:\People\Μαρία\.home2").unwrap();
        assert_ne!(name_of(&person(ONE), &second), name);
        assert_ne!(name_of(&person(TWO), &home), name);
    }

    #[test]
    fn only_the_account_has_a_rule_that_lets_in() {
        let rules = rules_of(&person(ONE));
        let owner = format!("O:{ONE}G:{ONE}D:P");
        assert!(rules.starts_with(&owner), "{rules}");
        let lets_in: Vec<&str> = rules
            .split(['(', ')'])
            .filter(|rule| rule.starts_with("A;"))
            .collect();
        assert_eq!(lets_in, [format!("A;;GA;;;{ONE}")]);
        // The refusal of the network stands before it, because the first rule that fits decides.
        assert!(rules.find("(D;;GA;;;NU)").unwrap() < rules.find("(A;").unwrap());
        assert!(rules.ends_with("S:(ML;;NRNWNX;;;ME)"), "{rules}");
    }

    #[test]
    fn a_client_talks_only_over_a_pipe_of_the_same_person() {
        // The kernel makes it like that, and not with the group of administrators as its owner.
        let rules = rules_of(&person(ONE));
        assert!(rules.starts_with(&format!("O:{ONE}G:")), "{rules}");
        check_owner(&person(ONE), ONE).unwrap();
        for owner in [TWO, "S-1-5-32-544", "S-1-5-18", ""] {
            let refused = check_owner(&person(ONE), owner).unwrap_err();
            assert_eq!(refused.code(), Code::Denied, "{owner}");
        }
    }

    #[test]
    fn a_kernel_with_more_rights_does_nothing_for_a_program_with_fewer() {
        let us = person(ONE);
        let client = |trust| Who {
            sid: ONE.to_owned(),
            is_contained: false,
            trust,
            is_remote: false,
        };
        const ADMINISTRATOR: u32 = 0x3000;
        for (kernel, other, is_served) in [
            (USUAL_TRUST, USUAL_TRUST, true),
            (USUAL_TRUST, ADMINISTRATOR, true),
            (ADMINISTRATOR, ADMINISTRATOR, true),
            // Whoever starts the kernel as administrator would give these rights to every program of the person.
            (ADMINISTRATOR, USUAL_TRUST, false),
            (0x4000, ADMINISTRATOR, false),
            // A kernel with less than usual trust asks no less of the others.
            (0x1000, 0x1000, false),
        ] {
            let answer = check_guest(&us, kernel, &client(other));
            assert_eq!(answer.is_ok(), is_served, "{kernel:#x} {other:#x}");
        }
        let locked_in = Who {
            is_contained: true,
            ..client(USUAL_TRUST)
        };
        assert!(check_guest(&us, USUAL_TRUST, &locked_in).is_err());
    }

    #[test]
    fn each_side_talks_only_with_a_usual_program_of_the_same_person() {
        let us = person(ONE);
        let usual = Who {
            sid: ONE.to_owned(),
            is_contained: false,
            trust: USUAL_TRUST,
            is_remote: false,
        };
        check(&us, &usual).unwrap();
        let as_administrator = Who {
            trust: 0x3000,
            ..usual.clone()
        };
        check(&us, &as_administrator).unwrap();
        let rows = [
            Who {
                sid: TWO.to_owned(),
                ..usual.clone()
            },
            Who {
                sid: String::new(),
                ..usual.clone()
            },
            Who {
                is_contained: true,
                ..usual.clone()
            },
            Who {
                trust: 0x1000,
                ..usual.clone()
            },
            Who {
                trust: 0,
                ..usual.clone()
            },
            Who {
                is_remote: true,
                ..usual
            },
        ];
        for other in rows {
            let refused = check(&us, &other).unwrap_err();
            assert_eq!(refused.code(), Code::Denied, "{other:?}");
        }
    }
}
