//! Run-length encoding for short text.

/// Encodes runs of one character as the count then the character, e.g. "aaab" becomes "3a1b".
pub fn rle_encode(text: &str) -> String {
    let mut out = String::new();
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        let mut count = 1;
        while chars.peek() == Some(&ch) {
            chars.next();
            count += 1;
        }
        out.push_str(&format!("{count}{ch}"));
    }
    out
}
