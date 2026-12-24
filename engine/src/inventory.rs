use crate::{
    aep, fonts, gzip, js, paths,
    prproj::{self, extension_in},
};
use serde_json::{json, Map, Value};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{self, Read},
};

pub fn arr(value: &Value) -> &[Value] {
    value.as_array().map(Vec::as_slice).unwrap_or_default()
}

pub fn strv(value: &Value) -> &str {
    value.as_str().unwrap_or_default()
}

pub fn truth(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::String(s) => !s.is_empty(),
        Value::Number(n) => n.as_f64().is_some_and(|n| n != 0.0),
        _ => true,
    }
}

pub fn is_missing(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
    )
}

pub fn error_code(error: &io::Error) -> String {
    match error.kind() {
        io::ErrorKind::NotFound => "ENOENT".into(),
        io::ErrorKind::NotADirectory => "ENOTDIR".into(),
        io::ErrorKind::PermissionDenied => "EACCES".into(),
        io::ErrorKind::AlreadyExists => "EEXIST".into(),
        io::ErrorKind::InvalidInput => "EINVAL".into(),
        _ => error.to_string(),
    }
}

pub fn listing_error(error: &io::Error) -> String {
    if cfg!(windows) && error.kind() == io::ErrorKind::PermissionDenied {
        "EPERM".into()
    } else {
        error_code(error)
    }
}

pub fn join_native(directory: &str, name: &str) -> String {
    let path = paths::absolute(name, directory).path();
    if cfg!(windows) {
        path.replace('/', "\\")
    } else {
        path
    }
}

fn windows_dialect(path: &str) -> bool {
    let bytes = path.as_bytes();
    path.starts_with(r"\\")
        || bytes.get(..3).is_some_and(|b| {
            b[0].is_ascii_alphabetic() && b[1] == b':' && matches!(b[2], b'/' | b'\\')
        })
}

fn dialect_parent(path: &str) -> String {
    if windows_dialect(path) {
        paths::parent_path(path).replace('/', "\\")
    } else if let Some((dir, _)) = path.trim_end_matches('/').rsplit_once('/') {
        if dir.is_empty() {
            "/".into()
        } else {
            dir.into()
        }
    } else {
        ".".into()
    }
}

pub fn base_name(path: &str) -> &str {
    path.trim_end_matches(['/', '\\'])
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or_default()
}

fn stem(path: &str) -> &str {
    let name = base_name(path);
    name.rfind('.')
        .filter(|&i| i > 0)
        .map_or(name, |i| &name[..i])
}

fn normalize_key(path: &str) -> String {
    if cfg!(windows) || windows_dialect(path) {
        let portable = path.replace('\\', "/");
        paths::absolute(&portable, "/").path().to_lowercase()
    } else {
        paths::absolute(path, "/").path()
    }
}

pub fn realpath(path: &str) -> io::Result<String> {
    fs::canonicalize(paths::io_path(path)).map(|path| {
        let display = paths::strip_extended(&path.to_string_lossy());
        if cfg!(windows) {
            display.replace('/', "\\")
        } else {
            display
        }
    })
}

pub struct DirEntry {
    pub name: String,
    pub file: bool,
    pub directory: bool,
}

pub fn listing(directory: &str) -> io::Result<Vec<DirEntry>> {
    let mut entries = Vec::new();
    for entry in fs::read_dir(paths::io_path(directory))? {
        let entry = entry?;
        let ty = entry.file_type()?;
        entries.push(DirEntry {
            name: entry.file_name().to_string_lossy().into_owned(),
            file: ty.is_file(),
            directory: ty.is_dir(),
        });
    }
    entries.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(entries)
}

fn native_path(path: &str, owner: &str) -> Result<Option<String>, String> {
    if path.starts_with("file:") {
        if path.as_bytes().windows(3).any(|b| {
            b.eq_ignore_ascii_case(b"%2f") || (cfg!(windows) && b.eq_ignore_ascii_case(b"%5c"))
        }) {
            return Err("ERR_INVALID_FILE_URL_PATH".into());
        }
        let mut parsed = prproj::file_path(path);
        if parsed.starts_with("file:") {
            return Err("ERR_INVALID_FILE_URL_PATH".into());
        }
        if cfg!(windows) {
            if !paths::windows(&parsed) {
                return Err("ERR_INVALID_FILE_URL_PATH".into());
            }
            parsed = parsed.replace('/', "\\");
        } else if parsed.starts_with("//") && !parsed.starts_with("///") {
            let Some((host, tail)) = parsed[2..].split_once('/') else {
                return Err("ERR_INVALID_FILE_URL_HOST".into());
            };
            if !host.eq_ignore_ascii_case("localhost") {
                return Err("ERR_INVALID_FILE_URL_HOST".into());
            }
            parsed = format!("/{tail}");
        }
        return Ok(Some(parsed));
    }
    let path = paths::strip_extended(path);
    if windows_dialect(&path) || path.starts_with('/') || (cfg!(windows) && path.starts_with('\\'))
    {
        return Ok(Some(path));
    }
    if path.contains(':') {
        return Ok(None);
    }
    let path = path.replace('\\', "/");
    Ok(Some(join_native(&dialect_parent(owner), &path)))
}

fn relative_between(from: &str, to: &str, windows: bool) -> Option<String> {
    let from = paths::absolute(from, "/");
    let to = paths::absolute(to, "/");
    let same = |a: &str, b: &str| {
        if windows {
            a.to_lowercase() == b.to_lowercase()
        } else {
            a == b
        }
    };
    if !same(&from.root, &to.root) {
        return Some(to.path());
    }
    let common = from
        .parts
        .iter()
        .zip(&to.parts)
        .take_while(|(a, b)| same(a, b))
        .count();
    let parts: Vec<_> = from.parts[common..]
        .iter()
        .map(|_| "..")
        .chain(to.parts[common..].iter().map(String::as_str))
        .collect();
    Some(parts.join(if windows { "\\" } else { "/" }))
}

fn local_candidates(
    path: &str,
    owner: &str,
    hints: &[String],
    original: Option<&str>,
) -> Vec<String> {
    let windows = windows_dialect(path);
    // Premiere can keep a dead first address beside a working one, often on a network drive.
    let (elsewhere, mut locations): (Vec<String>, Vec<String>) = hints
        .iter()
        .cloned()
        .partition(|hint| windows_dialect(hint) || hint.starts_with(['/', '\\']));
    if let Some(original) = original {
        let is_absolute = |path: &str| {
            if windows {
                windows_dialect(path) || path.starts_with(['/', '\\'])
            } else {
                path.starts_with('/')
            }
        };
        if is_absolute(original) && is_absolute(path) {
            if let Some(relative) = relative_between(&dialect_parent(original), path, windows) {
                locations.push(relative);
            }
        }
    }
    locations.push(path.to_owned());
    locations.extend(elsewhere);
    let mut seen = HashSet::new();
    locations
        .into_iter()
        .filter_map(|path| native_path(&path, owner).ok().flatten())
        .filter(|path| seen.insert(path.clone()))
        .collect()
}

fn hints(fields: &Value) -> Vec<String> {
    arr(&fields["RelativePath"])
        .iter()
        .filter_map(Value::as_str)
        .map(prproj::decode_relative_path)
        .chain(
            ["ActualMediaFilePath", "FilePath"]
                .into_iter()
                .flat_map(|field| arr(&fields[field]))
                .filter_map(Value::as_str)
                .map(str::to_owned),
        )
        .filter(|path| !path.is_empty() && !path.bytes().all(|b| b.is_ascii_digit()))
        .collect()
}

fn merge(value: &mut Value, other: Value) {
    if let (Some(value), Value::Object(other)) = (value.as_object_mut(), other) {
        value.extend(other);
    }
}

#[derive(Default)]
struct Reader {
    files: Vec<Value>,
    file_keys: HashMap<String, usize>,
    projects: Vec<Value>,
    project_keys: HashSet<String>,
    requested: Vec<Value>,
    request_keys: HashMap<String, usize>,
    warnings: Vec<String>,
    directories: HashMap<String, std::rc::Rc<Vec<DirEntry>>>,
}

impl Reader {
    fn inspect(
        &mut self,
        path: &str,
        owner: &str,
        mut reference: Value,
        folder: bool,
        hints: &[String],
    ) -> Value {
        if path.is_empty() {
            return Value::Null;
        }
        let mut candidate = native_path(path, owner).ok().flatten();
        let mut info = None;
        if !hints.is_empty()
            && !candidate
                .as_ref()
                .and_then(|p| self.file_keys.get(&normalize_key(p)))
                .is_some_and(|&i| self.files[i]["exists"] == true)
        {
            for hint in candidate
                .iter()
                .cloned()
                .chain(local_candidates(path, owner, hints, None))
            {
                if windows_dialect(&hint) && !cfg!(windows) {
                    continue;
                }
                if let Ok(found) = fs::metadata(paths::io_path(&hint)) {
                    if if folder {
                        found.is_dir()
                    } else {
                        found.is_file()
                    } {
                        candidate = Some(hint);
                        info = Some(found);
                        break;
                    }
                }
            }
        }
        let key = candidate
            .as_ref()
            .map(|p| normalize_key(p))
            .unwrap_or_else(|| path.into());
        let i = *self.file_keys.entry(key).or_insert_with(|| {
            let mut file = json!({"path":candidate.as_deref().unwrap_or(path),"references":[]});
            if let Some(candidate) = candidate
                .as_ref()
                .filter(|p| cfg!(windows) || !windows_dialect(p))
            {
                match info
                    .map(Ok)
                    .unwrap_or_else(|| fs::metadata(paths::io_path(candidate)))
                {
                    Ok(info) => {
                        file["exists"] = json!(true);
                        file["type"] = json!(if info.is_file() {
                            "file"
                        } else if info.is_dir() {
                            "directory"
                        } else {
                            "other"
                        });
                        file["size"] = json!(info.is_file().then(|| info.len()));
                    }
                    Err(error) => {
                        file["error"] = json!(error_code(&error));
                        file["exists"] = if is_missing(&error) {
                            json!(false)
                        } else {
                            Value::Null
                        };
                    }
                }
            } else {
                file["exists"] = Value::Null;
                file["error"] = json!("Path unavailable on this host");
            }
            self.files.push(file);
            self.files.len() - 1
        });
        let expected = if folder { "directory" } else { "file" };
        reference["storedPath"] = json!(path);
        reference["expectedType"] = json!(expected);
        let file = &mut self.files[i];
        file["references"].as_array_mut().unwrap().push(reference);
        let mut result = json!({"path":file["path"],"exists":file["exists"],"size":file["size"]});
        if file["exists"] == true && file["type"] != expected {
            result["typeMismatch"] = json!(true);
        }
        result
    }

    fn follow(
        &mut self,
        path: &str,
        owner: &str,
        hints: &[String],
        original: Option<&str>,
        root: bool,
    ) -> Result<Value, String> {
        let candidates = local_candidates(path, owner, hints, original);
        let key = js::stringify(&json!([
            normalize_key(path),
            candidates
                .iter()
                .map(|p| normalize_key(p))
                .collect::<Vec<_>>()
        ]));
        if let Some(&i) = self.request_keys.get(&key) {
            return Ok(self.requested[i].clone());
        }
        let mut actual = None;
        let mut issue = "No readable workspace copy".to_owned();
        for candidate in candidates {
            match realpath(&candidate) {
                Ok(path) => {
                    actual = Some(path);
                    break;
                }
                Err(error) if !is_missing(&error) => issue = error_code(&error),
                Err(_) => {}
            }
        }
        let link = if let Some(actual) = &actual {
            json!({"storedPath":path,"scannedPath":actual})
        } else {
            json!({"storedPath":path,"error":issue})
        };
        self.request_keys.insert(key, self.requested.len());
        self.requested.push(link.clone());
        let Some(actual) = actual else {
            return if root { Err(issue) } else { Ok(link) };
        };
        if !self.project_keys.insert(normalize_key(&actual)) {
            return Ok(link);
        }
        let slot = self.projects.len();
        let mut record = json!({"path":actual,"storedPath":path});
        self.projects.push(Value::Null);
        let bytes = fs::read(paths::io_path(&actual)).map_err(|e| error_code(&e));
        let project = match bytes.and_then(|bytes| aep::parse_aep(&bytes)) {
            Ok(project) => project,
            Err(error) if root => return Err(error),
            Err(error) => {
                record["error"] = json!(error);
                self.projects[slot] = record;
                return Ok(link);
            }
        };
        merge(&mut record, json!(project));
        let warnings = record["warnings"].as_array_mut().unwrap();
        if project.expressions {
            warnings.push(json!(format!(
                "{actual} — AE expressions may use $.evalFile or absolute file paths."
            )));
        }
        if cfg!(windows) {
            for entry in &project.footage {
                if let Some(platform) = &entry.platform {
                    let value = platform
                        .as_str()
                        .map(str::to_owned)
                        .unwrap_or_else(|| js::stringify(platform));
                    if !["1", "windows", "win32"].contains(&value.to_lowercase().as_str()) {
                        warnings.push(json!(format!(
                            "{actual} — Non-Windows After Effects alias: {}",
                            entry.fullpath
                        )));
                    }
                }
            }
        }
        for entry in record["footage"].as_array_mut().unwrap() {
            let name = strv(&entry["fullpath"]).to_owned();
            let folder = entry["isFolderTarget"] == true;
            let reference = json!({"project":actual,"name":entry["name"],"binPath":entry["aeFolderPath"],"role":"footage"});
            entry["file"] = self.inspect(&name, &actual, reference, folder, &[]);
            if !folder && extension_in(&name, "aep") {
                entry["aep"] = self.follow(&name, &actual, &[], Some(path), false)?;
            }
        }
        self.projects[slot] = record;
        Ok(link)
    }

    fn entry(
        &mut self,
        input: &str,
        item: &mut Value,
        reference: Value,
        aep: bool,
    ) -> Result<(), String> {
        let path = strv(&item["mediaPath"]).to_owned();
        let hint = hints(&item["pathFields"]);
        item["file"] = self.inspect(&path, input, reference, false, &hint);
        if aep && extension_in(&path, "aep") {
            item["aep"] = self.follow(&path, input, &hint, None, false)?;
        }
        Ok(())
    }

    fn check_extra(&mut self, input: &str, mut entry: Value, role: &str) -> Value {
        let mut reference = json!({"project":input,"role":role});
        if let Some(id) = entry.get("itemId") {
            reference["itemId"] = id.clone();
        }
        entry["file"] = self.inspect(
            strv(&entry["path"]),
            input,
            reference,
            entry["isFolder"] == true,
            &[],
        );
        entry
    }

    fn directory(&mut self, directory: &str) -> std::rc::Rc<Vec<DirEntry>> {
        self.directories
            .entry(directory.into())
            .or_insert_with(|| {
                let list = listing(directory).unwrap_or_else(|error| {
                    if !is_missing(&error) {
                        self.warnings.push(format!(
                            "Directory unavailable: {directory} ({})",
                            listing_error(&error)
                        ));
                    }
                    Vec::new()
                });
                std::rc::Rc::new(list)
            })
            .clone()
    }
}

fn little16(bytes: &[u8], at: usize) -> usize {
    u16::from_le_bytes(bytes[at..at + 2].try_into().unwrap()) as usize
}

fn little32(bytes: &[u8], at: usize) -> usize {
    u32::from_le_bytes(bytes[at..at + 4].try_into().unwrap()) as usize
}

fn graphics_archive(
    bytes: &[u8],
    prefix: &str,
    depth: usize,
) -> Result<(Vec<String>, Vec<Value>), String> {
    const LIMIT: usize = 64 * 1024 * 1024;
    let end = (bytes.len().saturating_sub(65_557)..bytes.len().saturating_sub(21))
        .rev()
        .find(|&at| {
            bytes.get(at..at + 4) == Some(b"PK\x05\x06")
                && at + 22 + little16(bytes, at + 20) == bytes.len()
        })
        .ok_or("ZIP directory not found")?;
    let count = little16(bytes, end + 10);
    let mut at = little32(bytes, end + 16);
    if count == 0xffff || at == 0xffffffff || little16(bytes, end + 4) != 0 {
        return Err("Unsupported ZIP directory".into());
    }
    let mut members = Vec::new();
    let mut fonts = Vec::new();
    let mut expanded = 0;
    for _ in 0..count {
        if at + 46 > end || little32(bytes, at) != 0x02014b50 {
            return Err("Invalid ZIP member".into());
        }
        let method = little16(bytes, at + 10);
        let compressed = little32(bytes, at + 20);
        let size = little32(bytes, at + 24);
        let len = little16(bytes, at + 28);
        let local = little32(bytes, at + 42);
        let name_at = at + 46;
        at += 46 + len + little16(bytes, at + 30) + little16(bytes, at + 32);
        if at > end {
            return Err("Invalid ZIP member name".into());
        }
        let name = format!(
            "{prefix}{}",
            String::from_utf8_lossy(&bytes[name_at..name_at + len])
        );
        if !name.ends_with('/') {
            members.push(name.clone());
        }
        let archive = extension_in(&name, "aegraphic");
        if !(extension_in(&name, "aep") || (archive && depth == 0)) {
            continue;
        }
        if size > LIMIT - expanded || local + 30 > end || little32(bytes, local) != 0x04034b50 {
            return Err("Embedded project exceeds scan limit or has an invalid ZIP header".into());
        }
        let start = local + 30 + little16(bytes, local + 26) + little16(bytes, local + 28);
        if start + compressed > end || ![0, 8].contains(&method) {
            return Err("Unsupported ZIP compression or size".into());
        }
        let data = &bytes[start..start + compressed];
        let mut inflated = Vec::new();
        let payload = if method == 0 {
            data
        } else {
            flate2::read::DeflateDecoder::new(data)
                .take(size.max(1) as u64 + 1)
                .read_to_end(&mut inflated)
                .map_err(|e| e.to_string())?;
            &inflated
        };
        if payload.len() != size {
            return Err("Unexpected embedded project size".into());
        }
        expanded += size;
        if archive {
            let (nested, nested_fonts) = graphics_archive(payload, &format!("{name}/"), depth + 1)?;
            members.extend(nested);
            fonts.extend(nested_fonts);
        } else {
            for mut font in aep::parse_aep(payload)?.fonts {
                font["evidence"] = json!(format!("{name}/{}", strv(&font["evidence"])));
                fonts.push(font);
            }
        }
    }
    Ok((members, fonts))
}

fn without(entry: &Value, keys: &[&str]) -> Value {
    let mut result = entry.as_object().cloned().unwrap_or_default();
    for &key in keys {
        result.shift_remove(key);
    }
    Value::Object(result)
}

fn ref_role(reference: &Value, role: &str) -> Value {
    let mut reference = reference.clone();
    reference["role"] = json!(role);
    reference
}

impl Reader {
    fn sidecars(&mut self, input: &str) -> Vec<Value> {
        let mut result = Vec::new();
        for media in self.files.clone() {
            let media_path = strv(&media["path"]);
            if media["exists"] != true
                || media["type"] != "file"
                || !extension_in(media_path, "r3d braw ari arx mxf mov mp4")
                || !arr(&media["references"]).iter().any(|v| {
                    [
                        "media",
                        "additional-media",
                        "unassigned",
                        "footage",
                        "graphicsMedia",
                    ]
                    .contains(&strv(&v["role"]))
                })
            {
                continue;
            }
            let directory = dialect_parent(media_path);
            let stem = stem(media_path).to_lowercase();
            let red = if stem.len() >= 4
                && stem.as_bytes()[stem.len() - 4] == b'_'
                && stem.as_bytes()[stem.len() - 3..]
                    .iter()
                    .all(u8::is_ascii_digit)
            {
                &stem[..stem.len() - 4]
            } else {
                &stem
            };
            let related = [
                format!("{stem}.xmp"),
                format!("{stem}.xml"),
                format!("{stem}.mhl"),
                format!("{stem}m01.xml"),
                format!("{stem}.ale"),
                format!("{stem}_metadata.xml"),
            ];
            let metadata = [
                format!("{stem}.metadata"),
                format!("{stem}_metadata"),
                format!("{stem}.meta"),
            ];
            let mut sidecar =
                |this: &mut Self, path: String, evidence: &str, subfolder: &[&str], folder| {
                    if normalize_key(&path) != normalize_key(media_path) {
                        result.push(this.check_extra(
                            input,
                            json!({"path":path,"mediaPath":media_path,"evidence":evidence,
                        "subfolder":subfolder,"isFolder":folder}),
                            "sidecars",
                        ));
                    }
                };
            for entry in self.directory(&directory).iter() {
                let name = entry.name.to_lowercase();
                let path = join_native(&directory, &entry.name);
                let r3d = extension_in(media_path, "r3d")
                    && (name == format!("{red}.rmd")
                        || name == format!("{stem}.rmd")
                        || name.strip_prefix(red).is_some_and(|suffix| {
                            suffix.len() == 8
                                && suffix.starts_with('_')
                                && suffix.ends_with(".r3d")
                                && suffix.as_bytes()[1..4].iter().all(u8::is_ascii_digit)
                        }));
                let braw = extension_in(media_path, "braw")
                    && (name == format!("{stem}.sidecar")
                        || name == format!("{stem}.braw.sidecar"));
                if entry.file && (related.contains(&name) || r3d || braw) {
                    sidecar(self, path, "Adjacent camera sidecar or segment", &[], false);
                } else if entry.directory && metadata.contains(&name) {
                    sidecar(self, path, "Clip-specific metadata directory", &[], true);
                }
            }
            let card_root = ["clip", "clips", "xdroot"]
                .contains(&base_name(&directory).to_lowercase().as_str())
                .then(|| dialect_parent(&directory));
            for root in std::iter::once(directory.as_str()).chain(card_root.as_deref()) {
                for entry in self.directory(root).iter() {
                    if !entry.directory
                        || !["metadata", "meta", "sub", "edtr"]
                            .contains(&entry.name.to_lowercase().as_str())
                    {
                        continue;
                    }
                    let folder = join_native(root, &entry.name);
                    for child in self.directory(&folder).iter() {
                        if child.file && related.contains(&child.name.to_lowercase()) {
                            sidecar(
                                self,
                                join_native(&folder, &child.name),
                                "Matching camera metadata folder entry",
                                &[&entry.name],
                                false,
                            );
                        }
                    }
                }
            }
        }
        result
    }

    fn previews(&mut self, input: &str, premiere: &Value, declared: &Value) -> Vec<Value> {
        let mut result = Vec::new();
        let mut seen = HashSet::new();
        let mut add = |this: &mut Self, mut entry: Value| {
            let stored = strv(&entry["path"]);
            let Ok(path) = native_path(stored, input) else {
                return;
            };
            let path = path.unwrap_or_else(|| stored.into());
            if seen.insert(normalize_key(&path)) {
                entry["path"] = json!(path);
                result.push(this.check_extra(input, entry, "previews"));
            }
        };
        for entry in arr(&declared["previews"]) {
            add(self, entry.clone());
        }
        if premiere.is_null() {
            return result;
        }
        let directory = dialect_parent(input);
        let base = stem(input).to_lowercase();
        let name = base_name(input).to_lowercase();
        let project_names = [
            base.clone(),
            name.clone(),
            format!("{base}.prv"),
            format!("{name}.prv"),
        ];
        let media_names: HashSet<_> = arr(&premiere["items"])
            .iter()
            .filter_map(|item| item["mediaPath"].as_str())
            .map(|path| base_name(path).to_lowercase())
            .collect();
        let belongs = |name: &str| {
            let mut base = name;
            if let Some(prefix) = name
                .strip_suffix(".cfa")
                .or_else(|| name.strip_suffix(".pek"))
            {
                base = prefix;
                if let Some((stem, count)) = prefix.rsplit_once(' ') {
                    if js::digits(count) {
                        base = stem;
                    }
                }
            }
            media_names.contains(base)
        };
        let mut scratch = vec![directory.clone()];
        for entry in arr(&declared["scratch"]) {
            let path = strv(&entry["path"]);
            match native_path(path, input) {
                Ok(Some(native))
                    if (cfg!(windows) || !windows_dialect(&native))
                        && !scratch.contains(&native) =>
                {
                    scratch.push(native)
                }
                Err(error) => self
                    .warnings
                    .push(format!("Invalid preview scratch path: {path} ({error})")),
                _ => {}
            }
        }
        for root in scratch {
            for entry in self.directory(&root).iter() {
                let path = join_native(&root, &entry.name);
                let name = entry.name.to_lowercase();
                if entry.file && name.ends_with(".prv") && project_names.contains(&name) {
                    add(self, json!({"path":path,"evidence":"Project-named PRV"}));
                } else if entry.directory
                    && project_names.contains(&name)
                    && (root != directory || name.ends_with(".prv"))
                {
                    add(
                        self,
                        json!({"path":path,"isFolder":true,"evidence":"Project-named preview directory"}),
                    );
                } else if entry.directory
                    && [
                        "adobe premiere pro audio previews",
                        "adobe premiere pro video previews",
                        "conformed audio",
                    ]
                    .contains(&name.as_str())
                {
                    for child in self.directory(&path).iter() {
                        let name = child.name.to_lowercase();
                        if !project_names.contains(&name) && !(child.file && belongs(&name)) {
                            continue;
                        }
                        if child.directory
                            || (child.file && extension_in(&child.name, "prv cfa pek"))
                        {
                            add(
                                self,
                                json!({"path":join_native(&path,&child.name),"isFolder":child.directory,
                                "subfolder":[entry.name],"evidence":format!("Project entry under {}", entry.name)}),
                            );
                        }
                    }
                }
            }
        }
        result
    }
}

pub fn inventory(input: &str, premiere_xml: Option<&str>) -> Result<Value, String> {
    let input = realpath(input).map_err(|e| error_code(&e))?;
    let mut read = Reader::default();
    let mut premiere = Value::Null;
    let mut kinds = Map::new();
    if extension_in(&input, "aep") {
        read.follow(&input, &input, &[], None, true)?;
    } else {
        let project = if let Some(xml) = premiere_xml {
            prproj::parse_prproj(xml)?
        } else {
            let bytes = fs::read(paths::io_path(&input)).map_err(|e| error_code(&e))?;
            let xml = gzip::gunzip(&bytes).map_err(|e| e.to_string())?;
            let xml = String::from_utf8_lossy(&xml);
            prproj::parse_prproj(xml.strip_prefix('\u{feff}').unwrap_or(&xml))?
        };
        premiere = json!(project);
        for item in arr(&premiere["items"]) {
            let kind = strv(&item["kind"]);
            let count = kinds.get(kind).and_then(Value::as_u64).unwrap_or(0) + 1;
            kinds.insert(kind.into(), json!(count));
        }
        for group in ["items", "timelineItems"] {
            for item in premiere[group].as_array_mut().unwrap() {
                let reference = json!({"project":input,"itemId":item["id"],"name":item["name"],"binPath":item["binPath"]});
                let aep = truth(&item["aepPath"]);
                read.entry(&input, item, ref_role(&reference, "media"), aep)?;
                if let Some(proxy) = item["proxyPath"].as_str().filter(|p| !p.is_empty()) {
                    item["proxyFile"] = read.inspect(
                        proxy,
                        &input,
                        ref_role(&reference, "proxy"),
                        false,
                        &hints(&item["proxyPathFields"]),
                    );
                }
                if let Some(additional) = item
                    .get_mut("additionalMedia")
                    .and_then(Value::as_array_mut)
                {
                    for entry in additional {
                        read.entry(
                            &input,
                            entry,
                            ref_role(&reference, "additional-media"),
                            true,
                        )?;
                    }
                }
            }
        }
        for item in premiere["unassignedMedia"].as_array_mut().unwrap() {
            let mut reference = json!({"project":input});
            if let Some(name) = item.get("name") {
                reference["name"] = name.clone();
            }
            read.entry(&input, item, ref_role(&reference, "unassigned"), true)?;
        }
    }
    let declared = &premiere["extras"];
    let mut graphics = Vec::new();
    let mut graphic_keys = HashMap::new();
    let mut font_refs = arr(&declared["fonts"]).to_vec();
    let extra_graphics = arr(&premiere["items"]).iter().chain(arr(&premiere["timelineItems"]))
        .filter(|item| extension_in(strv(&item["mediaPath"]), "aegraphic"))
        .map(|item| json!({"itemId":item["id"],"path":item["mediaPath"],"evidence":"Media/FilePath"}));
    for entry in arr(&declared["mogrt"])
        .iter()
        .cloned()
        .chain(extra_graphics)
    {
        let stored = strv(&entry["path"]);
        let path = match native_path(stored, &input) {
            Ok(Some(path)) => path,
            Ok(None) => {
                let i = *graphic_keys.entry(stored.to_owned()).or_insert_with(|| {
                    graphics.push(Value::Null);
                    graphics.len() - 1
                });
                graphics[i] =
                    json!({"path":stored,"error":"No readable workspace copy of graphics package"});
                continue;
            }
            Err(_) => continue,
        };
        let i = *graphic_keys.entry(path.clone()).or_insert_with(|| {
            let project = realpath(&path)
                .map_err(|e| error_code(&e))
                .and_then(|actual| {
                    let fs_path = paths::io_path(&actual);
                    if fs::metadata(&fs_path).map_err(|e| error_code(&e))?.len() > 64 * 1024 * 1024
                    {
                        return Err("Graphic package exceeds scan limit".into());
                    }
                    graphics_archive(&fs::read(fs_path).map_err(|e| error_code(&e))?, "", 0)
                });
            graphics.push(match project {
                Ok((members, fonts)) => json!({"path":path,"members":members,"fonts":fonts}),
                Err(error) => json!({"path":path,"error":error}),
            });
            graphics.len() - 1
        });
        for mut font in arr(&graphics[i]["fonts"]).iter().cloned() {
            font["packagePath"] = json!(stored);
            merge(&mut font, without(&entry, &["path", "evidence"]));
            font_refs.push(font);
        }
    }
    for project in &read.projects {
        for mut font in arr(&project["fonts"]).iter().cloned() {
            font["aepPath"] = project["path"].clone();
            font_refs.push(font);
        }
    }
    let (fonts, warnings) = fonts::resolve_fonts(&font_refs, &fonts::Locations::system());
    read.warnings.extend(warnings);
    for entry in &graphics {
        if let Some(error) = entry["error"].as_str() {
            read.warnings.push(format!(
                "Graphics package: {} ({error})",
                strv(&entry["path"])
            ));
        }
    }
    let mut extras = declared.clone();
    if !extras.is_object() {
        extras = json!({});
    }
    extras["fonts"] = json!(fonts);
    extras["graphicsPackages"] = json!(graphics);
    for kind in ["fonts", "luts", "mogrt", "graphicsMedia"] {
        if extras.get(kind).is_none() {
            continue;
        }
        let mut seen = HashSet::new();
        let entries = arr(&extras[kind])
            .iter()
            .filter(|entry| seen.insert(js::stringify(&without(entry, &["evidence", "file"]))))
            .cloned()
            .map(|entry| {
                if truth(&entry["path"]) {
                    read.check_extra(&input, entry, kind)
                } else {
                    entry
                }
            })
            .collect::<Vec<_>>();
        extras[kind] = json!(entries);
    }
    extras["sidecars"] = json!(read.sidecars(&input));
    extras["previews"] = json!(read.previews(&input, &premiere, declared));
    let files = &read.files;
    let missing: Vec<_> = files.iter().filter(|f| f["exists"] == false).collect();
    let unchecked: Vec<_> = files.iter().filter(|f| f["exists"].is_null()).collect();
    let mismatch: Vec<_> = files
        .iter()
        .filter(|f| {
            f["exists"] == true
                && arr(&f["references"])
                    .iter()
                    .any(|r| r["expectedType"] != f["type"])
        })
        .collect();
    let duplicates: Vec<_> = files
        .iter()
        .filter(|f| {
            let references = arr(&f["references"]);
            references.iter().any(|r| {
                r.get("binPath").is_some()
                    && references.iter().any(|other| {
                        r["project"] == other["project"]
                            && other.get("binPath").is_some()
                            && r["binPath"] != other["binPath"]
                    })
            })
        })
        .collect();
    let shared: Vec<_> = files
        .iter()
        .filter(|f| {
            let mut projects = arr(&f["references"])
                .iter()
                .filter_map(|r| r["project"].as_str());
            projects
                .next()
                .is_some_and(|first| projects.any(|p| p != first))
        })
        .collect();
    let mut seen = HashSet::new();
    let long_paths: Vec<_> = files
        .iter()
        .flat_map(|f| {
            std::iter::once(strv(&f["path"]))
                .chain(arr(&f["references"]).iter().map(|r| strv(&r["storedPath"])))
        })
        .filter(|p| p.encode_utf16().count() > 240 && seen.insert(*p))
        .collect();
    Ok(
        json!({"input":input,"kinds":kinds,"premiere":premiere,"afterEffects":read.projects,"aepReferences":read.requested,
        "files":files,"missing":missing,"unchecked":unchecked,"typeMismatches":mismatch,"duplicates":duplicates,
        "sharedAcrossProjects":shared,"longPaths":long_paths,"extras":extras,"warnings":read.warnings,"cloudPlaceholders":"skipped"}),
    )
}
