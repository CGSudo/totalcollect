use std::fmt::Write;

fn escape(text: &str) -> String {
    let mut result = String::new();
    for character in text.chars() {
        result.push_str(match character {
            '&' => "&amp;",
            '<' => "&lt;",
            '>' => "&gt;",
            '"' => "&quot;",
            '\'' => "&#39;",
            _ => {
                result.push(character);
                continue;
            }
        });
    }
    result
}

pub fn pointer_html(target_rel_path: &str, bin_path: &[String]) -> String {
    let location = bin_path.join(" - ");
    let location = escape(if location.is_empty() {
        "Root"
    } else {
        &location
    });
    let mut href = String::from("./");
    for byte in target_rel_path.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.!~*'()/".contains(&byte) {
            href.push(byte as char);
        } else {
            write!(href, "%{byte:02X}").unwrap();
        }
    }
    format!(
        "<!doctype html>\n<html lang=\"en\"><meta charset=\"utf-8\"><title>Collected media</title>\n\
         <p>This file lives in {location}.</p>\n\
         <p><a href=\"{}\">Open collected file</a></p>\n</html>\n",
        escape(&href)
    )
}
