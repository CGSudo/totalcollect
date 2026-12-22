use std::path::{Path, PathBuf};
use unicode_normalization::UnicodeNormalization;

fn drive(bytes: &[u8]) -> bool {
    bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && slash(bytes[2])
}

fn slash(byte: u8) -> bool {
    matches!(byte, b'/' | b'\\')
}

pub fn windows(path: &str) -> bool {
    let bytes = path.as_bytes();
    drive(bytes) || (bytes.len() >= 2 && slash(bytes[0]) && slash(bytes[1]))
}

pub fn strip_extended(path: &str) -> String {
    let bytes = path.as_bytes();
    if bytes.len() >= 4 && slash(bytes[0]) && slash(bytes[1]) && bytes[2] == b'?' && slash(bytes[3])
    {
        if bytes
            .get(4..7)
            .is_some_and(|tag| tag.eq_ignore_ascii_case(b"UNC"))
            && bytes.get(7).is_some_and(|&b| slash(b))
        {
            return format!("//{}", &path[8..]);
        }
        if drive(&bytes[4..]) {
            return path[4..].into();
        }
    }
    path.into()
}

#[derive(Clone)]
pub struct Absolute {
    pub root: String,
    pub parts: Vec<String>,
}

impl Absolute {
    pub fn path(&self) -> String {
        self.root.clone() + &self.parts.join("/")
    }
}

pub fn absolute(path: &str, base: &str) -> Absolute {
    let path = strip_extended(path);
    let base = strip_extended(base);
    let portable = if windows(&path) || (windows(&base) && !path.starts_with('/')) {
        path.replace('\\', "/")
    } else {
        path
    };
    let root = if drive(portable.as_bytes()) {
        3
    } else if let Some(unc) = portable.strip_prefix("//") {
        let mut parts = unc.split('/');
        match (parts.next(), parts.next()) {
            (Some(host), Some(share)) if !host.is_empty() && !share.is_empty() => {
                3 + host.len() + share.len()
            }
            _ => 1,
        }
    } else {
        usize::from(portable.starts_with('/'))
    };
    let mut result = if root == 0 {
        absolute(&base, "/")
    } else {
        Absolute {
            root: format!("{}/", portable[..root].trim_end_matches('/')),
            parts: Vec::new(),
        }
    };
    for part in portable[root..].split('/') {
        match part {
            ".." => {
                result.parts.pop();
            }
            "." | "" => {}
            _ => result.parts.push(part.to_owned()),
        }
    }
    result
}

pub fn path_key(path: &str, base: &str) -> String {
    let key: String = absolute(path, base).path().nfc().collect();
    if windows(&key) {
        key.to_lowercase()
    } else {
        key
    }
}

pub fn parent_path(path: &str) -> String {
    let mut parsed = absolute(path, "/");
    parsed.parts.pop();
    parsed.path()
}

pub fn inside(key: &str, parent: &str) -> bool {
    key == parent
        || key
            .strip_prefix(parent.strip_suffix('/').unwrap_or(parent))
            .is_some_and(|rest| rest.starts_with('/'))
}

pub fn portable(path: &Path) -> String {
    let path = strip_extended(&path.to_string_lossy());
    if cfg!(windows) {
        path.replace('\\', "/")
    } else {
        path
    }
}

pub fn io_path(path: &str) -> PathBuf {
    #[cfg(windows)]
    if windows(path) {
        let native = path.replace('/', "\\");
        if native.starts_with(r"\\?\") {
            return native.into();
        }
        if let Some(unc) = native.strip_prefix(r"\\") {
            return format!(r"\\?\UNC\{unc}").into();
        }
        return format!(r"\\?\{native}").into();
    }
    path.into()
}

pub fn native(path: &str) -> String {
    if windows(path) {
        path.replace('/', "\\")
    } else {
        path.into()
    }
}

pub fn utf16_cmp(lhs: &str, rhs: &str) -> std::cmp::Ordering {
    lhs.encode_utf16().cmp(rhs.encode_utf16())
}
