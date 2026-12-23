//! Parses sizes such as "512B", "2KB" or "1MB" into bytes.

pub fn to_bytes(text: &str) -> Option<u64> {
    let split = text.find(|c: char| !c.is_ascii_digit())?;
    let (digits, unit) = text.split_at(split);
    let value: u64 = digits.parse().ok()?;
    match unit {
        "B" => Some(value),
        "KB" => Some(value * 1000),
        "MB" => Some(value * 1_000_000),
        _ => None,
    }
}
