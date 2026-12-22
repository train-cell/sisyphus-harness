//! Canonical JSON (ADR 0001): keys sorted by code point, no spaces, numbers in ECMAScript form.
//!
//! The same value gives the same bytes in Rust, TypeScript and Python. Digests are taken over these bytes.

use crate::rules::number_value;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fmt::Write as _;

/// The canonical text of a value.
#[must_use]
pub fn canonical_json(value: &Value) -> String {
    let mut out = String::new();
    write_value(value, &mut out);
    out
}

/// The SHA-256 of the canonical text, as 64 lowercase hexadecimal digits.
#[must_use]
pub fn canonical_sha256(value: &Value) -> String {
    let digest = Sha256::digest(canonical_json(value).as_bytes());
    digest
        .iter()
        .fold(String::with_capacity(64), |mut text, byte| {
            let _ = write!(text, "{byte:02x}");
            text
        })
}

fn write_value(value: &Value, out: &mut String) {
    match value {
        Value::Null => out.push_str("null"),
        Value::Bool(flag) => out.push_str(if *flag { "true" } else { "false" }),
        Value::Number(number) => out.push_str(&number_text(number_value(number))),
        Value::String(text) => write_string(text, out),
        Value::Array(items) => {
            out.push('[');
            for (index, item) in items.iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                write_value(item, out);
            }
            out.push(']');
        }
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            out.push('{');
            for (index, key) in keys.iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                write_string(key, out);
                out.push(':');
                if let Some(item) = map.get(*key) {
                    write_value(item, out);
                }
            }
            out.push('}');
        }
    }
}

/// A text as JSON.stringify writes it: short escapes for the controls that have one, `\u00xx` for the rest.
fn write_string(text: &str, out: &mut String) {
    out.push('"');
    for character in text.chars() {
        match character {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{8}' => out.push_str("\\b"),
            '\u{c}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            control if (control as u32) < 0x20 => {
                let _ = write!(out, "\\u{:04x}", control as u32);
            }
            other => out.push(other),
        }
    }
    out.push('"');
}

/// ECMAScript `Number::toString`: the shortest digits that read back to the same double.
#[must_use]
pub fn number_text(number: f64) -> String {
    if number == 0.0 {
        return "0".to_owned();
    }
    let sign = if number < 0.0 { "-" } else { "" };
    let (digits, exponent) = shortest_digits(number.abs());
    let k = digits.len() as i64;
    let n = exponent + k;
    let body = if k <= n && n <= 21 {
        format!("{digits}{}", "0".repeat((n - k) as usize))
    } else if 0 < n && n <= 21 {
        let (whole, fraction) = digits.split_at(n as usize);
        format!("{whole}.{fraction}")
    } else if -6 < n && n <= 0 {
        format!("0.{}{digits}", "0".repeat((-n) as usize))
    } else {
        let e = n - 1;
        let sign_of_exponent = if e >= 0 { "+" } else { "-" };
        let (first, rest) = digits.split_at(1);
        let mantissa = if rest.is_empty() {
            first.to_owned()
        } else {
            format!("{first}.{rest}")
        };
        format!("{mantissa}e{sign_of_exponent}{}", e.abs())
    };
    format!("{sign}{body}")
}

/// The digits of the shortest round-trip form, without trailing zeros, and the power of ten of the last digit.
///
/// Several texts of that length can read back to the same double. ECMAScript takes the nearest one, and the
/// even one when two are equally near. Rust rounds such a tie up, so the nearest text is computed again with a
/// fixed number of digits, which rounds a tie to even. At a power of two the nearest text may not read back;
/// then the shortest one stays.
fn shortest_digits(number: f64) -> (String, i64) {
    let shortest = format!("{number:e}");
    let decimals = shortest
        .bytes()
        .take_while(|byte| *byte != b'e')
        .filter(u8::is_ascii_digit)
        .count()
        - 1;
    let nearest = format!("{number:.decimals$e}");
    let scientific = if nearest.parse() == Ok(number) {
        nearest
    } else {
        shortest
    };
    let (mantissa, exponent_text) = scientific
        .split_once('e')
        .unwrap_or((scientific.as_str(), "0"));
    let exponent: i64 = exponent_text.parse().unwrap_or(0);
    let all: String = mantissa.chars().filter(char::is_ascii_digit).collect();
    let last_power = exponent - (all.len() as i64 - 1);
    let stripped = all.trim_end_matches('0');
    let zeros = (all.len() - stripped.len()) as i64;
    (stripped.to_owned(), last_power + zeros)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn numbers_follow_ecmascript() {
        assert_eq!(number_text(1.0), "1");
        assert_eq!(number_text(-0.0), "0");
        assert_eq!(number_text(0.1), "0.1");
        assert_eq!(number_text(1e21), "1e+21");
        assert_eq!(number_text(1e20), "100000000000000000000");
        assert_eq!(number_text(1.5e-7), "1.5e-7");
        assert_eq!(number_text(0.000001), "0.000001");
        assert_eq!(number_text(123.456), "123.456");
    }

    /// Two shortest forms are equally near. ECMAScript takes the even digit, and so do V8 and Python.
    #[test]
    fn a_tie_between_two_shortest_forms_takes_the_even_digit() {
        assert_eq!(
            number_text(3_602_879_701_896_397.0 / 4.0),
            "900719925474099.2"
        );
        assert_eq!(
            number_text(-3_602_879_701_896_399.0 / 4.0),
            "-900719925474099.8"
        );
        assert_eq!(number_text(2_251_799_813_685_248.5), "2251799813685248.5");
        assert_eq!(number_text(5e-324), "5e-324");
        assert_eq!(number_text(f64::MAX), "1.7976931348623157e+308");
        assert_eq!(number_text(9.5367431640625e-7), "9.5367431640625e-7");
    }

    #[test]
    fn keys_are_sorted_and_strings_escaped() {
        let value = json!({"b": [1, "x\u{1}"], "a": null});
        assert_eq!(
            canonical_json(&value),
            "{\"a\":null,\"b\":[1,\"x\\u0001\"]}"
        );
    }

    #[test]
    fn digest_of_the_canonical_text() {
        assert_eq!(
            canonical_sha256(&json!({})),
            "44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a"
        );
    }
}
