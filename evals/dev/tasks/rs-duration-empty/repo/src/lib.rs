//! Parses short durations such as "45s", "2m" or "1m30s".

pub fn parse_seconds(text: &str) -> Result<u64, String> {
    let mut total: u64 = 0;
    let mut digits = String::new();
    for ch in text.chars() {
        if ch.is_ascii_digit() {
            digits.push(ch);
            continue;
        }
        let value: u64 = digits
            .parse()
            .map_err(|_| format!("no number before {ch}"))?;
        digits.clear();
        total += match ch {
            's' => value,
            'm' => value * 60,
            _ => return Err(format!("unknown unit {ch}")),
        };
    }
    if !digits.is_empty() {
        return Err("missing unit".to_string());
    }
    Ok(total)
}
