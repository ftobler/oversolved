//! Byte-exact `stableJson`: the serializer `kernel/builderHash.ts` uses for
//! every content hash.
//!
//! Keys follow JavaScript's own property order: canonical array-index keys
//! first in numeric order, then every other key in UTF-16 code-unit order (not
//! Rust's UTF-8 byte order: a non-BMP key starts with a high surrogate and
//! sorts before a BMP key above U+E000). Arrays keep their order, strings escape
//! as `JSON.stringify` escapes them, and numbers print as
//! `Number.prototype.toString` prints them.
//!
//! `stableJson` in TypeScript also normalises a `Map` to a sorted-key object
//! and lets `JSON.stringify` drop undefined-valued object keys. `serde_json`
//! has neither a Map nor undefined, so the Rust side has no equivalent step: a
//! document type must express a map as an object and omit an absent optional
//! field with `skip_serializing_if = "Option::is_none"`. A lone surrogate
//! escape is the one accepted divergence: Rust strings cannot hold one, so the
//! parser refuses it while JavaScript would hash it as `\udxxx`; no Oversolved
//! document contains one.

use std::fmt::Write as _;

use serde_json::Value;

pub fn stable_json(value: &Value) -> String {
    let mut out = String::new();
    write_value(value, &mut out);
    out
}

fn write_value(value: &Value, out: &mut String) {
    match value {
        Value::Null => out.push_str("null"),
        Value::Bool(true) => out.push_str("true"),
        Value::Bool(false) => out.push_str("false"),
        Value::Number(number) => write_number(number, out),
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
            keys.sort_by(|a, b| compare_keys(a, b));
            out.push('{');
            for (index, key) in keys.into_iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                write_string(key, out);
                out.push(':');
                write_value(&map[key], out);
            }
            out.push('}');
        }
    }
}

/// JavaScript's own property order for a plain object: canonical array-index
/// keys first in numeric order, then every other key in insertion order. The
/// insertion order `stableJson` gives is the UTF-16 sort, so this reproduces
/// what `JSON.stringify` emits after its replacer built the sorted object.
fn compare_keys(a: &str, b: &str) -> std::cmp::Ordering {
    match (array_index(a), array_index(b)) {
        (Some(left), Some(right)) => left.cmp(&right),
        (Some(_), None) => std::cmp::Ordering::Less,
        (None, Some(_)) => std::cmp::Ordering::Greater,
        (None, None) => a.encode_utf16().cmp(b.encode_utf16()),
    }
}

/// A canonical array-index key: `0` or a decimal integer up to 2^32 - 2 with no
/// leading zero. ECMAScript enumerates exactly these before string keys.
fn array_index(key: &str) -> Option<u32> {
    if key.is_empty() || (key.len() > 1 && key.starts_with('0')) {
        return None;
    }
    if !key.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let value: u64 = key.parse().ok()?;
    (value <= 4_294_967_294).then_some(value as u32)
}

fn write_number(number: &serde_json::Number, out: &mut String) {
    // Always through f64: JavaScript parses every JSON number as a double, so
    // 9007199254740993 reads back as 9007199254740992 there. Writing serde_json's
    // exact u64 would make the two doc hashes disagree on an integer above 2^53.
    if let Some(value) = number.as_f64() {
        out.push_str(&format_number(value));
    } else {
        // serde_json holds an f64-capable shape for every number it parses;
        // this arm only keeps the formatter total for a future exotic Number.
        out.push_str("null");
    }
}

/// `Number.prototype.toString` for a finite double, and `null` for the values
/// `JSON.stringify` maps to null (NaN and both infinities).
pub fn format_number(value: f64) -> String {
    if value == 0.0 {
        // Covers -0 as well: JSON has no negative zero.
        return "0".to_string();
    }
    if !value.is_finite() {
        return "null".to_string();
    }
    let negative = value < 0.0;
    let magnitude = value.abs();

    // Rust's lower-exponential form is the shortest round-tripping mantissa,
    // the same digit sequence ECMAScript's algorithm chooses. Only the decimal
    // placement differs, and the branches below apply ECMAScript's rules.
    let exponential = format!("{magnitude:e}");
    let (mantissa, exponent) = exponential
        .split_once('e')
        .expect("lower-exponential format always has an exponent");
    let exponent: i32 = exponent.parse().expect("exponent is an integer");
    let digits: String = mantissa.chars().filter(|c| *c != '.').collect();
    let k = digits.len() as i32;
    let n = exponent + 1;

    let mut out = String::new();
    if negative {
        out.push('-');
    }
    if k <= n && n <= 21 {
        out.push_str(&digits);
        out.extend(std::iter::repeat_n('0', (n - k) as usize));
    } else if 0 < n && n <= 21 {
        let split = n as usize;
        out.push_str(&digits[..split]);
        out.push('.');
        out.push_str(&digits[split..]);
    } else if -6 < n && n <= 0 {
        out.push_str("0.");
        out.extend(std::iter::repeat_n('0', (-n) as usize));
        out.push_str(&digits);
    } else {
        let first = &digits[..1];
        out.push_str(first);
        if k > 1 {
            out.push('.');
            out.push_str(&digits[1..]);
        }
        out.push('e');
        let e = n - 1;
        out.push(if e < 0 { '-' } else { '+' });
        let _ = write!(out, "{}", e.abs());
    }
    out
}

fn write_string(text: &str, out: &mut String) {
    out.push('"');
    for ch in text.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{08}' => out.push_str("\\b"),
            '\u{0c}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            ch if (ch as u32) < 0x20 => {
                let _ = write!(out, "\\u{:04x}", ch as u32);
            }
            ch => out.push(ch),
        }
    }
    out.push('"');
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn sorts_keys_by_utf16_not_utf8() {
        // U+10000 is a surrogate pair starting D800, so it sorts before U+E000
        // in JavaScript; UTF-8 byte order would put it after. This is the case
        // the shared fixture pins.
        let value = json!({ "\u{e000}": 1, "\u{10000}": 2 });
        assert_eq!(stable_json(&value), "{\"\u{10000}\":2,\"\u{e000}\":1}");
    }

    #[test]
    fn emits_array_index_keys_first_like_javascript() {
        let value = json!({
            "10": 1,
            "9": 2,
            "a": 3,
            "-1": 4,
            "01": 5,
            "4294967294": 6,
            "4294967295": 7
        });
        assert_eq!(
            stable_json(&value),
            "{\"9\":2,\"10\":1,\"4294967294\":6,\"-1\":4,\"01\":5,\"4294967295\":7,\"a\":3}"
        );
    }

    #[test]
    fn formats_numbers_like_javascript() {
        let cases = [
            (0.0, "0"),
            (-0.0, "0"),
            (5.0, "5"),
            (0.1, "0.1"),
            (1e-6, "0.000001"),
            (1e-7, "1e-7"),
            (1e20, "100000000000000000000"),
            (1e21, "1e+21"),
            (1.5e21, "1.5e+21"),
            (123456789012345680000.0, "123456789012345680000"),
            (9007199254740993.0, "9007199254740992"),
            (f64::INFINITY, "null"),
            (f64::NEG_INFINITY, "null"),
            (f64::NAN, "null"),
        ];
        for (value, expected) in cases {
            assert_eq!(format_number(value), expected, "{value}");
        }
    }

    #[test]
    fn escapes_like_json_stringify() {
        assert_eq!(stable_json(&json!("a\"b\\c")), "\"a\\\"b\\\\c\"");
        assert_eq!(
            stable_json(&json!("\u{0}\u{1}\n\r\t")),
            "\"\\u0000\\u0001\\n\\r\\t\""
        );
    }
}
