//! Luhn check digits for account numbers.

/// Digits of `text` in order. Spaces are skipped; any other character gives None.
pub fn digits_of(text: &str) -> Option<Vec<u32>> {
    let mut out = Vec::new();
    for ch in text.chars() {
        if ch == ' ' {
            continue;
        }
        out.push(ch.to_digit(10)?);
    }
    Some(out)
}

/// The Luhn check digit that completes `body`, or None when `body` is not digits.
pub fn luhn_check_digit(body: &str) -> Option<u32> {
    let digits = digits_of(body)?;
    let sum: u32 = digits
        .iter()
        .rev()
        .enumerate()
        .map(|(index, digit)| {
            if index % 2 == 0 {
                let doubled = digit * 2;
                if doubled > 9 { doubled - 9 } else { doubled }
            } else {
                *digit
            }
        })
        .sum();
    Some((10 - sum % 10) % 10)
}
