use serde_json::Value;
use std::fmt::Write;

pub fn index(key: &str) -> Option<u32> {
    let n = key.parse::<u32>().ok()?;
    (n != u32::MAX && n.to_string() == key).then_some(n)
}

pub fn stringify(value: &Value) -> String {
    fn emit(out: &mut String, value: &Value) {
        match value {
            Value::Object(object) => {
                let mut keys: Vec<_> = object.keys().collect();
                keys.sort_by_key(|key| index(key).unwrap_or(u32::MAX));
                out.push('{');
                for (i, key) in keys.into_iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    out.push_str(&serde_json::to_string(key).unwrap());
                    out.push(':');
                    emit(out, &object[key]);
                }
                out.push('}');
            }
            Value::Array(values) => {
                out.push('[');
                for (i, value) in values.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    emit(out, value);
                }
                out.push(']');
            }
            Value::Number(number) => {
                let n = number.as_f64().unwrap();
                if n == 0.0 {
                    out.push('0');
                } else if n.abs() >= 1e21 || n.abs() < 1e-6 {
                    let exp = format!("{n:e}");
                    let (mantissa, exponent) = exp.split_once('e').unwrap();
                    let exponent: i32 = exponent.parse().unwrap();
                    write!(out, "{mantissa}e{exponent:+}").unwrap();
                } else {
                    write!(out, "{n}").unwrap();
                }
            }
            _ => out.push_str(&value.to_string()),
        }
    }
    let mut out = String::new();
    emit(&mut out, value);
    out
}

pub fn space(c: char) -> bool {
    matches!(c, '\u{9}'..='\u{d}' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}'
        | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

pub fn trim(s: &str) -> &str {
    s.trim_matches(space)
}

pub fn digits(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|byte| byte.is_ascii_digit())
}

pub fn sequence_range(name: &str) -> bool {
    name.match_indices('[').any(|(at, _)| {
        let Some((range, _)) = name[at + 1..].split_once(']') else {
            return false;
        };
        let Some((start, end)) = range.split_once('-') else {
            return false;
        };
        digits(start.trim_end_matches(space)) && digits(end.trim_start_matches(space))
    })
}

pub fn base64(s: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(s.len() / 4 * 3);
    let mut bits = 0u32;
    let mut count = 0;
    let mut padding = 0;
    let mut chars = 0;
    for b in s.bytes() {
        let n = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            b'\t' | b'\n' | 12 | b'\r' | b' ' => continue,
            b'=' => {
                padding += 1;
                continue;
            }
            _ => return None,
        };
        if padding != 0 {
            return None;
        }
        chars += 1;
        bits = (bits << 6) | u32::from(n);
        count += 6;
        if count >= 8 {
            count -= 8;
            out.push((bits >> count) as u8);
        }
    }
    if chars % 4 == 1 || padding > 2 || (padding > 0 && (chars + padding) % 4 != 0) {
        return None;
    }
    Some(out)
}

pub fn utf16le(bytes: &[u8]) -> String {
    let mut pairs = bytes.chunks_exact(2);
    let units: Vec<_> = pairs
        .by_ref()
        .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
        .collect();
    let mut text = String::from_utf16_lossy(&units);
    if !pairs.remainder().is_empty() {
        text.push('\u{fffd}');
    }
    text.strip_prefix('\u{feff}').unwrap_or(&text).to_owned()
}
