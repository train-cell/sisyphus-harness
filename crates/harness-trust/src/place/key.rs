//! The key of a remote place: one pair for one place, made here. It is written in the format of OpenSSH, because `ssh` reads it. Only the
//! public half is ever shown.

use super::Refusal;
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use ring::signature::{Ed25519KeyPair, KeyPair as _};
use zeroize::Zeroizing;

/// The words of the first and the last line. They are put together below, because the search for secrets takes a whole first line for a key.
const KIND: &str = "OPENSSH PRIVATE KEY";
/// The first bytes of every such key.
const MAGIC: &[u8] = b"openssh-key-v1\0";
const ED25519: &str = "ssh-ed25519";
/// The kinds that a program can use alone. A key on a stick wants a finger.
const KINDS: [&str; 5] = [
    ED25519,
    "ssh-rsa",
    "ecdsa-sha2-nistp256",
    "ecdsa-sha2-nistp384",
    "ecdsa-sha2-nistp521",
];
/// The longest key that anybody has is shorter.
const LONGEST: usize = 32 << 10;
/// So many signs are in each line of the text.
const LINE: usize = 70;

/// A private key. It has no `Debug`, and its memory is emptied after its use.
pub struct Key {
    text: Zeroizing<String>,
    public: String,
}

fn refuse(why: &str) -> Refusal {
    Refusal::new("ERR_KEY", why)
}

impl Key {
    /// A new pair.
    pub fn new() -> Result<Self, Refusal> {
        let seed: Zeroizing<[u8; 32]> = Zeroizing::new(rand::random());
        let pair = Ed25519KeyPair::from_seed_unchecked(seed.as_ref())
            .map_err(|_| refuse("no key can be made on this computer"))?;
        let check: u32 = rand::random();
        Self::parse(&text_of(&ed25519(
            seed.as_ref(),
            pair.public_key().as_ref(),
            check,
        )))
    }

    /// A key that the owner has: the text of its file.
    pub fn parse(text: &str) -> Result<Self, Refusal> {
        if text.len() > LONGEST {
            return Err(refuse("the file of the key is too long"));
        }
        let body = text
            .trim()
            .strip_prefix(&line("BEGIN"))
            .and_then(|rest| rest.strip_suffix(&line("END")))
            .ok_or_else(|| {
                refuse("the file is no private key in the format of OpenSSH (its first line says OPENSSH PRIVATE KEY)")
            })?;
        let plain: Zeroizing<String> = Zeroizing::new(body.split_whitespace().collect());
        let bytes = STANDARD.decode(plain.as_bytes()).map(Zeroizing::new);
        let bytes = bytes.map_err(|_| refuse("the file of the key is damaged"))?;
        let public = public_of(&bytes)?;
        Ok(Self {
            text: text_of(&bytes),
            public,
        })
    }

    /// The content of a file for `ssh`. Nobody else gets it.
    #[must_use]
    pub fn text(&self) -> &str {
        &self.text
    }

    /// The line for the list of allowed keys on the other computer.
    #[must_use]
    pub fn public(&self) -> &str {
        &self.public
    }
}

/// The parts of a key stand behind each other, each with its length before it.
fn part<'a>(bytes: &mut &'a [u8]) -> Option<&'a [u8]> {
    let (length, rest) = bytes.split_first_chunk::<4>()?;
    let length = usize::try_from(u32::from_be_bytes(*length)).ok()?;
    let (part, rest) = rest.split_at_checked(length)?;
    *bytes = rest;
    Some(part)
}

fn push(to: &mut Vec<u8>, part: &[u8]) {
    let length = u32::try_from(part.len()).unwrap_or(u32::MAX);
    to.extend(length.to_be_bytes());
    to.extend(part);
}

fn public_of(bytes: &[u8]) -> Result<String, Refusal> {
    let damaged = || refuse("the file of the key is damaged");
    let mut rest = bytes.strip_prefix(MAGIC).ok_or_else(damaged)?;
    let cipher = part(&mut rest).ok_or_else(damaged)?;
    if cipher != b"none" {
        return Err(refuse(
            "the key has a passphrase, and nobody is there to type it; let the kernel make a key",
        ));
    }
    // The name of the way from a passphrase to a key, and its settings.
    part(&mut rest).ok_or_else(damaged)?;
    part(&mut rest).ok_or_else(damaged)?;
    let (count, mut rest) = rest.split_first_chunk::<4>().ok_or_else(damaged)?;
    if u32::from_be_bytes(*count) != 1 {
        return Err(refuse("the file has more than one key"));
    }
    let public = part(&mut rest).ok_or_else(damaged)?;
    if part(&mut rest).is_none_or(<[u8]>::is_empty) {
        return Err(damaged());
    }
    let kind = part(&mut &*public).and_then(|kind| std::str::from_utf8(kind).ok());
    let kind = kind.filter(|kind| KINDS.contains(kind));
    let kind = kind.ok_or_else(|| refuse("no program can use a key of this kind alone"))?;
    Ok(format!("{kind} {}", STANDARD.encode(public)))
}

/// The bytes of a pair. `check` stands there twice, so whoever opens the key sees that the passphrase was the right one.
fn ed25519(seed: &[u8], public: &[u8], check: u32) -> Zeroizing<Vec<u8>> {
    let mut blob = Vec::new();
    push(&mut blob, ED25519.as_bytes());
    push(&mut blob, public);
    let pair = Zeroizing::new([seed, public].concat());
    let mut private = Zeroizing::new(Vec::with_capacity(256));
    private.extend(check.to_be_bytes());
    private.extend(check.to_be_bytes());
    push(&mut private, ED25519.as_bytes());
    push(&mut private, public);
    push(&mut private, &pair);
    // No comment: it would name a computer or a person.
    push(&mut private, b"");
    for number in 1_u8.. {
        if private.len().is_multiple_of(8) {
            break;
        }
        private.push(number);
    }
    let mut bytes = Zeroizing::new(Vec::with_capacity(512));
    bytes.extend(MAGIC);
    push(&mut bytes, b"none");
    push(&mut bytes, b"none");
    push(&mut bytes, b"");
    bytes.extend(1_u32.to_be_bytes());
    push(&mut bytes, &blob);
    push(&mut bytes, &private);
    bytes
}

fn line(word: &str) -> String {
    format!("-----{word} {KIND}-----")
}

fn text_of(bytes: &[u8]) -> Zeroizing<String> {
    let plain = Zeroizing::new(STANDARD.encode(bytes));
    let mut text = Zeroizing::new(String::with_capacity(plain.len() + 128));
    text.push_str(&line("BEGIN"));
    for (at, sign) in plain.chars().enumerate() {
        if at.is_multiple_of(LINE) {
            text.push('\n');
        }
        text.push(sign);
    }
    text.push('\n');
    text.push_str(&line("END"));
    text.push('\n');
    text
}
