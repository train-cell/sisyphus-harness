//! Programs that only start another program: `env`, `sudo`, `xargs`, `sh -c` and their relatives.

use super::folders::moved;
use super::reader::read;
use super::{Folders, MAX_DEPTH, Part, Script, Word};
use crate::text::fold;

/// How the options of a wrapper end and its command begins. An option that is not listed leaves a doubt.
struct Wrapper {
    names: &'static [&'static str],
    flags: &'static [&'static str],
    values: &'static [&'static str],
    /// Words between the options and the command, for example the time of `timeout`.
    before: usize,
}

const WRAPPERS: &[Wrapper] = &[
    Wrapper {
        names: &["sudo"],
        before: 0,
        flags: &[
            "-A",
            "-b",
            "-E",
            "-e",
            "-H",
            "-i",
            "-K",
            "-k",
            "-n",
            "-P",
            "-S",
            "-s",
            "--login",
            "--non-interactive",
            "--preserve-env",
            "--set-home",
            "--shell",
            "--stdin",
            "--askpass",
            "--background",
        ],
        values: &[
            "-u",
            "-g",
            "-h",
            "-p",
            "-C",
            "-r",
            "-t",
            "-T",
            "-U",
            "-D",
            "-R",
            "--user",
            "--group",
            "--host",
            "--prompt",
            "--chdir",
            "--chroot",
            "--preserve-env",
        ],
    },
    Wrapper {
        names: &["doas"],
        before: 0,
        flags: &["-L", "-n", "-s"],
        values: &["-u", "-C"],
    },
    Wrapper {
        names: &["pkexec"],
        before: 0,
        flags: &["--disable-internal-agent"],
        values: &["--user"],
    },
    Wrapper {
        names: &["env", "genv"],
        before: 0,
        flags: &["-i", "-", "-0", "-v", "--ignore-environment", "--null"],
        values: &["-u", "-C", "--unset", "--chdir"],
    },
    Wrapper {
        names: &["command"],
        before: 0,
        flags: &["-p"],
        values: &[],
    },
    Wrapper {
        names: &[
            "builtin",
            "noglob",
            "nocorrect",
            "nohup",
            "chronic",
            "unbuffer",
        ],
        before: 0,
        flags: &[],
        values: &[],
    },
    Wrapper {
        names: &["exec"],
        before: 0,
        flags: &["-c", "-l"],
        values: &["-a"],
    },
    Wrapper {
        names: &["nice", "gnice"],
        before: 0,
        flags: &[],
        values: &["-n", "--adjustment"],
    },
    Wrapper {
        names: &["ionice"],
        before: 0,
        flags: &["-t"],
        values: &["-c", "-n", "--class", "--classdata"],
    },
    Wrapper {
        names: &["time", "gtime"],
        before: 0,
        flags: &["-p", "-l", "-v", "-a", "-h"],
        values: &["-f", "--format"],
    },
    Wrapper {
        names: &["timeout", "gtimeout"],
        before: 1,
        flags: &[
            "-v",
            "--verbose",
            "--foreground",
            "--preserve-status",
            "-f",
            "-p",
        ],
        values: &["-k", "-s", "--kill-after", "--signal"],
    },
    Wrapper {
        names: &["stdbuf", "gstdbuf"],
        before: 0,
        flags: &[],
        values: &["-i", "-o", "-e", "--input", "--output", "--error"],
    },
    Wrapper {
        names: &["setsid"],
        before: 0,
        flags: &["-c", "-f", "-w", "--ctty", "--fork", "--wait"],
        values: &[],
    },
    Wrapper {
        names: &["caffeinate"],
        before: 0,
        flags: &["-d", "-i", "-m", "-s", "-u"],
        values: &["-t", "-w"],
    },
    Wrapper {
        names: &["xargs", "gxargs"],
        before: 0,
        flags: &[
            "-0",
            "-o",
            "-p",
            "-r",
            "-t",
            "-x",
            "--null",
            "--no-run-if-empty",
            "--verbose",
            "--interactive",
            "--exit",
        ],
        values: &[
            "-E",
            "-I",
            "-J",
            "-L",
            "-n",
            "-P",
            "-R",
            "-S",
            "-s",
            "-a",
            "-d",
            "--max-args",
            "--max-procs",
            "--max-lines",
            "--max-chars",
            "--replace",
            "--delimiter",
            "--arg-file",
            "--eof",
        ],
    },
];
const SHELLS: [&str; 8] = ["sh", "bash", "zsh", "dash", "ksh", "mksh", "ash", "rbash"];
/// The options with which each of these shells reads its text as this reader does: letters, the names behind `-o`, and long ones. Any other one
/// leaves a doubt, because it can change what a text means. With `bash +O interactive_comments -i`, and with `zsh -is`, a `#` begins no comment.
const PLAIN_LETTERS: &str = "ceflnsuvx";
pub(crate) const PLAIN_NAMES: [&str; 6] = [
    "errexit", "noglob", "nounset", "pipefail", "verbose", "xtrace",
];
const PLAIN_LONG: [&str; 4] = ["--login", "--no-rcs", "--noprofile", "--norc"];
/// Shells and helpers with a language that the reader does not know.
const FOREIGN: [&str; 9] = [
    "fish", "nu", "pwsh", "csh", "tcsh", "parallel", "script", "flock", "busybox",
];

/// After these a name in the same text can mean another program, so what comes later is not what it says.
const RENAMERS: [&str; 3] = ["alias", "hash", "enable"];
/// These can set a variable for everything that comes later.
const SETTERS: [&str; 4] = ["export", "declare", "typeset", "readonly"];
/// A shell reads the file with this name before its command.
const START_FILES: [&str; 2] = ["BASH_ENV", "ENV"];

/// Whether the part names a file that shells read first, for itself or for what comes later.
fn sets_a_start_file(part: &Part, name: &str) -> bool {
    let words = part.words.iter().filter(|_| SETTERS.contains(&name));
    let later = words.filter_map(|word| {
        word.text
            .split_once('=')
            .map(|(name, _)| name.trim_end_matches('+'))
    });
    let own = part.environment.iter().map(String::as_str);
    own.chain(later)
        .any(|variable| START_FILES.contains(&variable))
}

/// The name of a program without its folder, as a disk compares it.
pub(crate) fn program(word: &Word) -> String {
    let name = word.text.rsplit('/').next().unwrap_or(&word.text);
    fold(name)
}

/// Adds a part, and every part that it starts.
pub(super) fn unwrap(mut part: Part, depth: usize, script: &mut Script) {
    if depth > MAX_DEPTH {
        return script.doubt("the command is too long or too deeply nested to be read");
    }
    let Some(first) = part.words.first() else {
        script.parts.push(part);
        return;
    };
    if !first.fixed || first.home {
        script.doubt("the program is not a fixed word");
        script.parts.push(part);
        return;
    }
    let name = program(first);
    if sets_a_start_file(&part, &name) {
        script.doubt("a shell would read a file before its command");
    }
    if RENAMERS.contains(&name.as_str()) {
        script.doubt("it gives a name another meaning");
    }
    if let Some(wrapper) = WRAPPERS
        .iter()
        .find(|item| item.names.contains(&name.as_str()))
    {
        return open_wrapper(part, &name, wrapper, depth, script);
    }
    if SHELLS.contains(&name.as_str()) {
        return open_shell(part, depth, script);
    }
    match name.as_str() {
        "eval" | "watch" | "trap" => open_text(part, &name, depth, script),
        "find" | "gfind" => open_find(part, depth, script),
        "su" => {
            // `su -c text`: the text runs as another user.
            let text = part
                .words
                .iter()
                .skip_while(|word| word.text != "-c")
                .nth(1)
                .cloned();
            part.wrapper = text.is_some();
            let (folders, environment) = (part.folders.clone(), part.environment.clone());
            script.parts.push(part);
            script.doubt("it runs as another user");
            if let Some(text) = text {
                read_into(&text.text, folders, &environment, depth, script);
            }
        }
        other => {
            if FOREIGN.contains(&other) {
                script.doubt("it starts a program in a way that is not known");
            }
            script.parts.push(part);
        }
    }
}

/// Reads a text and gives its parts the variables that were set around it.
fn read_into(
    text: &str,
    folders: Folders,
    environment: &[String],
    depth: usize,
    script: &mut Script,
) {
    let before = script.parts.len();
    read(text, folders, depth + 1, script);
    for part in &mut script.parts[before..] {
        part.environment.splice(0..0, environment.iter().cloned());
    }
}

/// The place of the first word after the options, or nothing when an option is not known.
fn after_options(words: &[Word], wrapper: &Wrapper) -> Option<usize> {
    let mut at = 1;
    while let Some(word) = words.get(at) {
        let text = word.text.as_str();
        if !text.starts_with('-') {
            break;
        }
        if !word.fixed {
            return None;
        }
        if text == "--" {
            at += 1;
            break;
        }
        let (name, joined) = text
            .split_once('=')
            .map_or((text, false), |(name, _)| (name, true));
        let short = text.chars().take(2).collect::<String>();
        if joined && wrapper.values.contains(&name) || wrapper.flags.contains(&text) {
            at += 1;
        } else if wrapper.values.contains(&text) {
            at += 2;
        } else if text.starts_with("--") {
            return None;
        } else if wrapper.values.contains(&short.as_str())
            || text
                .chars()
                .skip(1)
                .all(|letter| wrapper.flags.contains(&format!("-{letter}").as_str()))
            || (wrapper.names.contains(&"nice") && text[1..].chars().all(|c| c.is_ascii_digit()))
        {
            // `-n5`, `-0r`, `-10`
            at += 1;
        } else {
            return None;
        }
    }
    Some(at + wrapper.before)
}

fn open_wrapper(mut part: Part, name: &str, wrapper: &Wrapper, depth: usize, script: &mut Script) {
    if name == "command"
        && part
            .words
            .get(1)
            .is_some_and(|word| matches!(word.text.as_str(), "-v" | "-V"))
    {
        // It only says where a program is.
        script.parts.push(part);
        return;
    }
    let Some(mut start) = after_options(&part.words, wrapper) else {
        script.doubt("a wrapper has an option that is not known");
        part.wrapper = true;
        script.parts.push(part);
        return;
    };
    let mut inner = part.clone();
    let folder = part.words[..start.min(part.words.len())]
        .windows(2)
        .find(|pair| {
            matches!(pair[0].text.as_str(), "-C" | "--chdir" | "-D")
                && matches!(name, "env" | "genv" | "sudo")
        });
    if let Some([_, folder]) = folder {
        inner.folders = if folder.fixed && !folder.home {
            moved(&part.folders, &folder.text)
        } else {
            Folders::Unknown
        };
    }
    if part
        .words
        .iter()
        .take(start)
        .any(|word| word.text.starts_with("--chdir="))
    {
        inner.folders = Folders::Unknown;
    }
    if matches!(name, "env" | "genv") {
        // A variable that is taken away can change which program is found, like one that is set.
        let options = part
            .words
            .iter()
            .take(start)
            .skip(1)
            .map(|word| word.text.clone());
        inner.environment.extend(options);
    }
    if matches!(name, "env" | "genv" | "sudo" | "doas") {
        while let Some((variable, _)) = part
            .words
            .get(start)
            .and_then(|word| word.text.split_once('='))
        {
            inner.environment.push(variable.to_owned());
            inner.settings.push(part.words[start].clone());
            start += 1;
        }
    }
    part.wrapper = part.words.len() > start;
    let is_wrapper = part.wrapper;
    if name == "xargs" || name == "gxargs" {
        inner.more_words = true;
    }
    if !is_wrapper && part.more_words {
        script.doubt("a program that starts others gets its command from somewhere else");
    }
    script.parts.push(part);
    if is_wrapper {
        inner.words.drain(..start);
        // The files were counted with the wrapper.
        inner.files.clear();
        unwrap(inner, depth + 1, script);
    }
}

/// `sh -c text`, `sh file`, and a shell that reads its commands from the script itself.
fn open_shell(mut part: Part, depth: usize, script: &mut Script) {
    let mut at = 1;
    let mut takes_text = false;
    while let Some(word) = part.words.get(at) {
        let text = word.text.as_str();
        if !word.fixed && text.starts_with(['-', '+', '$']) {
            script.doubt("a shell has an option that is not known");
            break;
        }
        if text == "--" || text == "-" {
            at += 1;
            break;
        }
        if !text.starts_with(['-', '+']) {
            break;
        }
        let letters = text.strip_prefix('-').filter(|rest| !rest.starts_with('-'));
        takes_text |= letters.is_some_and(|letters| letters.contains('c'));
        let has_name = !text.starts_with("--") && text.ends_with(['o', 'O']);
        let name = part.words.get(at + 1).filter(|word| has_name && word.fixed);
        let is_plain = letters.map_or(PLAIN_LONG.contains(&text), |letters| {
            let before = letters
                .strip_suffix('o')
                .filter(|_| name.is_some_and(|name| PLAIN_NAMES.contains(&name.text.as_str())));
            let mut letters = before.unwrap_or(letters).chars();
            letters.all(|letter| PLAIN_LETTERS.contains(letter))
        });
        if !is_plain {
            script.doubt("a shell has an option that is not known");
        }
        at += if has_name { 2 } else { 1 };
    }
    let (folders, environment) = (part.folders.clone(), part.environment.clone());
    if takes_text {
        part.wrapper = true;
        let text = part.words.get(at).cloned();
        script.parts.push(part);
        match text {
            Some(text) if text.fixed => read_into(&text.text, folders, &environment, depth, script),
            _ => script.doubt("a shell gets a text that is not fixed"),
        }
        return;
    }
    if part.words.len() > at {
        // A script file. What is in it is not known, so a rule has to name it.
        script.parts.push(part);
        return;
    }
    let input = part.input.take();
    part.wrapper = input.is_some();
    script.parts.push(part);
    match input {
        Some(input) => {
            if !input.fixed {
                script.doubt("a shell gets a text that is not fixed");
            }
            read_into(&input.text, folders, &environment, depth, script);
        }
        None => script.doubt("a shell reads its commands from somewhere else"),
    }
}

/// `eval words`, `trap text SIGNAL`, `watch words`: the words are read as a command once more.
fn open_text(mut part: Part, name: &str, depth: usize, script: &mut Script) {
    script.doubt("it runs a text as a command");
    let words: &[Word] = match name {
        "trap" => part.words.get(1..2).unwrap_or_default(),
        "watch" => {
            let options = Wrapper {
                names: &[],
                flags: &["-d", "-t", "-e", "-g", "-c", "-x", "-b"],
                values: &["-n", "--interval"],
                before: 0,
            };
            after_options(&part.words, &options)
                .and_then(|at| part.words.get(at..))
                .unwrap_or_default()
        }
        _ => &part.words[1..],
    };
    let text: Vec<&str> = words.iter().map(|word| word.text.as_str()).collect();
    let text = text.join(" ");
    let (folders, environment) = (part.folders.clone(), part.environment.clone());
    part.wrapper = !text.is_empty();
    script.parts.push(part);
    if !text.is_empty() {
        read_into(&text, folders, &environment, depth, script);
    }
}

/// So many commands of one `find` are read. Each is kept with the folders and the variables of the whole command.
const MAX_OF_FIND: usize = 64;

/// `find ... -exec command ;` starts a command for the files that it finds.
fn open_find(part: Part, depth: usize, script: &mut Script) {
    let mut found = Vec::new();
    let mut words = part.words.iter();
    while let Some(word) = words.next() {
        if found.len() > MAX_OF_FIND {
            script.doubt("the command is too long or too deeply nested to be read");
            break;
        }
        if matches!(word.text.as_str(), "-exec" | "-execdir" | "-ok" | "-okdir") {
            let command: Vec<Word> = words
                .by_ref()
                .take_while(|word| !matches!(word.text.as_str(), ";" | "+"))
                .cloned()
                .collect();
            found.push(command);
        }
    }
    let template = Part {
        words: Vec::new(),
        folders: part.folders.clone(),
        environment: part.environment.clone(),
        settings: part.settings.clone(),
        ..Part::default()
    };
    script.parts.push(part);
    for words in found.into_iter().filter(|words| !words.is_empty()) {
        let inner = Part {
            words,
            more_words: true,
            ..template.clone()
        };
        unwrap(inner, depth + 1, script);
    }
}
