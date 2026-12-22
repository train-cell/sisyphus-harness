//! Strict reader of JSON text (ADR 0001). It refuses what `serde_json` accepts silently.
//!
//! Duplicate keys, NaN and Infinity, numbers that overflow a double or have more than 1000 characters,
//! lone surrogates, nesting deeper than 64 levels and text above the caller's size limit are all errors.
//! The first error wins.
//! Integral numbers within the safe range become integers; every other number becomes a double.

use crate::error::{Code, ContractError};
use crate::rules::{SAFE_MAX, number_value};
use serde_json::{Map, Number, Value};

pub const MAX_DEPTH: usize = 64;

/// The usual size limit: 4 MiB, the largest line of the kernel protocol.
pub const DEFAULT_MAX_BYTES: usize = 4 << 20;

/// The longest number literal. A double needs far fewer, and the languages differ about huge ones.
pub const MAX_NUMBER_LENGTH: usize = 1000;

/// Reads one JSON value. Errors carry a code from ADR 0001 and an empty path.
pub fn parse_strict(text: &str, max_bytes: usize) -> Result<Value, ContractError> {
    if text.len() > max_bytes {
        return Err(ContractError::new(
            Code::JsonSize,
            "",
            format!("text is larger than {max_bytes} bytes"),
        ));
    }
    let mut reader = Reader { text, pos: 0 };
    let value = reader.value(0)?;
    reader.skip_whitespace();
    if reader.pos != text.len() {
        return Err(syntax("text continues after the value"));
    }
    Ok(value)
}

fn syntax(message: &str) -> ContractError {
    ContractError::new(Code::JsonSyntax, "", message)
}

fn depth_error() -> ContractError {
    ContractError::new(
        Code::JsonDepth,
        "",
        format!("nested deeper than {MAX_DEPTH} levels"),
    )
}

fn number_error(message: &str) -> ContractError {
    ContractError::new(Code::JsonNumber, "", message)
}

fn unicode_error(message: &str) -> ContractError {
    ContractError::new(Code::JsonUnicode, "", message)
}

struct Reader<'a> {
    text: &'a str,
    pos: usize,
}

impl Reader<'_> {
    fn rest(&self) -> &str {
        self.text.get(self.pos..).unwrap_or("")
    }

    fn peek(&self) -> Option<u8> {
        self.text.as_bytes().get(self.pos).copied()
    }

    fn skip_whitespace(&mut self) {
        while let Some(b' ' | b'\t' | b'\n' | b'\r') = self.peek() {
            self.pos += 1;
        }
    }

    fn value(&mut self, enclosing: usize) -> Result<Value, ContractError> {
        self.skip_whitespace();
        match self.peek() {
            Some(b'{') => self.object(enclosing + 1),
            Some(b'[') => self.array(enclosing + 1),
            Some(b'"') => self.string().map(Value::String),
            Some(b't') => self.word("true", Value::Bool(true)),
            Some(b'f') => self.word("false", Value::Bool(false)),
            Some(b'n') => self.word("null", Value::Null),
            Some(b'-' | b'0'..=b'9') => self.number(),
            _ if self.rest().starts_with("NaN") || self.rest().starts_with("Infinity") => {
                Err(number_error("NaN and Infinity are not JSON numbers"))
            }
            _ => Err(syntax("a value is expected here")),
        }
    }

    fn word(&mut self, literal: &str, value: Value) -> Result<Value, ContractError> {
        if !self.rest().starts_with(literal) {
            return Err(syntax("a literal is misspelled"));
        }
        self.pos += literal.len();
        Ok(value)
    }

    fn object(&mut self, depth: usize) -> Result<Value, ContractError> {
        if depth > MAX_DEPTH {
            return Err(depth_error());
        }
        self.pos += 1;
        let mut map = Map::new();
        self.skip_whitespace();
        if self.peek() == Some(b'}') {
            self.pos += 1;
            return Ok(Value::Object(map));
        }
        loop {
            self.skip_whitespace();
            if self.peek() != Some(b'"') {
                return Err(syntax("an object key is expected here"));
            }
            let key = self.string()?;
            if map.contains_key(&key) {
                return Err(ContractError::new(
                    Code::JsonDuplicateKey,
                    "",
                    "the same key appears twice",
                ));
            }
            self.skip_whitespace();
            if self.peek() != Some(b':') {
                return Err(syntax("a colon is expected after a key"));
            }
            self.pos += 1;
            let value = self.value(depth)?;
            map.insert(key, value);
            self.skip_whitespace();
            match self.peek() {
                Some(b'}') => {
                    self.pos += 1;
                    return Ok(Value::Object(map));
                }
                Some(b',') => self.pos += 1,
                _ => return Err(syntax("a comma or a closing brace is expected")),
            }
        }
    }

    fn array(&mut self, depth: usize) -> Result<Value, ContractError> {
        if depth > MAX_DEPTH {
            return Err(depth_error());
        }
        self.pos += 1;
        let mut items = Vec::new();
        self.skip_whitespace();
        if self.peek() == Some(b']') {
            self.pos += 1;
            return Ok(Value::Array(items));
        }
        loop {
            items.push(self.value(depth)?);
            self.skip_whitespace();
            match self.peek() {
                Some(b']') => {
                    self.pos += 1;
                    return Ok(Value::Array(items));
                }
                Some(b',') => self.pos += 1,
                _ => return Err(syntax("a comma or a closing bracket is expected")),
            }
        }
    }

    fn string(&mut self) -> Result<String, ContractError> {
        self.pos += 1;
        let mut out = String::new();
        loop {
            let Some(ch) = self.rest().chars().next() else {
                return Err(syntax("the string is not closed"));
            };
            match ch {
                '"' => {
                    self.pos += 1;
                    return Ok(out);
                }
                '\\' => out.push(self.escape()?),
                c if (c as u32) < 0x20 => {
                    return Err(syntax("a control character must be escaped"));
                }
                c => {
                    out.push(c);
                    self.pos += c.len_utf8();
                }
            }
        }
    }

    fn escape(&mut self) -> Result<char, ContractError> {
        let simple = match self.text.as_bytes().get(self.pos + 1).copied() {
            Some(b'"') => '"',
            Some(b'\\') => '\\',
            Some(b'/') => '/',
            Some(b'b') => '\u{8}',
            Some(b'f') => '\u{c}',
            Some(b'n') => '\n',
            Some(b'r') => '\r',
            Some(b't') => '\t',
            Some(b'u') => return self.unicode_escape(),
            _ => return Err(syntax("an unknown escape")),
        };
        self.pos += 2;
        Ok(simple)
    }

    fn unicode_escape(&mut self) -> Result<char, ContractError> {
        let unit = self.hex4(self.pos + 2)?;
        self.pos += 6;
        if (0xDC00..=0xDFFF).contains(&unit) {
            return Err(unicode_error("a lone low surrogate"));
        }
        if !(0xD800..=0xDBFF).contains(&unit) {
            return char::from_u32(unit).ok_or_else(|| unicode_error("not a character"));
        }
        if self.text.as_bytes().get(self.pos..self.pos + 2) != Some(b"\\u".as_slice()) {
            return Err(unicode_error("a high surrogate needs a low one"));
        }
        let low = self.hex4(self.pos + 2)?;
        if !(0xDC00..=0xDFFF).contains(&low) {
            return Err(unicode_error("a high surrogate needs a low one"));
        }
        self.pos += 6;
        let code = 0x10000 + ((unit - 0xD800) << 10) + (low - 0xDC00);
        char::from_u32(code).ok_or_else(|| unicode_error("not a character"))
    }

    fn hex4(&self, start: usize) -> Result<u32, ContractError> {
        let digits = self.text.as_bytes().get(start..start + 4).unwrap_or(&[]);
        if digits.len() != 4 || !digits.iter().all(u8::is_ascii_hexdigit) {
            return Err(syntax("a \\u escape needs four hex digits"));
        }
        let text = std::str::from_utf8(digits).unwrap_or("");
        u32::from_str_radix(text, 16).map_err(|_| syntax("a \\u escape needs four hex digits"))
    }

    fn number(&mut self) -> Result<Value, ContractError> {
        if self.rest().starts_with("-Infinity") {
            return Err(number_error("-Infinity is not a JSON number"));
        }
        let bytes = self.text.as_bytes();
        let start = self.pos;
        let mut end = start;
        if bytes.get(end) == Some(&b'-') {
            end += 1;
        }
        end = integer_end(bytes, end);
        if end == start || (end == start + 1 && bytes[start] == b'-') {
            return Err(syntax("a digit is expected"));
        }
        if bytes.get(end) == Some(&b'.') {
            let next = run_end(bytes, end + 1);
            if next == end + 1 {
                return Err(syntax("a digit is expected after the point"));
            }
            end = next;
        }
        if matches!(bytes.get(end), Some(b'e' | b'E')) {
            end += 1;
            if matches!(bytes.get(end), Some(b'+' | b'-')) {
                end += 1;
            }
            let next = run_end(bytes, end);
            if next == end {
                return Err(syntax("a digit is expected in the exponent"));
            }
            end = next;
        }
        if end - start > MAX_NUMBER_LENGTH {
            return Err(number_error("the number has too many characters"));
        }
        self.pos = end;
        let number: f64 = self.text[start..end]
            .parse()
            .map_err(|_| syntax("not a number"))?;
        if !number.is_finite() {
            return Err(number_error("the number is larger than a double"));
        }
        let number =
            Number::from_f64(number).ok_or_else(|| number_error("the number is not finite"))?;
        Ok(whole_number(&number).map_or(Value::Number(number), Value::from))
    }
}

/// The integer that a number without a fraction stands for, inside the safe range: `1.0` is 1, `-0.0` is 0.
#[must_use]
pub fn whole_number(number: &Number) -> Option<i64> {
    let number = number_value(number);
    (number.fract() == 0.0 && number.abs() <= SAFE_MAX).then_some(number as i64)
}

/// The end of the integer part: a single zero, or a run of digits, as JSON allows.
fn integer_end(bytes: &[u8], start: usize) -> usize {
    if bytes.get(start) == Some(&b'0') {
        return start + 1;
    }
    run_end(bytes, start)
}

fn run_end(bytes: &[u8], start: usize) -> usize {
    let mut end = start;
    while bytes.get(end).is_some_and(u8::is_ascii_digit) {
        end += 1;
    }
    end
}

#[cfg(test)]
mod tests {
    use super::*;

    fn code_of(text: &str) -> Code {
        match parse_strict(text, 1 << 20) {
            Err(error) => error.code,
            Ok(value) => panic!("expected an error, got {value}"),
        }
    }

    #[test]
    fn refuses_duplicate_keys_nan_and_overflow() {
        assert_eq!(code_of(r#"{"a":1,"a":2}"#), Code::JsonDuplicateKey);
        assert_eq!(code_of(r#"{"a":NaN}"#), Code::JsonNumber);
        assert_eq!(code_of("1e400"), Code::JsonNumber);
        assert_eq!(code_of("-Infinity"), Code::JsonNumber);
    }

    #[test]
    fn refuses_bad_text_and_surrogates() {
        assert_eq!(code_of("[1,]"), Code::JsonSyntax);
        assert_eq!(code_of("01"), Code::JsonSyntax);
        assert_eq!(code_of(r#""\ud800""#), Code::JsonUnicode);
        assert_eq!(code_of(r#""\udc00""#), Code::JsonUnicode);
        assert_eq!(code_of("\"a\nb\""), Code::JsonSyntax);
    }

    #[test]
    fn depth_is_limited_to_sixty_four_containers() {
        let ok = format!("{}{}", "[".repeat(64), "]".repeat(64));
        assert!(parse_strict(&ok, 1 << 20).is_ok());
        let deep = format!("{}{}", "[".repeat(65), "]".repeat(65));
        assert_eq!(code_of(&deep), Code::JsonDepth);
    }

    #[test]
    fn size_is_checked_before_reading() {
        let error = parse_strict("[1,2,3]", 3).err();
        assert_eq!(error.map(|e| e.code), Some(Code::JsonSize));
    }

    #[test]
    fn greek_emoji_and_pairs_are_read() {
        let value = parse_strict(r#""ελληνικα 🙂 \ud83d\ude00""#, 1 << 20).ok();
        assert_eq!(value, Some(Value::String("ελληνικα 🙂 😀".into())));
    }

    #[test]
    fn whole_numbers_become_integers() {
        let value = parse_strict("[1.0, -0, 2.5]", 1 << 20).ok();
        assert_eq!(value.map(|v| v.to_string()), Some("[1,0,2.5]".to_string()));
    }
}
