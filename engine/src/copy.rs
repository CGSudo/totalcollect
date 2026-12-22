use crate::{
    hash,
    inventory::{self, arr, strv},
    js, paths,
    planner::{Names, Plan, Warnings},
    pointer::pointer_html,
};
use rayon::prelude::*;
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File, FileTimes, Metadata, OpenOptions},
    io::{self, Write},
    time::UNIX_EPOCH,
};

const STAGING_SUFFIX: &str = ".totalcollect-partial";

pub const JOURNAL: &str = ".totalcollect/journal.jsonl";

pub fn inspect(path: &str) -> Result<Option<Metadata>, String> {
    match fs::symlink_metadata(paths::io_path(path)) {
        Ok(info) => Ok(Some(info)),
        Err(error) if inventory::is_missing(&error) => Ok(None),
        Err(error) => Err(node_error(&error, "lstat", path)),
    }
}

pub fn node_error(error: &io::Error, what: &str, path: &str) -> String {
    let code = inventory::error_code(error);
    let message = match code.as_str() {
        "ENOENT" => "no such file or directory",
        "ENOTDIR" => "not a directory",
        "EACCES" => "permission denied",
        "EPERM" => "operation not permitted",
        "EEXIST" => "file already exists",
        "EINVAL" => "invalid argument",
        _ => return error.to_string(),
    };
    format!("{code}: {message}, {what} '{path}'")
}

pub fn real_directory(info: &Metadata) -> bool {
    if !info.is_dir() {
        return false;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if info.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    true
}

pub fn directory(path: &str) -> Result<bool, String> {
    let parent = paths::native(&paths::parent_path(path));
    if paths::path_key(path, "/") == paths::path_key(&parent, "/") {
        return Ok(false);
    }
    directory(&parent)?;
    match fs::create_dir(paths::io_path(path)) {
        Ok(()) => Ok(true),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
            if inspect(path)?.is_some_and(|info| real_directory(&info)) {
                Ok(false)
            } else {
                Err(format!("Output directory is redirected: {path}"))
            }
        }
        Err(error) => Err(node_error(&error, "mkdir", path)),
    }
}

#[cfg(windows)]
fn links(path: &str) -> Result<u64, String> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    #[link(name = "Kernel32")]
    extern "system" {
        fn GetFileInformationByHandle(handle: *mut std::ffi::c_void, data: *mut u32) -> i32;
    }
    let file = OpenOptions::new()
        .access_mode(0)
        .custom_flags(0x0020_0000)
        .open(paths::io_path(path))
        .map_err(|e| node_error(&e, "open", path))?;
    let mut info = [0u32; 13];
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), info.as_mut_ptr()) } == 0 {
        return Err(io::Error::last_os_error().to_string());
    }
    Ok(u64::from(info[10]))
}

pub fn regular(path: &str) -> Result<Option<Metadata>, String> {
    let Some(info) = inspect(path)? else {
        return Ok(None);
    };
    let mut valid = info.is_file();
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        valid = valid && info.file_attributes() & 0x400 == 0 && links(path)? == 1;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        valid = valid && info.nlink() == 1;
    }
    if valid {
        Ok(Some(info))
    } else {
        Err(format!("Output file is redirected or occupied: {path}"))
    }
}

pub struct Output {
    pub root: String,
    files: HashSet<String>,
    folders: Vec<String>,
}

impl Output {
    pub fn new(root: String, source: &str, input: &Value, plan: &Plan) -> Self {
        let mut files = HashSet::new();
        let mut folders = Vec::new();
        let sources = std::iter::once(source)
            .chain(
                arr(&input["afterEffects"])
                    .iter()
                    .map(|aep| strv(&aep["path"])),
            )
            .chain(arr(&input["files"]).iter().filter_map(|f| {
                f["path"]
                    .as_str()
                    .filter(|path| paths::windows(path) || path.starts_with(['/', '\\']))
            }));
        for path in sources {
            files.insert(paths::path_key(path, "/"));
            if let Ok(actual) = inventory::realpath(path) {
                files.insert(paths::path_key(&actual, "/"));
            }
        }
        for folder in arr(&input["files"])
            .iter()
            .filter(|f| f["type"] == "directory")
            .map(|f| strv(&f["path"]))
            .chain(
                plan.copies
                    .iter()
                    .filter(|copy| copy.is_folder)
                    .map(|copy| copy.src.as_str()),
            )
        {
            folders.push(paths::path_key(folder, "/"));
            if let Ok(actual) = inventory::realpath(folder) {
                folders.push(paths::path_key(&actual, "/"));
            }
        }
        Self {
            root,
            files,
            folders,
        }
    }

    pub fn path(&self, path: &str) -> String {
        inventory::join_native(&self.root, path)
    }

    pub fn protect(&self, path: &str) -> Result<(), String> {
        let key = paths::path_key(path, "/");
        if !paths::inside(&key, &paths::path_key(&self.root, "/"))
            || self.files.contains(&key)
            || self.files.contains(&format!("{key}{STAGING_SUFFIX}"))
            || self
                .folders
                .iter()
                .any(|folder| paths::inside(&key, folder))
        {
            return Err(format!("Output overlaps a project source: {path}"));
        }
        Ok(())
    }

    pub fn write(&self, path: &str, bytes: &[u8], new_only: bool) -> Result<(), String> {
        self.atomic(path, new_only, |file, _| {
            file.write_all(bytes)
                .map_err(|error| node_error(&error, "write", path))
        })
    }

    pub fn atomic(
        &self,
        path: &str,
        new_only: bool,
        write: impl FnOnce(&mut File, &str) -> Result<(), String>,
    ) -> Result<(), String> {
        self.protect(path)?;
        directory(&paths::native(&paths::parent_path(path)))?;
        regular(path)?;
        let partial = format!("{path}{STAGING_SUFFIX}");
        let partial_path = paths::io_path(&partial);
        if regular(&partial)?.is_some() {
            fs::remove_file(&partial_path)
                .map_err(|error| node_error(&error, "unlink", &partial))?;
        }
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&partial_path)
            .map_err(|error| node_error(&error, "open", &partial))?;
        write(&mut file, &partial)?;
        drop(file);
        if new_only {
            if regular(path)?.is_some() {
                return Err(format!("Output file is occupied: {path}"));
            }
            rename_new(&partial, path)
        } else {
            fs::rename(&partial_path, paths::io_path(path))
                .map_err(|error| node_error(&error, "rename", path))
        }
    }
}

#[cfg(windows)]
fn rename_new(from: &str, dest: &str) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "Kernel32")]
    extern "system" {
        fn MoveFileExW(from: *const u16, to: *const u16, flags: u32) -> i32;
    }
    let from: Vec<_> = paths::io_path(from)
        .as_os_str()
        .encode_wide()
        .chain([0])
        .collect();
    let to: Vec<_> = paths::io_path(dest)
        .as_os_str()
        .encode_wide()
        .chain([0])
        .collect();
    if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), 0) } == 0 {
        return Err(node_error(&io::Error::last_os_error(), "rename", dest));
    }
    Ok(())
}

#[cfg(not(windows))]
fn rename_new(from: &str, dest: &str) -> Result<(), String> {
    let from = paths::io_path(from);
    fs::hard_link(&from, paths::io_path(dest)).map_err(|e| node_error(&e, "link", dest))?;
    fs::remove_file(&from).map_err(|e| e.to_string())
}

pub fn lock_package(io: &Output) -> Result<File, String> {
    let path = io.path(".totalcollect/collect.lock");
    io.protect(&path)?;
    directory(&io.path(".totalcollect"))?;
    regular(&path)?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // Delete-on-close releases the lock even if the collector terminates mid-copy.
        OpenOptions::new()
            .write(true)
            .create(true)
            .access_mode(0xc001_0000)
            .share_mode(0)
            .custom_flags(0x0420_0000)
            .open(paths::io_path(&path))
            .map_err(|error| node_error(&error, "open", &path))
    }
    #[cfg(not(windows))]
    {
        // The journal file is already part of the package and can hold an advisory lock.
        let path = io.path(JOURNAL);
        let file = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(paths::io_path(&path))
            .map_err(|error| node_error(&error, "open", &path))?;
        file.try_lock().map_err(|error| error.to_string())?;
        Ok(file)
    }
}

#[derive(Clone)]
pub struct Member {
    pub src: String,
    pub dest: String,
    pub size: u64,
}

#[derive(Default)]
pub struct Sequence {
    pub files: Vec<Member>,
    pub directories: Vec<String>,
    pub errors: Vec<String>,
}

fn visit_sequence(
    src: &str,
    dest: &str,
    sequence: &mut Sequence,
    names: &mut Names,
    warnings: &mut Warnings,
) {
    let entries = fs::read_dir(paths::io_path(src)).and_then(|entries| {
        entries
            .map(|entry| entry.map(|e| e.file_name().to_string_lossy().into_owned()))
            .collect::<io::Result<Vec<_>>>()
    });
    let mut entries = match entries {
        Ok(entries) => entries,
        Err(error) => {
            sequence
                .errors
                .push(format!("{src} ({})", node_error(&error, "scandir", src)));
            return;
        }
    };
    entries.sort_by(|a, b| paths::utf16_cmp(a, b));
    for name in entries {
        let path = inventory::join_native(src, &name);
        match inspect(&path) {
            Ok(Some(info)) if real_directory(&info) => {
                let child = names.claim(warnings, dest, &name, true, false);
                sequence.directories.push(child.clone());
                visit_sequence(&path, &child, sequence, names, warnings);
            }
            Ok(Some(info)) if info.is_file() => {
                let dest = names.claim(warnings, dest, &name, false, true);
                sequence.files.push(Member {
                    src: path,
                    dest,
                    size: info.len(),
                });
            }
            Ok(Some(_)) => sequence
                .errors
                .push(format!("{path} (Unsupported sequence member)")),
            Ok(None) => sequence.errors.push(format!(
                "{path} (ENOENT: no such file or directory, lstat '{path}')"
            )),
            Err(error) => sequence.errors.push(format!("{path} ({error})")),
        }
    }
}

pub fn sequence_contents(src: &str, dest: &str, warnings: &mut Vec<String>) -> Sequence {
    let mut sequence = Sequence {
        directories: vec![dest.into()],
        ..Default::default()
    };
    let mut slot_warnings = Warnings::default();
    match inspect(src) {
        Ok(Some(info)) if real_directory(&info) => visit_sequence(
            src,
            dest,
            &mut sequence,
            &mut Names::default(),
            &mut slot_warnings,
        ),
        Ok(Some(_)) => sequence
            .errors
            .push(format!("{src} (Expected a sequence folder)")),
        Ok(None) => sequence.errors.push(format!(
            "{src} (ENOENT: no such file or directory, lstat '{src}')"
        )),
        Err(error) => sequence.errors.push(format!("{src} ({error})")),
    }
    warnings.extend(slot_warnings.entries);
    sequence
}

#[derive(Serialize)]
pub struct ResultEntry {
    pub dest: String,
    pub status: &'static str,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub errors: Vec<String>,
}

pub struct Results {
    pub results: Vec<ResultEntry>,
    pub pointers: Vec<ResultEntry>,
    pub manifest: HashMap<String, String>,
    previous: HashMap<String, Value>,
    journal: Recorded,
    journal_path: String,
}

impl Results {
    pub fn relinked(&self, dest: &str, path: &str) -> Result<(), String> {
        if let Some(prior) = self
            .previous
            .get(dest)
            .filter(|prior| prior["status"] == "done")
        {
            let mut entry = prior.clone();
            let info =
                fs::metadata(paths::io_path(path)).map_err(|e| node_error(&e, "stat", path))?;
            entry["relinkedMtimeMs"] = json!(mtime(&info)?);
            record(&self.journal, &self.journal_path, &entry)?;
        }
        Ok(())
    }
}

fn mtime(info: &Metadata) -> Result<f64, String> {
    let modified = info.modified().map_err(|error| error.to_string())?;
    fn millis(duration: std::time::Duration) -> f64 {
        duration.as_secs() as f64 * 1000.0 + f64::from(duration.subsec_nanos()) / 1_000_000.0
    }
    Ok(match modified.duration_since(UNIX_EPOCH) {
        Ok(duration) => millis(duration),
        Err(error) => -millis(error.duration()),
    })
}

struct Journal {
    file: File,
    separate: bool,
}

impl Journal {
    fn record(&mut self, value: &Value) -> Result<(), String> {
        let separator = if self.separate { "\n" } else { "" };
        self.separate = false;
        self.file
            .write_all(format!("{separator}{}\n", js::stringify(value)).as_bytes())
            .map_err(|error| error.to_string())
    }
}

type Recorded = std::sync::Mutex<Option<Journal>>;

fn record(journal: &Recorded, path: &str, value: &Value) -> Result<(), String> {
    let mut journal = journal.lock().map_err(|_| "Copy journal lock failed")?;
    if journal.is_none() {
        let old = if regular(path)?.is_some() {
            fs::read(paths::io_path(path)).map_err(|e| node_error(&e, "read", path))?
        } else {
            Vec::new()
        };
        let file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(paths::io_path(path))
            .map_err(|e| node_error(&e, "open", path))?;
        *journal = Some(Journal {
            file,
            separate: !old.is_empty() && !old.ends_with(b"\n"),
        });
    }
    journal.as_mut().unwrap().record(value)
}

fn digest(path: &str) -> Result<String, String> {
    hash::file(&paths::io_path(path)).map_err(|e| node_error(&e, "open", path))
}

struct Session<'a> {
    previous: std::sync::Mutex<HashMap<String, Value>>,
    journal: Recorded,
    journal_path: String,
    io: &'a Output,
    hash: bool,
}

impl Session<'_> {
    fn copy_one(
        &self,
        source: &str,
        dest: &str,
        size: u64,
    ) -> Result<(&'static str, Option<String>), String> {
        let mut entry = json!({"src":source,"dest":dest,"size":size,"mtimeMs":null});
        let mut owned = false;
        let run: Result<(_, _), String> = (|| {
            let path = paths::io_path(source);
            let info = fs::metadata(&path).map_err(|error| node_error(&error, "stat", source))?;
            if !info.is_file() {
                return Err("Expected a regular source file".into());
            }
            entry["size"] = json!(info.len());
            entry["mtimeMs"] = json!(mtime(&info)?);
            let target = self.io.path(dest);
            let identity = |path| paths::path_key(path, "/");
            if identity(source) == identity(&target) {
                return Ok((
                    "in-place",
                    if self.hash {
                        Some(digest(source)?)
                    } else {
                        None
                    },
                ));
            }
            self.io.protect(&target)?;
            directory(&paths::native(&paths::parent_path(&target)))?;
            let current = regular(&target)?;
            let prior = self
                .previous
                .lock()
                .map_err(|_| "Copy history lock failed")?
                .get(dest)
                .cloned()
                .unwrap_or(Value::Null);
            let same = prior["src"]
                .as_str()
                .is_some_and(|prior| identity(prior) == identity(source));
            if prior["status"] == "done"
                && same
                && prior["size"].as_u64() == Some(info.len())
                && prior["mtimeMs"].as_f64() == entry["mtimeMs"].as_f64()
                && current.as_ref().is_some_and(|current| {
                    current.len() == info.len()
                        && mtime(current).ok() == prior["destMtimeMs"].as_f64()
                })
            {
                if !self.hash {
                    return Ok(("skipped", None));
                }
                let current_hash = digest(&target)?;
                if (prior["hash"].is_null() || prior["hash"] == current_hash)
                    && digest(source)? == current_hash
                {
                    if prior["hash"].is_null() {
                        let mut prior = prior.clone();
                        prior["hash"] = json!(current_hash);
                        record(&self.journal, &self.journal_path, &prior)?;
                    }
                    return Ok(("skipped", Some(current_hash)));
                }
            }
            if current.is_some() && !same {
                return Err("Destination belongs to another file".into());
            }
            if let Some(current) = &current {
                let known_stamp = prior.get("relinkedMtimeMs").is_some()
                    || !crate::prproj::extension_in(dest, "aep");
                if prior["status"] == "done" && known_stamp {
                    let mut stamps = [
                        prior["destMtimeMs"].as_f64(),
                        prior["relinkedMtimeMs"].as_f64(),
                    ]
                    .into_iter()
                    .flatten()
                    .peekable();
                    if stamps.peek().is_some() {
                        let current_stamp = mtime(current)?;
                        if stamps.all(|stamp| (current_stamp - stamp).abs() > 2000.0) {
                            return Err("Edited inside the package since it was collected, so it was left untouched. Package into a new folder".into());
                        }
                    }
                }
            }
            if current.is_none() {
                let mut pending = entry.clone();
                pending["status"] = json!("pending");
                record(&self.journal, &self.journal_path, &pending)?;
            }
            owned = true;
            self.io.atomic(&target, current.is_none(), |file, temp| {
                // 4 MB reads: io::copy File->File on Windows otherwise moves 8 KB at a time.
                let mut opened = io::BufReader::with_capacity(
                    1 << 22,
                    File::open(&path).map_err(|error| node_error(&error, "open", source))?,
                );
                io::copy(&mut opened, file)
                    .map_err(|error| node_error(&error, "copyfile", source))?;
                let after =
                    fs::metadata(&path).map_err(|error| node_error(&error, "stat", source))?;
                if after.len() != info.len() || after.modified().ok() != info.modified().ok() {
                    return Err("Source changed during copy".into());
                }
                file.set_times(
                    FileTimes::new().set_modified(info.modified().map_err(|e| e.to_string())?),
                )
                .map_err(|error| node_error(&error, "utime", temp))?;
                if self.hash {
                    let copied = digest(temp)?;
                    if copied != digest(source)? {
                        return Err("Checksum mismatch after copy".into());
                    }
                    entry["hash"] = json!(copied);
                }
                Ok(())
            })?;
            let target_info = fs::metadata(paths::io_path(&target))
                .map_err(|e| node_error(&e, "stat", &target))?;
            entry["destMtimeMs"] = json!(mtime(&target_info)?);
            entry["status"] = json!("done");
            self.previous
                .lock()
                .map_err(|_| "Copy history lock failed")?
                .insert(dest.to_owned(), entry.clone());
            record(&self.journal, &self.journal_path, &entry)?;
            Ok(("copied", entry["hash"].as_str().map(str::to_owned)))
        })();
        if let Err(error) = &run {
            if owned {
                entry["status"] = json!("failed");
                entry["error"] = json!(error);
                let _ = record(&self.journal, &self.journal_path, &entry);
            }
        }
        run.map_err(|error| format!("{dest} ({error})"))
    }
}

pub fn copy_files(
    plan: &Plan,
    prepared: &HashMap<String, Sequence>,
    io: &Output,
    hash: bool,
    concurrency: usize,
) -> Result<Results, String> {
    if concurrency == 0 {
        return Err("Invalid copy concurrency".into());
    }
    let journal = io.path(JOURNAL);
    directory(&io.path(".totalcollect"))?;
    let mut previous = HashMap::new();
    if regular(&journal)?.is_some() {
        let old = fs::read_to_string(paths::io_path(&journal))
            .map_err(|error| node_error(&error, "read", &journal))?;
        for entry in old
            .lines()
            .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        {
            if let Some(dest) = entry["dest"].as_str() {
                previous.insert(dest.to_owned(), entry);
            }
        }
    }
    let session = Session {
        previous: std::sync::Mutex::new(previous),
        journal: Recorded::default(),
        journal_path: journal,
        io,
        hash,
    };
    let pool = rayon::ThreadPoolBuilder::new()
        .num_threads(concurrency.min(plan.copies.len().max(plan.pointers.len()).max(1)))
        .build()
        .map_err(|error| error.to_string())?;
    let ran = pool.install(|| {
        plan.copies
            .par_iter()
            .map(|copy| {
                let sequence = prepared.get(&copy.dest);
                let mut errors = sequence.map(|s| s.errors.clone()).unwrap_or_default();
                let mut copied = false;
                let mut in_place =
                    paths::path_key(&copy.src, "/") == paths::path_key(&io.path(&copy.dest), "/");
                let mut manifest = Vec::new();
                if let Some(sequence) = sequence {
                    for dir in &sequence.directories {
                        let path = io.path(dir);
                        if in_place
                            && fs::metadata(paths::io_path(&path)).is_ok_and(|info| info.is_dir())
                        {
                            continue;
                        }
                        match io.protect(&path).and_then(|_| directory(&path)) {
                            Ok(created) => copied |= created,
                            Err(error) => errors.push(format!("{dir} ({error})")),
                        }
                    }
                }
                let jobs: Vec<_> = sequence.map_or_else(
                    || vec![(copy.src.as_str(), copy.dest.as_str(), copy.size)],
                    |sequence| {
                        sequence
                            .files
                            .iter()
                            .map(|file| (file.src.as_str(), file.dest.as_str(), file.size))
                            .collect()
                    },
                );
                for (src, dest, size) in jobs {
                    match session.copy_one(src, dest, size) {
                        Ok((status, digest)) => {
                            copied |= status == "copied";
                            in_place |= status == "in-place";
                            if let Some(digest) = digest {
                                manifest.push((dest.to_owned(), digest));
                            }
                        }
                        Err(error) => errors.push(error),
                    }
                }
                let status = if !errors.is_empty() {
                    "failed"
                } else if copied {
                    "copied"
                } else if in_place {
                    "in-place"
                } else {
                    "skipped"
                };
                (
                    ResultEntry {
                        dest: copy.dest.clone(),
                        status,
                        errors,
                    },
                    manifest,
                )
            })
            .collect::<Vec<_>>()
    });
    let (results, chunks): (Vec<_>, Vec<_>) = ran.into_iter().unzip();
    let pointers = pool.install(|| {
        plan.pointers
            .par_iter()
            .map(|pointer| {
                let path = io.path(&pointer.at);
                let content = pointer_html(&pointer.target, &pointer.bin_path);
                let write = (|| {
                    io.protect(&path)?;
                    if regular(&path)?.is_some() {
                        let old = fs::read(paths::io_path(&path))
                            .map_err(|error| node_error(&error, "read", &path))?;
                        if old != content.as_bytes() {
                            return Err("Pointer destination is occupied".into());
                        }
                    } else {
                        io.write(&path, content.as_bytes(), true)?;
                    }
                    Ok(())
                })();
                match write {
                    Ok(()) => ResultEntry {
                        dest: pointer.at.clone(),
                        status: "written",
                        errors: Vec::new(),
                    },
                    Err(error) => ResultEntry {
                        dest: pointer.at.clone(),
                        status: "failed",
                        errors: vec![error],
                    },
                }
            })
            .collect()
    });
    Ok(Results {
        results,
        pointers,
        manifest: chunks.into_iter().flatten().collect(),
        previous: session
            .previous
            .into_inner()
            .map_err(|_| "Copy history lock failed")?,
        journal: session.journal,
        journal_path: session.journal_path,
    })
}
