//! What a command for a place may look like. A place has no shell of ours before it that reads the words, so they are a program and its
//! arguments. Both places have the same rule, and a person reads the words before they run.

use super::Refusal;

const MOST_WORDS: usize = 32;
const LONGEST_WORD: usize = 4096;
/// All words together. On the other computer they are one argument of a shell, and Linux takes 128 KiB for one.
const LONGEST: usize = 16 * 1024;

fn refuse(why: &str) -> Refusal {
    Refusal::new("ERR_COMMAND", why)
}

/// A program with its words, as `docker` and a shell far away take them.
pub fn check_argv(argv: &[String]) -> Result<(), Refusal> {
    let Some(program) = argv.first().filter(|program| !program.is_empty()) else {
        return Err(refuse("a command begins with a program"));
    };
    // `env` would take the second for a variable, and other programs the first for an option of their own.
    if program.starts_with('-') || program.contains('=') {
        return Err(refuse("the first word of a command is a program"));
    }
    let total: usize = argv.iter().map(String::len).sum();
    if argv.len() > MOST_WORDS
        || argv.iter().any(|word| word.len() > LONGEST_WORD)
        || total > LONGEST
    {
        return Err(refuse("the command is too long for a place"));
    }
    argv.iter().try_for_each(|word| check_signs(word))
}

/// A person says yes to what they see.
fn check_signs(word: &str) -> Result<(), Refusal> {
    let signs: Vec<char> = word.chars().collect();
    for (at, sign) in signs.iter().enumerate() {
        if *sign == '\u{7f}' || (*sign < ' ' && !matches!(sign, '\t' | '\n' | '\r')) {
            let why = "a control sign stands in the command";
            return Err(Refusal::new("ERR_CONTROL", why));
        }
        let is_joint = *sign == '\u{200d}'
            && at > 0
            && is_picture(signs[at - 1])
            && signs.get(at + 1).is_some_and(|next| is_picture(*next));
        let is_unseen = matches!(sign,
            '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{2069}' | '\u{feff}');
        if is_unseen && !is_joint {
            let why = "a sign that nobody sees stands in the command";
            return Err(Refusal::new("ERR_HIDDEN_CHARACTER", why));
        }
    }
    Ok(())
}

/// A picture, or what gives one its color. The joint between two of them makes one picture, such as a family.
const fn is_picture(sign: char) -> bool {
    matches!(sign, '\u{fe0f}' | '\u{2600}'..='\u{27bf}' | '\u{2b00}'..='\u{2bff}' | '\u{1f000}'..='\u{1faff}')
}

/// The folder where it starts, below the one of the place. A dot is that one itself.
pub fn check_folder(folder: &str) -> Result<(), Refusal> {
    let is_plain = |part: &str| !matches!(part, "" | "." | "..");
    let is_good = folder == "."
        || (folder.split('/').all(is_plain)
            && !folder.starts_with('~')
            && !folder.chars().any(char::is_control));
    if is_good {
        Ok(())
    } else {
        let why = "the folder of a command lies below the one of its place";
        Err(Refusal::new("ERR_FOLDER", why))
    }
}
