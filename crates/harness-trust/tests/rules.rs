//! Rule files: examples that run on load, the order of decisions, and what no rule can allow.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

use harness_trust::Code;
use harness_trust::paths::Access;
use harness_trust::rules::command::read_shell;
use harness_trust::rules::{RuleSet, Verdict, ring3_reason};

const HEAD: &str = "version = 1\npolicy_version = \"1.0.0\"\n";

fn load(body: &str) -> Result<RuleSet, harness_trust::TrustError> {
    RuleSet::parse(&format!("{HEAD}{body}"))
}

fn command_rule(id: &str, decision: &str, prefix: &str, fits: &str, fits_not: &str) -> String {
    format!(
        "[[command]]\nid = \"{id}\"\ndecision = \"{decision}\"\nprefix = {prefix}\nreason = \"why {id}\"\n\
         match = {fits}\nnot_match = {fits_not}\n"
    )
}

/// The verdict of a set for each part of a command, the strictest one first.
fn judge(set: &RuleSet, text: &str) -> Option<Verdict> {
    let script = read_shell(text);
    script
        .parts
        .iter()
        .filter_map(|part| set.judge_command(part))
        .map(|hit| hit.verdict)
        .max()
}

#[test]
fn a_rule_file_with_true_examples_loads() {
    let set = load(&command_rule(
        "git-read",
        "allow",
        "[\"git\", [\"status\", \"diff\"]]",
        "[\"git status\", \"git diff --stat 'α β'\"]",
        "[\"git push\", \"gitk\"]",
    ))
    .unwrap();
    let script = read_shell("git diff");
    let hit = set.judge_command(&script.parts[0]).unwrap();
    assert_eq!(
        (hit.verdict, hit.rule_id.as_str(), hit.reason.as_str()),
        (Verdict::Allow, "git-read", "why git-read")
    );
    assert!(set.judge_command(&read_shell("git log").parts[0]).is_none());
    assert_eq!(set.policy_version(), "1.0.0");
}

#[test]
fn one_wrong_example_refuses_the_whole_file() {
    let good = command_rule("good", "allow", "[\"ls\"]", "[\"ls\"]", "[\"rm\"]");
    for (fits, fits_not, example) in [
        ("[\"git stash\"]", "[\"ls\"]", "git stash"),
        ("[\"git status\"]", "[\"git status -s\"]", "git status -s"),
        // One right example does not make up for a wrong one.
        ("[\"git status\", \"hg status\"]", "[\"ls\"]", "hg status"),
    ] {
        let bad = command_rule("bad", "allow", "[\"git\", \"status\"]", fits, fits_not);
        let error = load(&format!("{good}{bad}")).unwrap_err();
        assert_eq!(error.code(), Code::RulesExample);
        assert!(
            error.message().contains("bad") && error.message().contains(example),
            "{error}"
        );
    }
    let path = "[[path]]\nid = \"env\"\ndecision = \"deny\"\nglobs = [\"**/.env\"]\nreason = \"r\"\n\
                match = [\"a/.env\"]\nnot_match = [\".env\"]\n";
    assert_eq!(load(path).unwrap_err().code(), Code::RulesExample);
}

#[test]
fn a_file_that_is_not_clear_is_refused() {
    let rule = command_rule("a", "allow", "[\"ls\"]", "[\"ls\"]", "[\"rm\"]");
    for body in [
        rule.replace("match = [\"ls\"]\n", ""),
        rule.replace("not_match = [\"rm\"]\n", ""),
        rule.replace("not_match = [\"rm\"]", "not_match = []"),
        rule.replace("match = [\"ls\"]", "match = []"),
        rule.replace("\"allow\"", "\"always\""),
        rule.replace("id = \"a\"", "id = \"A b\""),
        rule.replace("reason = \"why a\"", "reason = \" \""),
        rule.replace("prefix = [\"ls\"]", "prefix = []"),
        rule.replace("prefix = [\"ls\"]", "prefix = [\"ls\", []]"),
        rule.replace("prefix", "prefx"),
        format!("{rule}{rule}"),
        format!("{rule}colour = \"red\"\n"),
        "[[command]\n".to_owned(),
        // Nothing but a place in the project can be named.
        "[[path]]\nid = \"p\"\ndecision = \"allow\"\nglobs = [\"/etc/**\"]\nreason = \"r\"\nmatch = [\"a\"]\nnot_match = [\"b\"]\n".to_owned(),
        "[[path]]\nid = \"p\"\ndecision = \"allow\"\nglobs = [\"../x\"]\nreason = \"r\"\nmatch = [\"a\"]\nnot_match = [\"b\"]\n".to_owned(),
    ] {
        let error = load(&body).unwrap_err();
        assert_eq!(error.code(), Code::RulesInvalid, "{body}");
    }
    assert_eq!(
        RuleSet::parse("version = 2\npolicy_version = \"1.0.0\"\n")
            .unwrap_err()
            .code(),
        Code::RulesInvalid
    );
    assert_eq!(
        RuleSet::parse("version = 1\npolicy_version = \"one\"\n")
            .unwrap_err()
            .code(),
        Code::RulesInvalid
    );
    assert_eq!(RuleSet::parse("").unwrap_err().code(), Code::RulesInvalid);
}

#[test]
fn deny_beats_ask_beats_allow_wherever_it_stands() {
    let allow = command_rule(
        "allow",
        "allow",
        "[\"git\"]",
        "[\"git status\"]",
        "[\"ls\"]",
    );
    let ask = command_rule(
        "ask",
        "ask",
        "[\"git\", \"clean\"]",
        "[\"git clean\"]",
        "[\"git status\"]",
    );
    let deny = command_rule(
        "deny",
        "deny",
        "[\"git\", \"clean\", \"-f\"]",
        "[\"git clean -f\"]",
        "[\"git clean\"]",
    );
    for body in [
        format!("{allow}{ask}{deny}"),
        format!("{deny}{ask}{allow}"),
        format!("{ask}{allow}{deny}"),
    ] {
        let set = load(&body).unwrap();
        assert_eq!(judge(&set, "git status"), Some(Verdict::Allow));
        assert_eq!(judge(&set, "git clean"), Some(Verdict::Ask));
        assert_eq!(judge(&set, "git clean -f"), Some(Verdict::Deny));
        assert_eq!(
            judge(&set, "git status && git clean -f"),
            Some(Verdict::Deny)
        );
        assert_eq!(judge(&set, "ls"), None);
    }
}

#[test]
fn a_refusal_holds_for_other_spellings_and_an_allowance_does_not() {
    let deny = load(&command_rule(
        "d",
        "deny",
        "[\"git\", \"push\"]",
        "[\"git push\"]",
        "[\"git status\"]",
    ))
    .unwrap();
    for text in [
        "/usr/bin/git push",
        "./git push",
        "GIT push",
        "git -C /x push",
        "git --no-pager push",
        "git --git-dir=/x -c a=b push",
        "git --unknown value push",
        "g'i't pu\"sh\"",
        "sudo env A=1 git push",
        "echo $(git push)",
        "true; git push",
    ] {
        assert_eq!(judge(&deny, text), Some(Verdict::Deny), "{text}");
    }
    for text in [
        "git status push",
        "git log -- push",
        "git -C push status",
        "gitpush",
        "echo git push",
    ] {
        assert_eq!(judge(&deny, text), None, "{text}");
    }

    let allow = load(&command_rule(
        "a",
        "allow",
        "[\"git\", \"status\"]",
        "[\"git status\"]",
        "[\"git push\"]",
    ))
    .unwrap();
    assert_eq!(
        judge(&allow, "git status --short 'α β'"),
        Some(Verdict::Allow)
    );
    for text in [
        "/tmp/git status",
        "./git status",
        "git -C /x status",
        "git -c core.pager=x status",
        "PATH=/x git status",
        "env PATH=/x git status",
        "git status $x",
        "git status *",
        "xargs git status",
        "git $x status",
    ] {
        assert_eq!(judge(&allow, text), None, "{text}");
    }
}

#[test]
fn an_allowance_can_name_options_that_end_it() {
    let mut rule = command_rule(
        "find",
        "allow",
        "[\"find\"]",
        "[\"find . -name x\"]",
        "[\"find . -delete\"]",
    );
    rule.push_str("unless = [\"-delete\", \"-exec\", \"--output\", \"-o\"]\n");
    let set = load(&rule).unwrap();
    for text in ["find .", "find . -name '*.rs'", "find . --colour"] {
        assert_eq!(judge(&set, text), Some(Verdict::Allow), "{text}");
    }
    for text in [
        "find . -delete",
        "find . --output=x",
        "find . --output x",
        // Programs accept a long option that is cut short.
        "find . --outp=x",
        "find . -o x",
        "find . -ox",
        "find . -no x",
    ] {
        assert_eq!(judge(&set, text), None, "{text}");
    }
    // Only an allowance can have exceptions; a refusal without them is easier to read.
    let deny = rule.replace("\"allow\"", "\"deny\"");
    assert_eq!(load(&deny).unwrap_err().code(), Code::RulesInvalid);
}

#[test]
fn paths_are_judged_like_a_disk_compares_them() {
    let set = load(
        "[[path]]\nid = \"env\"\ndecision = \"deny\"\nglobs = [\"**/.env\", \"**/.env.*\"]\nunless = [\"**/.env.example\"]\n\
         reason = \"r\"\nmatch = [\".env\", \"a/.env.local\"]\nnot_match = [\"env.md\", \".env.example\"]\n\
         [[path]]\nid = \"notes\"\ndecision = \"allow\"\nglobs = [\"σημειώσεις/**\"]\naccess = [\"write\"]\n\
         reason = \"r\"\nmatch = [\"σημειώσεις/α.md\"]\nnot_match = [\"α.md\"]\n",
    )
    .unwrap();
    let verdict = |path: &str, access| set.judge_path(path, access).map(|hit| hit.verdict);
    for path in [".env", ".ENV", "a/b/.env", "a/.Env.local"] {
        assert_eq!(verdict(path, Access::Read), Some(Verdict::Deny), "{path}");
        assert_eq!(verdict(path, Access::Write), Some(Verdict::Deny), "{path}");
    }
    assert_eq!(verdict(".env.example", Access::Read), None);
    assert_eq!(
        verdict("σημειώσεις/α.md", Access::Write),
        Some(Verdict::Allow)
    );
    // The same letters with separate accents, and an allowance that is only for writing.
    assert_eq!(
        verdict("σημειω\u{301}σεις/α.md", Access::Write),
        Some(Verdict::Allow)
    );
    assert_eq!(verdict("σημειώσεις/α.md", Access::Read), None);
}

#[test]
fn nothing_of_ring3_can_be_allowed() {
    for text in [
        "git push",
        "git push origin main",
        "git -C /x push --force",
        "/usr/bin/git send-email a.patch",
        "gh pr create",
        "gh release upload v1 a",
        "npm publish",
        "pnpm -r publish",
        "yarn npm publish",
        "cargo publish",
        "cargo +nightly publish",
        "twine upload dist/*",
        "docker push x",
        "docker login",
        "sudo ls",
        "doas ls",
        "su -c ls",
        "security find-generic-password -s x",
        "gpg --export-secret-keys",
        "git credential fill",
        "gh auth token",
        "aws configure get x",
        "mail -s x a@example.com",
        "sendmail a@example.com",
        "curl -X POST https://example.com",
        "curl -d x https://example.com",
        "curl --data-binary @file https://example.com",
        "curl -T file https://example.com",
        "curl -sXPUT https://example.com",
        "wget --post-data=x https://example.com",
        "scp a host:",
        "rsync -a . host:/x",
        "ssh host ls",
        "nc example.com 80",
        "hf upload a b",
        "ollama rm x",
        "ollama push x",
        "terraform apply",
        "kubectl delete pod x",
        "mkfs.ext4 /dev/x",
        "diskutil eraseDisk x",
        "dd if=a of=/dev/disk1",
        "crontab -e",
        "launchctl load x",
    ] {
        let script = read_shell(text);
        assert!(
            script.parts.iter().any(|part| ring3_reason(part).is_some()),
            "{text} is Ring 3"
        );
        // A rule that names it does not even load.
        let word = script.parts[0].words[0].text.clone();
        let rule = command_rule(
            "wide",
            "allow",
            &format!("[\"{word}\"]"),
            &format!("['''{text}''']"),
            "[\"other\"]",
        );
        assert_eq!(
            load(&rule).unwrap_err().code(),
            Code::RulesInvalid,
            "{text}"
        );
    }
    for text in [
        "git status",
        "git log --grep push",
        "git stash push",
        "gh pr view 1",
        "gh pr list",
        "npm test",
        "npm run publish-docs",
        "cargo build",
        "docker ps",
        "curl https://example.com",
        "curl -sSfL https://example.com",
        "rsync -a a/ b/",
        "ls sudo",
        "echo git push",
        "rm a",
        "dd if=a of=b",
    ] {
        let script = read_shell(text);
        assert!(
            script.parts.iter().all(|part| ring3_reason(part).is_none()),
            "{text} is not Ring 3"
        );
    }
}

#[test]
fn the_rules_that_come_with_the_product_load_and_do_what_they_say() {
    let set = RuleSet::built_in();
    for text in [
        "git status",
        "git diff --stat",
        "ls -la",
        "cat README.md",
        "rg -n 'πρόοδος' src",
        "cargo test",
        "find . -name '*.rs'",
    ] {
        assert_eq!(judge(set, text), Some(Verdict::Allow), "{text}");
    }
    for text in [
        "git diff --output=x",
        "git diff --ext-diff",
        "find . -delete",
        "find . -fprintf x a",
        "rg --pre x a",
        "sort -o a b",
        "sort --compress-program=x a",
        "python3 -c 1",
        "git config --global a b",
    ] {
        assert_ne!(judge(set, text), Some(Verdict::Allow), "{text}");
    }
    for text in [
        "osascript -e x",
        "security dump-keychain",
        "pbpaste",
        "open https://example.com",
        "defaults read",
    ] {
        assert_eq!(judge(set, text), Some(Verdict::Deny), "{text}");
    }
    for path in [".env", "a/id_ed25519", "deploy/key.pem", ".ssh/config"] {
        let hit = set.judge_path(path, Access::Read).unwrap();
        assert_eq!(hit.verdict, Verdict::Deny, "{path}");
    }
    assert!(set.judge_path("src/lib.rs", Access::Read).is_none());
}

#[test]
fn a_rule_file_is_read_only_when_nobody_else_can_write_it() {
    use std::os::unix::fs::PermissionsExt;
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("κανόνες.toml");
    std::fs::write(
        &path,
        format!(
            "{HEAD}{}",
            command_rule("a", "allow", "[\"ls\"]", "[\"ls\"]", "[\"rm\"]")
        ),
    )
    .unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();
    assert!(RuleSet::load(&path).is_ok());
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o622)).unwrap();
    assert_eq!(RuleSet::load(&path).unwrap_err().code(), Code::RulesInvalid);
    assert_eq!(
        RuleSet::load(&folder.path().join("none"))
            .unwrap_err()
            .code(),
        Code::NotFound
    );
    let link = folder.path().join("link");
    std::os::unix::fs::symlink(&path, &link).unwrap();
    assert_eq!(RuleSet::load(&link).unwrap_err().code(), Code::RulesInvalid);
}
