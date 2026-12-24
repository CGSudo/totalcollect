//! What Setup does, in order, with every system call behind `Host`. Windows lives in `win.rs`; a Mac host plugs in the same way.
use crate::{db, registry};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub const VERSION: &str = env!("CARGO_PKG_VERSION");

pub trait Host {
    /// Names of the open apps that would block the install, ready to show.
    fn open_apps(&self) -> Vec<String>;
    /// Adobe's plugin installer, part of the Creative Cloud app.
    fn adobe_installer(&self) -> Option<PathBuf>;
    fn run_adobe(&self, exe: &Path, action: &str, argument: &str) -> std::io::Result<i32>;
    fn upi_db(&self) -> PathBuf;
    fn panel_list(&self) -> PathBuf;
    /// Where the command line tool goes, inside the user's own folders.
    fn tool(&self) -> PathBuf;
    fn temp(&self) -> PathBuf;
    fn log(&self, line: &str);
    fn step(&self, _done: usize) {}
    /// The file being worked on, for the window.
    fn file(&self, _name: &str) {}
    /// Adobe's installer waits five minutes and then fails when Creative Cloud is closed, so it is started first.
    fn wake_creative_cloud(&self) -> bool;
    /// Turns the update check at sign-in on or off.
    fn updates(&self, _on: bool) -> std::io::Result<()> {
        Ok(())
    }
}

pub struct Payload {
    pub panel: &'static [u8],
    pub tool: &'static [u8],
}

#[derive(Debug, PartialEq)]
pub enum Fail {
    AppsOpen(Vec<String>),
    NoCreativeCloud,
    Files(String),
    Records(String),
    Adobe(i32),
    Check(Vec<String>),
    CreativeCloudClosed,
}
impl Fail {
    pub fn code(&self) -> i32 {
        match self {
            Fail::AppsOpen(_) => 2,
            Fail::NoCreativeCloud => 3,
            Fail::Files(_) => 4,
            Fail::Records(_) => 5,
            Fail::Adobe(_) => 6,
            Fail::Check(_) => 7,
            Fail::CreativeCloudClosed => 9,
        }
    }
    /// What happened, then what to do about it.
    pub fn words(&self) -> (String, String) {
        let (what, fix) = match self {
            Fail::AppsOpen(apps) => (format!("{} must be closed first.", apps.join(" and ")), "Save your work and close what is open, then run Setup again."),
            Fail::NoCreativeCloud => ("The Creative Cloud app is missing. Adobe only adds panels through it.".into(),
                "Install Creative Cloud, sign in, then try again."),
            Fail::Files(_) => ("Setup could not change its files in your user folder. Premiere was not touched.".into(),
                "Close TotalCollect if it runs in a command window, check that the disk has space, then try again."),
            Fail::Records(_) => ("Setup could not change Adobe's list of installed panels.".into(),
                "Quit Creative Cloud from the icon near the clock, then try again. If that fails, restart the computer first."),
            Fail::Adobe(code) => (format!("Adobe's own installer stopped with code {code}."),
                "Check that Premiere Pro is 25.6 or newer, restart the Creative Cloud app, then try again."),
            Fail::Check(found) => (if found.is_empty() { "Adobe's installer finished, but Premiere does not list TotalCollect.".into() }
                else { format!("Premiere still lists TotalCollect {}.", found.join(" and ")) },
                "Close every Adobe app, then try again."),
            Fail::CreativeCloudClosed => ("Creative Cloud did not start. Adobe only adds and removes panels while it runs.".into(),
                "Open the Creative Cloud app, wait until it has loaded, then try again."),
        };
        (what, fix.into())
    }
    pub fn detail(&self) -> String {
        match self {
            Fail::Files(text) | Fail::Records(text) => text.clone(),
            other => format!("{other:?}"),
        }
    }
}

/// UTC time as `yyyyMMdd-HHmmss-fffffff`, the form the first installer gave its backups.
pub fn stamp() -> String {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    let (days, secs) = ((now.as_secs() / 86400) as i64, now.as_secs() % 86400);
    let z = days + 719468;
    let era = z / 146097;
    let doe = z % 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let (d, m) = (doy - (153 * mp + 2) / 5 + 1, if mp < 10 { mp + 3 } else { mp - 9 });
    let y = yoe + era * 400 + (m <= 2) as i64;
    format!("{y:04}{m:02}{d:02}-{:02}{:02}{:02}-{:07}", secs / 3600, secs / 60 % 60, secs % 60, now.subsec_nanos() / 100)
}

fn closed(host: &dyn Host) -> Result<(), Fail> {
    let open = host.open_apps();
    if open.is_empty() { Ok(()) } else { Err(Fail::AppsOpen(open)) }
}

fn with(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(suffix);
    name.into()
}

/// Versions Premiere lists now. No list yet means none.
pub fn installed(host: &dyn Host) -> Result<Vec<String>, String> {
    let list = host.panel_list();
    if !list.is_file() {
        return Ok(vec![]);
    }
    registry::versions(&fs::read_to_string(&list).map_err(|e| e.to_string())?)
}

fn awake(host: &dyn Host) -> Result<(), Fail> {
    if host.wake_creative_cloud() { Ok(()) } else { Err(Fail::CreativeCloudClosed) }
}

/// The panel list as Setup left it, and the backup of what it was.
struct Cleaned {
    text: String,
    backup: PathBuf,
}

/// Puts the earlier panel back after a failed install, unless Adobe has written the list since.
fn restore(host: &dyn Host, cleaned: &Cleaned) {
    let list = host.panel_list();
    if fs::read_to_string(&list).is_ok_and(|now| now == cleaned.text) {
        host.log(&format!("Put the earlier panel list back: {:?}", fs::copy(&cleaned.backup, &list).map(|_| ())));
    }
}

/// Removes earlier TotalCollect registrations from both of Adobe's records, with a backup of each beside it.
fn clean_records(host: &dyn Host) -> Result<Option<Cleaned>, Fail> {
    let stamp = stamp();
    let list = host.panel_list();
    // Read the list before the database changes: a broken list stops Setup while nothing is touched.
    let new_list = if list.is_file() {
        registry::without_ours(&fs::read_to_string(&list).map_err(|e| Fail::Records(e.to_string()))?).map_err(Fail::Records)?
    } else {
        None
    };
    let database = host.upi_db();
    if database.is_file() {
        closed(host)?;
        host.file("UPI.db");
        let backup = with(&database, &format!(".{stamp}.bak"));
        let removed = db::clean(&database, &backup).map_err(Fail::Records)?;
        if removed > 0 {
            host.log(&format!("Removed {removed} earlier TotalCollect registration(s). Backup: {}", backup.display()));
        }
    }
    if let Some(text) = new_list {
        closed(host)?;
        host.file("premierepro.json");
        let partial = with(&list, &format!(".{stamp}.partial"));
        let backup = with(&list, &format!(".{stamp}.bak"));
        let replaced = fs::write(&partial, &text).and_then(|()| fs::copy(&list, &backup)).and_then(|_| fs::rename(&partial, &list));
        if let Err(error) = replaced {
            let _ = fs::remove_file(&partial);
            return Err(Fail::Records(error.to_string()));
        }
        host.log(&format!("Cleaned the panel list. Backup: {}", backup.display()));
        return Ok(Some(Cleaned { text, backup }));
    }
    Ok(None)
}

struct Folder(PathBuf);
impl Drop for Folder {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn timed<T>(host: &dyn Host, number: usize, name: &str, work: impl FnOnce() -> Result<T, Fail>) -> Result<T, Fail> {
    let start = Instant::now();
    let result = work();
    host.log(&format!("{} {name}: {:.1} ms", if result.is_ok() { "ok  " } else { "FAIL" }, start.elapsed().as_secs_f64() * 1000.0));
    if result.is_ok() {
        host.step(number);
    }
    result
}

pub fn install(host: &dyn Host, payload: &Payload) -> Result<(), Fail> {
    host.log(&format!("Install TotalCollect {VERSION}"));
    let adobe = timed(host, 1, "Check that Adobe apps are closed", || {
        closed(host)?;
        host.adobe_installer().ok_or(Fail::NoCreativeCloud)
    })?;
    // Setup's own files come first, so a full disk or a locked file stops it before anything of Adobe's changes.
    let (_folder, package) = timed(host, 2, "Write Setup's files and start Creative Cloud", || {
        let written = write_files(host, payload).map_err(|e| Fail::Files(e.to_string()))?;
        awake(host)?;
        Ok(written)
    })?;
    let cleaned = timed(host, 3, "Remove earlier registrations", || clean_records(host))?;
    let result = timed(host, 4, "Run Adobe's plugin installer", || {
        closed(host)?;
        match host.run_adobe(&adobe, "/install", &package.to_string_lossy()) {
            Ok(0) => Ok(()),
            Ok(code) => Err(Fail::Adobe(code)),
            Err(error) => {
                host.log(&error.to_string());
                Err(Fail::Adobe(-1))
            }
        }
    })
    .and_then(|()| timed(host, 5, "Check the result", || expect(host, &[VERSION.to_string()])));
    if let (Err(Fail::Adobe(_) | Fail::Check(_)), Some(cleaned)) = (&result, &cleaned) {
        restore(host, cleaned);
    }
    result
}

fn write_files(host: &dyn Host, payload: &Payload) -> std::io::Result<(Folder, PathBuf)> {
    if payload.panel.is_empty() || payload.tool.is_empty() {
        return Err(std::io::Error::other("Setup is damaged. Download it again."));
    }
    let folder = host.temp().join(format!("TotalCollect-Setup-{}-{}", std::process::id(), stamp()));
    fs::create_dir(&folder)?; // fails if it exists, so nobody else's files are ever used
    let folder = Folder(folder);
    let package = folder.0.join(format!("TotalCollect-{VERSION}.ccx"));
    host.file(&format!("TotalCollect-{VERSION}.ccx"));
    fs::write(&package, payload.panel)?;

    let tool = host.tool();
    fs::create_dir_all(tool.parent().unwrap())?;
    let partial = with(&tool, ".partial");
    host.file("TotalCollect.exe");
    let written = fs::write(&partial, payload.tool).and_then(|()| fs::rename(&partial, &tool));
    if written.is_err() {
        let _ = fs::remove_file(&partial);
    }
    written?;
    Ok((folder, package))
}

/// Proves the result: Premiere lists exactly these versions. Adobe may write the list a moment after its installer ends.
fn expect(host: &dyn Host, wanted: &[String]) -> Result<(), Fail> {
    host.file("premierepro.json");
    let start = Instant::now();
    loop {
        let found = installed(host);
        if found.as_deref() == Ok(wanted) {
            return Ok(());
        }
        if start.elapsed() > Duration::from_secs(if cfg!(test) { 0 } else { 5 }) {
            return Err(found.map_or_else(Fail::Records, Fail::Check));
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

pub fn uninstall(host: &dyn Host) -> Result<(), Fail> {
    host.log("Remove TotalCollect");
    let adobe = timed(host, 1, "Check that Adobe apps are closed", || {
        closed(host)?;
        host.adobe_installer().ok_or(Fail::NoCreativeCloud)
    })?;
    timed(host, 2, "Remove the command line tool", || {
        let tool = host.tool();
        if tool.is_file() {
            host.file("TotalCollect.exe");
            fs::remove_file(&tool).map_err(|e| Fail::Files(e.to_string()))?;
        }
        let _ = fs::remove_dir(tool.parent().unwrap()); // only when empty
        awake(host)
    })?;
    timed(host, 3, "Run Adobe's plugin installer", || {
        // Its code is only noted: it also fails when there is nothing left to remove. The check at the end decides.
        host.log(&format!("Adobe's installer ended with {:?}", host.run_adobe(&adobe, "/remove", "TotalCollect")));
        Ok(())
    })?;
    timed(host, 4, "Remove registrations left behind", || clean_records(host).map(|_| ()))?;
    timed(host, 5, "Check the result", || expect(host, &[]))
}

/// Reads everything an install would read and says what it would do. Writes nothing.
pub fn dry_run(host: &dyn Host, remove: bool) -> Result<(), Fail> {
    let say = |text: String| host.log(&text);
    say(format!("Dry run for {} TotalCollect {VERSION}. Nothing is changed.", if remove { "removing" } else { "installing" }));
    let open = host.open_apps();
    say(format!("Open apps in the way: {}", if open.is_empty() { "none".into() } else { open.join(", ") }));
    let adobe = host.adobe_installer();
    say(format!("Adobe's plugin installer: {}", adobe.as_ref().map_or("not found".into(), |p| p.display().to_string())));
    let versions = installed(host).map_err(Fail::Records)?;
    say(format!("Premiere lists TotalCollect: {}", if versions.is_empty() { "no".into() } else { versions.join(", ") }));
    let database = host.upi_db();
    let rows = if database.is_file() { db::count(&database).map_err(Fail::Records)? } else { 0 };
    say(format!("Registrations to back up and remove from UPI.db: {rows}"));
    say(format!("Command line tool: {} {}", if remove { "would delete" } else { "would write" }, host.tool().display()));
    if !remove {
        say(format!("Then: run Adobe's installer with TotalCollect-{VERSION}.ccx and check that Premiere lists only {VERSION}"));
    }
    if adobe.is_none() {
        return Err(Fail::NoCreativeCloud);
    }
    closed(host)
}
