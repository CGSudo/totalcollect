use crate::{js, paths, prproj::extension_in};
use serde_json::{json, Map, Value};
use std::{
    cmp::Ordering,
    collections::{HashMap, HashSet},
    fs,
};
use unicode_normalization::UnicodeNormalization;

const MAC_ROMAN: &str = "ÄÅÇÉÑÖÜáàâäãåçéèêëíìîïñóòôöõúùûü†°¢£§•¶ß®©™´¨≠ÆØ∞±≤≥¥µ∂∑∏π∫ªºΩæø¿¡¬√ƒ≈∆«»… ÀÃÕŒœ–—“”‘’÷◊ÿŸ⁄€‹›ﬁﬂ‡·‚„‰ÂÊÁËÈÍÎÏÌÓÔÒÚÛÙıˆ˜¯˘˙˚¸˝˛ˇ";

fn u16_at(bytes: &[u8], at: usize) -> usize {
    u16::from_be_bytes(bytes[at..at + 2].try_into().unwrap()) as usize
}

fn u32_at(bytes: &[u8], at: usize) -> usize {
    u32::from_be_bytes(bytes[at..at + 4].try_into().unwrap()) as usize
}

pub fn font_names(bytes: &[u8]) -> Vec<Value> {
    let mut names = Vec::new();
    if bytes.len() < 12 {
        return names;
    }
    let collection = &bytes[..4] == b"ttcf";
    let faces = if collection { u32_at(bytes, 8) } else { 1 };
    if collection && faces > (bytes.len() - 12) / 4 {
        return names;
    }
    for index in 0..faces {
        let face = if collection {
            u32_at(bytes, 12 + 4 * index)
        } else {
            0
        };
        if face + 12 > bytes.len()
            || !matches!(&bytes[face..face + 4], b"\0\x01\0\0" | b"OTTO" | b"true")
        {
            continue;
        }
        let tables = u16_at(bytes, face + 4);
        if face + 12 + tables * 16 > bytes.len() {
            continue;
        }
        for table in (face + 12..face + 12 + tables * 16).step_by(16) {
            if &bytes[table..table + 4] != b"name" {
                continue;
            }
            let start = u32_at(bytes, table + 8);
            let end = start + u32_at(bytes, table + 12);
            if end > bytes.len() || start + 6 > end {
                break;
            }
            let count = u16_at(bytes, start + 2);
            let storage = start + u16_at(bytes, start + 4);
            if start + 6 + count * 12 > storage || storage > end {
                break;
            }
            let mut localized = Vec::<((usize, usize, usize), [Option<String>; 6])>::new();
            let roman: Vec<_> = MAC_ROMAN.chars().collect();
            for record in (start + 6..start + 6 + count * 12).step_by(12) {
                let platform = u16_at(bytes, record);
                let encoding = u16_at(bytes, record + 2);
                let locale = (platform, encoding, u16_at(bytes, record + 4));
                let id = u16_at(bytes, record + 6);
                let len = u16_at(bytes, record + 8);
                let offset = storage + u16_at(bytes, record + 10);
                let Some(slot) = [1, 2, 4, 6, 16, 17].iter().position(|&name| name == id) else {
                    continue;
                };
                if offset + len > end {
                    continue;
                }
                let data = &bytes[offset..offset + len];
                let name: String =
                    if platform == 0 || (platform == 3 && [0, 1, 10].contains(&encoding)) {
                        let mut chunks = data.chunks_exact(2);
                        let units: Vec<_> = chunks
                            .by_ref()
                            .map(|pair| u16::from_be_bytes([pair[0], pair[1]]))
                            .collect();
                        let mut text = String::from_utf16_lossy(&units);
                        if !chunks.remainder().is_empty() {
                            text.push('\u{fffd}');
                        }
                        text.strip_prefix('\u{feff}').unwrap_or(&text).into()
                    } else if platform == 1 && encoding == 0 {
                        data.iter()
                            .map(|&byte| {
                                if byte < 128 {
                                    char::from(byte)
                                } else {
                                    roman[(byte - 128) as usize]
                                }
                            })
                            .collect()
                    } else {
                        continue;
                    };
                let name = js::trim(&name);
                if name.is_empty() {
                    continue;
                }
                let idx = localized
                    .iter()
                    .position(|(key, _)| *key == locale)
                    .unwrap_or_else(|| {
                        localized.push((locale, Default::default()));
                        localized.len() - 1
                    });
                localized[idx].1[slot] = Some(name.into());
            }
            for (_, [legacy_family, legacy_style, name, post_script, family, style]) in localized {
                let mut record = Map::new();
                for (key, value) in [
                    ("name", name),
                    ("postScriptName", post_script),
                    ("family", family.or_else(|| legacy_family.clone())),
                    ("style", style.or_else(|| legacy_style.clone())),
                    ("legacyFamily", legacy_family),
                    ("legacyStyle", legacy_style),
                ] {
                    if let Some(value) = value {
                        record.insert(key.into(), json!(value));
                    }
                }
                names.push(Value::Object(record));
            }
            break;
        }
    }
    names
}

fn key(value: &Value) -> Option<String> {
    let n: String = value.as_str()?.nfkc().collect();
    Some(js::trim(&n).to_lowercase())
}

#[cfg(windows)]
fn english_collation(a: &str, b: &str) -> Option<Ordering> {
    use std::ffi::{c_char, c_void};
    use std::sync::OnceLock;

    type Open = unsafe extern "C" fn(*const c_char, *mut i32) -> *mut c_void;
    type Compare =
        unsafe extern "C" fn(*const c_void, *const u8, i32, *const u8, i32, *mut i32) -> i32;
    static ENGLISH: OnceLock<Option<(usize, Compare)>> = OnceLock::new();
    #[link(name = "Kernel32")]
    extern "system" {
        fn LoadLibraryExW(name: *const u16, file: *mut c_void, flags: u32) -> *mut c_void;
        fn GetProcAddress(module: *mut c_void, name: *const u8) -> *mut c_void;
    }

    // Windows ships ICU. Keep the default collation used by Intl for English.
    let (collator, compare) = ENGLISH
        .get_or_init(|| unsafe {
            let name: Vec<_> = "icu.dll\0".encode_utf16().collect();
            let library = LoadLibraryExW(name.as_ptr(), std::ptr::null_mut(), 0x800);
            if library.is_null() {
                return None;
            }
            let open = GetProcAddress(library, b"ucol_open\0".as_ptr());
            let compare = GetProcAddress(library, b"ucol_strcollUTF8\0".as_ptr());
            if open.is_null() || compare.is_null() {
                return None;
            }
            let open = std::mem::transmute::<*mut c_void, Open>(open);
            let compare = std::mem::transmute::<*mut c_void, Compare>(compare);
            let mut status = 0;
            let collator = open(b"en\0".as_ptr().cast(), &mut status);
            (!collator.is_null() && status <= 0).then_some((collator as usize, compare))
        })
        .as_ref()?;
    let mut status = 0;
    let result = unsafe {
        compare(
            *collator as *const c_void,
            a.as_ptr(),
            a.len().try_into().ok()?,
            b.as_ptr(),
            b.len().try_into().ok()?,
            &mut status,
        )
    };
    (status <= 0).then(|| result.cmp(&0))
}

fn font_cmp(a: &str, b: &str) -> Ordering {
    #[cfg(windows)]
    if let Some(result) = english_collation(a, b) {
        return result;
    }
    let basic = |s: &str| {
        s.nfkd()
            .filter(|c| !unicode_normalization::char::is_combining_mark(*c))
            .flat_map(char::to_lowercase)
            .collect::<String>()
    };
    paths::utf16_cmp(&basic(a), &basic(b))
}

#[derive(Default)]
pub struct Locations {
    pub local: Vec<String>,
    pub adobe: Option<String>,
}

impl Locations {
    pub fn system() -> Self {
        use std::env::var;
        if cfg!(windows) {
            let mut local = vec![format!(
                "{}\\Fonts",
                var("WINDIR").unwrap_or_else(|_| "C:\\Windows".into())
            )];
            if let Ok(app) = var("LOCALAPPDATA") {
                local.push(format!("{app}\\Microsoft\\Windows\\Fonts"));
            }
            Self {
                local,
                adobe: var("APPDATA")
                    .ok()
                    .map(|p| format!("{p}\\Adobe\\CoreSync\\plugins\\livetype")),
            }
        } else if cfg!(target_os = "macos") {
            let home = var("HOME").unwrap_or_default();
            Self {
                local: vec!["/Library/Fonts".into(), format!("{home}/Library/Fonts")],
                adobe: Some(format!(
                    "{home}/Library/Application Support/Adobe/CoreSync/plugins/livetype"
                )),
            }
        } else {
            Self::default()
        }
    }
}

struct Face {
    names: Value,
    path: String,
    adobe: bool,
}

fn scan(dir: &str, adobe: bool, faces: &mut Vec<Face>, warnings: &mut Vec<String>) {
    let entries = match crate::inventory::listing(dir) {
        Ok(mut entries) => {
            entries.sort_by(|a, b| font_cmp(&a.name, &b.name));
            entries
        }
        Err(error) => {
            if !crate::inventory::is_missing(&error) {
                warnings.push(format!(
                    "Font directory unavailable: {dir} ({})",
                    crate::inventory::listing_error(&error)
                ));
            }
            return;
        }
    };
    for entry in entries {
        let path = crate::inventory::join_native(dir, &entry.name);
        if entry.directory {
            scan(&path, adobe, faces, warnings);
        } else if entry.file
            && (extension_in(&entry.name, "ttf otf ttc otc")
                || (adobe && js::digits(entry.name.strip_prefix('.').unwrap_or(&entry.name))))
        {
            match fs::read(paths::io_path(&path)) {
                Ok(bytes) => faces.extend(font_names(&bytes).into_iter().map(|names| Face {
                    names,
                    path: path.clone(),
                    adobe,
                })),
                Err(error) => warnings.push(format!(
                    "Font file unavailable: {path} ({})",
                    crate::inventory::error_code(&error)
                )),
            }
        }
    }
}

const STYLE_WORDS: &str = "thin hairline extralight ultralight light semilight demilight extra ultra semi demi book regular normal medium semibold demibold bold extrabold ultrabold black heavy extrablack ultrablack condensed semicondensed extracondensed compressed narrow semiexpanded expanded extended wide italic oblique variable";
/// Many families register each weight as a family of its own: "Helvetica Light" belongs with "Helvetica".
fn family_root(name: &str) -> String {
    let mut words: Vec<_> = name.split(' ').collect();
    while words.len() > 1 && STYLE_WORDS.split(' ').any(|w| Some(&w) == words.last()) {
        words.pop();
    }
    words.join(" ")
}

pub fn resolve_fonts(references: &[Value], locations: &Locations) -> (Vec<Value>, Vec<String>) {
    let mut warnings = Vec::new();
    let mut faces = Vec::new();
    if !references.is_empty() {
        for dir in &locations.local {
            scan(dir, false, &mut faces, &mut warnings);
        }
        if let Some(dir) = &locations.adobe {
            scan(dir, true, &mut faces, &mut warnings);
        }
    }
    let mut fonts = Vec::new();
    let mut seen = HashMap::new();
    for reference in references {
        let [post, name, family, style] =
            ["postScriptName", "name", "family", "style"].map(|k| key(&reference[k]));
        let id = (post.clone(), name.clone(), family.clone(), style.clone());
        let matches = seen.entry(id).or_insert_with(|| {
            let truthy = |s: &Option<String>| s.as_ref().is_some_and(|s| !s.is_empty());
            let mut found: Vec<_> = faces
                .iter()
                .enumerate()
                .filter_map(|(i, face)| {
                    let face = &face.names;
                    let matched = if truthy(&post) {
                        key(&face["postScriptName"]) == post
                    } else if truthy(&family) {
                        [("family", "style"), ("legacyFamily", "legacyStyle")]
                            .iter()
                            .any(|(f, s)| {
                                key(&face[*f]) == family
                                    && (!truthy(&style) || key(&face[*s]) == style)
                            })
                    } else {
                        truthy(&name)
                            && ["name", "postScriptName", "family", "legacyFamily"]
                                .iter()
                                .any(|field| key(&face[*field]) == name)
                    };
                    matched.then_some(i)
                })
                .collect();
            if found.iter().all(|&i| faces[i].adobe) {
                let guess = reference["family"].as_str().or_else(|| {
                    reference["postScriptName"]
                        .as_str()
                        .and_then(|s| s.split('-').next())
                });
                if let Some(guess) = guess.filter(|s| !s.is_empty()) {
                    let guess = key(&json!(guess));
                    for (i, face) in faces.iter().enumerate() {
                        let post = face.names["postScriptName"]
                            .as_str()
                            .and_then(|s| s.split('-').next());
                        if !face.adobe
                            && !found.contains(&i)
                            && [
                                key(&face.names["family"]),
                                key(&face.names["legacyFamily"]),
                                key(&json!(post)),
                            ]
                            .contains(&guess)
                        {
                            found.push(i);
                        }
                    }
                }
            }
            // The rest of each family goes along, so any weight or style can be used on the other computer.
            let families: HashSet<_> = found
                .iter()
                .flat_map(|&i| ["family", "legacyFamily"].map(|f| key(&faces[i].names[f])))
                .flatten()
                .filter(|s| !s.is_empty())
                .map(|s| family_root(&s))
                .collect();
            let direct = found.len();
            for (i, face) in faces.iter().enumerate() {
                if !face.adobe
                    && !found[..direct].contains(&i)
                    && ["family", "legacyFamily"]
                        .iter()
                        .any(|f| key(&face.names[*f]).is_some_and(|s| families.contains(&family_root(&s))))
                {
                    found.push(i);
                }
            }
            (found, direct)
        });
        let installed = matches.0.iter().any(|&i| !faces[i].adobe);
        let mut unique = HashSet::new();
        for (at, &i) in matches.0.iter().enumerate() {
            let sibling = at >= matches.1;
            let face = &faces[i];
            if !unique.insert(&face.path) {
                continue;
            }
            let mut item = reference.clone();
            for field in ["family", "style", "postScriptName"] {
                if sibling || item[field].is_null() {
                    if let Some(value) = face.names.get(field).filter(|v| !v.is_null()) {
                        item[field] = value.clone();
                    }
                }
            }
            if face.adobe {
                item["status"] = json!(if installed {
                    "Activate via Adobe Fonts if needed; the installed copy of this family is packaged"
                } else {
                    "Activate via Adobe Fonts, not copyable"
                });
            } else {
                item["status"] = json!("local");
                item["path"] = json!(face.path);
            }
            fonts.push(item);
        }
        if unique.is_empty() {
            let mut item = reference.clone();
            item["status"] = json!("unresolved");
            fonts.push(item);
        }
    }
    (fonts, warnings)
}
