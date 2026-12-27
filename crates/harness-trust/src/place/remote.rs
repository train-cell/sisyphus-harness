//! A command on another computer, as words for `ssh` (D71). Every setting is a word of the kernel: `ssh` reads no settings, no keys and no
//! known hosts of the person, asks no agent and opens no other way.
//!
//! On the other side stands a small script of ours (`OTHER_SIDE`). It starts the command in a group of processes of its own and ends this group
//! when its own input closes. That happens when `ssh` ends, the kernel dies or this computer is gone, so none of them has to say goodbye.

use super::Refusal;
use super::command::{check_argv, check_folder};
use harness_protocol::contracts_generated::place_generated::PlaceRemote;
use std::collections::BTreeMap;
use std::fmt::Write;
use std::path::Path;

/// The files that `ssh` finds in its home.
pub const KEY: &str = "key";
pub const KNOWN_HOSTS: &str = "known_hosts";
/// What a command finds there as its `PATH`.
const PATH: &str = "PATH=/usr/bin:/bin:/usr/local/bin";
/// The other side gives up by itself so long after the time of the command. Only a lost line without a word needs it.
const LATER: u64 = 30;
/// Linux takes 128 KiB for one word, and the whole script is one.
const LONGEST: usize = 100 * 1024;

/// Runs in the `/bin/sh` of the other computer with these words: the folder, the sign, the seconds, then what `env -i` gets.
///
/// The sign says on the second stream that everything is ready. The command begins only after a line has come back, so whoever has sent none
/// knows that it has not begun. That line is a word, and after the end the word comes again, with the code. The command could find the sign
/// in the words of this very script, as every user can list them, but not the word. A program that leaves the group is not found again.
const OTHER_SIDE: &str = r#"
cd -- "$1" || exit 97
sign=$2 seconds=$3
shift 3
exec 3<&0 </dev/null
if command -v setsid >/dev/null 2>&1; then
  apart=setsid
else
  apart=
  set -m
  case $- in
    *m*) ;;
    *) echo "no group of processes can be made here: setsid is missing" >&2; exit 98 ;;
  esac
fi
echo "$sign begin" >&2
IFS= read -r word <&3 || exit 96
$apart env -i "HOME=$HOME" "$@" 3<&- &
job=$!
exec 4>&2 2>/dev/null
$apart sh -c 'sleep "$1"; kill -TERM "-$2"; sleep 5; kill -KILL "-$2"' sh "$seconds" "$job" >/dev/null 3<&- 4>&- &
clock=$!
$apart sh -c 'read -r word <&3; kill -TERM "-$1"; sleep 5; kill -KILL "-$1"; kill -KILL "-$2"' sh "$job" "$clock" >/dev/null 4>&- &
watcher=$!
exec 3<&-
wait "$job"
code=$?
kill -KILL "-$job"
for own in "$watcher" "$clock"; do kill -KILL "-$own" || kill -KILL "$own"; done
echo "
$word end $code" >&4
exit "$code"
"#;

/// One command for another computer.
#[derive(Debug, Clone, Copy)]
pub struct Remote<'a> {
    pub place: &'a PlaceRemote,
    pub argv: &'a [String],
    /// Where it starts, below the folder of the place.
    pub folder: &'a str,
    /// The time of the command.
    pub seconds: u64,
    /// A random word that nobody else can know (`sandbox::Courier`).
    pub sign: &'a str,
    /// The values of the owner for the names in `PlaceRemote::env`. A name without one is left out.
    pub values: &'a BTreeMap<String, String>,
    /// The program that carries the bytes to the relay of the kernel, with its words (`sandbox::relay`).
    pub way: &'a [String],
}

/// Everything after `ssh`, or the reason why there is no such command.
pub fn words(remote: &Remote<'_>) -> Result<Vec<String>, Refusal> {
    let place = remote.place;
    let there = other_side(remote)?;
    let settings = [
        // Nobody sits here who could answer, and a computer with another key is another computer.
        "BatchMode=yes".to_owned(),
        "StrictHostKeyChecking=yes".to_owned(),
        // The home is the private folder of this one command, and `ssh` puts it in here.
        format!("UserKnownHostsFile=${{HOME}}/{KNOWN_HOSTS}"),
        "GlobalKnownHostsFile=/dev/null".to_owned(),
        format!("HostKeyAlias={}", place.name.0),
        "UpdateHostKeys=no".to_owned(),
        "VerifyHostKeyDNS=no".to_owned(),
        "CanonicalizeHostname=no".to_owned(),
        // The one key of this place, and no other proof of who this is.
        "IdentitiesOnly=yes".to_owned(),
        format!("IdentityFile=${{HOME}}/{KEY}"),
        "IdentityAgent=none".to_owned(),
        "AddKeysToAgent=no".to_owned(),
        "PreferredAuthentications=publickey".to_owned(),
        "PasswordAuthentication=no".to_owned(),
        "KbdInteractiveAuthentication=no".to_owned(),
        "GSSAPIAuthentication=no".to_owned(),
        "HostbasedAuthentication=no".to_owned(),
        // Nothing of the other computer comes here, and nothing here is started by it.
        "ForwardAgent=no".to_owned(),
        "ForwardX11=no".to_owned(),
        "ClearAllForwardings=yes".to_owned(),
        "Tunnel=no".to_owned(),
        "ControlMaster=no".to_owned(),
        "ControlPath=none".to_owned(),
        "PermitLocalCommand=no".to_owned(),
        "ConnectTimeout=10".to_owned(),
        "ConnectionAttempts=1".to_owned(),
        // A line that is dead without a word is noticed after less than a minute.
        "ServerAliveInterval=15".to_owned(),
        "ServerAliveCountMax=3".to_owned(),
        "LogLevel=ERROR".to_owned(),
        format!("ProxyCommand={}", way(remote.way)),
    ];
    let mut found: Vec<String> = ["-F", "/dev/null", "-T"].map(str::to_owned).to_vec();
    for setting in settings {
        found.extend(["-o".to_owned(), setting]);
    }
    found.extend(["-p".to_owned(), place.port.to_string()]);
    found.extend(["-l".to_owned(), place.user.clone()]);
    found.extend(["--".to_owned(), place.host.clone(), there]);
    Ok(found)
}

/// The program between `ssh` and the relay. A shell reads this, after `ssh` has looked for its own signs in it.
fn way(words: &[String]) -> String {
    let quoted: Vec<String> = words.iter().map(|word| quoted(word)).collect();
    quoted.join(" ").replace('%', "%%")
}

/// One word for a shell. Nothing in it is read as anything else.
fn quoted(word: &str) -> String {
    format!("'{}'", word.replace('\'', r"'\''"))
}

/// What the shell of the user there gets to read. That may be any shell, so it finds only words that all of them read in the same way, and
/// gives the rest to `/bin/sh`.
fn other_side(remote: &Remote<'_>) -> Result<String, Refusal> {
    check_argv(remote.argv)?;
    check_folder(remote.folder)?;
    let Remote { place, sign, .. } = remote;
    if sign.len() != 32 || !sign.bytes().all(|byte| byte.is_ascii_alphanumeric()) {
        return Err(Refusal::new(
            "ERR_SIGN",
            "the sign of a command is a random word",
        ));
    }
    let folder = match remote.folder {
        "." => place.folder.0.clone(),
        below => format!("{}/{below}", place.folder.0),
    };
    let seconds = (remote.seconds + LATER).to_string();
    let mut words = vec![folder, (*sign).to_owned(), seconds, PATH.to_owned()];
    for name in &place.env {
        if let Some(value) = remote.values.get(&name.0) {
            words.push(format!("{}={value}", name.0));
        }
    }
    words.extend(remote.argv.iter().cloned());
    let words: Vec<String> = words.iter().map(|word| quoted(word)).collect();
    let script = plain(&format!("set -- {}{OTHER_SIDE}", words.join(" ")));
    if script.len() > LONGEST {
        let why = "the command is too long for another computer";
        return Err(Refusal::new("ERR_COMMAND", why));
    }
    Ok(format!(
        r#"exec /bin/sh -c 'eval "$(printf %b "$1")"' sh '{script}'"#
    ))
}

/// The text with every sign that some shell reads in its own way as a number for `printf %b`.
fn plain(text: &str) -> String {
    let mut found = String::with_capacity(text.len());
    for byte in text.bytes() {
        if matches!(byte, b' '..=b'~') && !matches!(byte, b'\'' | b'\\' | b'!') {
            found.push(char::from(byte));
        } else {
            // intentionally ignored: writing into a text cannot fail.
            let _ = write!(found, "\\0{byte:03o}");
        }
    }
    found
}

/// The one line of the file with the known computers.
#[must_use]
pub fn known_host(place: &PlaceRemote) -> String {
    format!("{} {}\n", place.name.0, place.host_key)
}

/// The program `ssh` of the system. A place of the person is not looked for.
pub const PROGRAM: &str = "/usr/bin/ssh";

/// The program that carries the bytes, as the kernel starts it.
#[must_use]
pub fn way_of(program: &Path, word: &str, port: u16) -> Vec<String> {
    vec![
        program.to_string_lossy().into_owned(),
        word.to_owned(),
        port.to_string(),
    ]
}
