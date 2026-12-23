//! Small tokenizers for the tests: every byte is a token, and a few pairs are joined. So each count can be worked out by
//! hand. No file of a real model is needed.
#![allow(dead_code, clippy::expect_used, clippy::unwrap_used)]

use serde_json::{Value, json};
use std::fs;
use std::path::{Path, PathBuf};

/// The letter that stands for a byte in a byte-level vocabulary (the table of GPT-2).
pub fn letter_of(byte: u8) -> char {
    let printable = |b: u8| matches!(b, 33..=126 | 161..=172 | 174..=255);
    if printable(byte) {
        return char::from(byte);
    }
    let place = (0..byte).filter(|b| !printable(*b)).count() as u32;
    char::from_u32(256 + place).expect("a letter")
}

pub fn letters_of(text: &str) -> Vec<String> {
    text.bytes()
        .map(|byte| letter_of(byte).to_string())
        .collect()
}

/// The tokens of a text by the rule itself: the joins are made one after the other, over the whole text. A special token is
/// one token, and nothing is joined over it.
pub fn by_hand(words: &[&str], text: &str) -> u64 {
    let mut total = 0;
    let marked = text
        .replace("<|start|>", "\u{1}|\u{1}")
        .replace("<|end|>", "\u{1}|\u{1}");
    for (at, piece) in marked.split('\u{1}').enumerate() {
        if at % 2 == 1 {
            total += 1;
            continue;
        }
        let mut tokens = letters_of(piece);
        for word in words {
            let letters = letters_of(word);
            let mut left = letters[0].clone();
            for next in &letters[1..] {
                let mut joined = Vec::new();
                let mut rest = tokens.into_iter().peekable();
                while let Some(token) = rest.next() {
                    let pair = (token == left).then(|| rest.next_if_eq(next)).flatten();
                    joined.push(pair.map_or(token.clone(), |other| token + &other));
                }
                tokens = joined;
                left.push_str(next);
            }
        }
        total += tokens.len() as u64;
    }
    total
}

/// A byte-level BPE file that joins the bytes of each given word into one token.
pub fn tokenizer(words: &[&str]) -> Value {
    let mut vocab: Vec<String> = (0..=255_u8)
        .map(|byte| letter_of(byte).to_string())
        .collect();
    let mut merges = Vec::new();
    for word in words {
        let letters = letters_of(word);
        let mut joined = letters[0].clone();
        for next in &letters[1..] {
            merges.push(json!([joined, next]));
            joined.push_str(next);
            if !vocab.contains(&joined) {
                vocab.push(joined.clone());
            }
        }
    }
    let ids: serde_json::Map<String, Value> = vocab
        .iter()
        .enumerate()
        .map(|(id, token)| (token.clone(), json!(id)))
        .collect();
    let special = |id: usize, content: &str| {
        json!({"id": id, "content": content, "single_word": false, "lstrip": false, "rstrip": false,
            "normalized": false, "special": true})
    };
    json!({
        "version": "1.0", "truncation": null, "padding": null,
        "added_tokens": [special(vocab.len(), "<|start|>"), special(vocab.len() + 1, "<|end|>")],
        "normalizer": null,
        "pre_tokenizer": {"type": "ByteLevel", "add_prefix_space": false, "trim_offsets": true, "use_regex": false},
        "post_processor": null,
        "decoder": {"type": "ByteLevel", "add_prefix_space": true, "trim_offsets": true, "use_regex": true},
        "model": {"type": "BPE", "dropout": null, "unk_token": null, "continuing_subword_prefix": null,
            "end_of_word_suffix": null, "fuse_unk": false, "byte_fallback": false, "ignore_merges": false,
            "vocab": ids, "merges": merges}
    })
}

pub const TEMPLATE: &str = "{% for m in messages %}<|start|>{{ m.role }}\n{{ m.content }}<|end|>\n{% endfor %}{{ tools | tojson }}";

/// Writes the files of a model.
pub fn model(root: &Path, name: &str, file: &Value, template: Option<&str>) -> PathBuf {
    let folder = root.join(name);
    fs::create_dir_all(&folder).expect("a folder");
    fs::write(folder.join("tokenizer.json"), file.to_string()).expect("a tokenizer");
    let config =
        json!({"eos_token": "<|end|>", "bos_token": {"content": "<s>"}, "chat_template": template});
    fs::write(folder.join("tokenizer_config.json"), config.to_string()).expect("a configuration");
    folder
}
