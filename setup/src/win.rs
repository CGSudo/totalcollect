//! Everything Windows: processes, Adobe's folders, the log. The window is in `window.rs`.
use crate::flow::{self, Host};
use std::io::Write;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use windows::Win32::Foundation::CloseHandle;
use windows::Win32::System::Diagnostics::ToolHelp::*;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const ATTEMPTS: usize = 3;
const ADOBE_LIMIT: Duration = Duration::from_secs(60);
/// The code Adobe's installer itself gives after waiting five minutes for Creative Cloud.
const ADOBE_NO_ANSWER: i32 = -642;

/// Process name (without .exe) and the name to show. Creative Cloud's background services may keep running.
const BLOCKERS: [(&str, &str); 9] = [
    ("Adobe Premiere Pro", "Premiere Pro"),
    ("Adobe Premiere Pro (Beta)", "Premiere Pro (Beta)"),
    ("AfterFX", "After Effects"),
    ("AfterFX (Beta)", "After Effects (Beta)"),
    ("Adobe After Effects", "After Effects"),
    ("Adobe Media Encoder", "Media Encoder"),
    ("Adobe Media Encoder (Beta)", "Media Encoder (Beta)"),
    ("UnifiedPluginInstallerAgent", ADOBE_INSTALLER),
    ("UPIA", ADOBE_INSTALLER),
];
pub const ADOBE_INSTALLER: &str = "Adobe's plugin installer";

pub struct Windows {
    pub tell: Option<fn(serde_json::Value)>,
    pub print: bool,
    pub log_file: Option<PathBuf>,
}

fn env(name: &str) -> PathBuf {
    std::env::var_os(name).unwrap_or_default().into()
}

pub fn log_path() -> PathBuf {
    env("LOCALAPPDATA").join("TotalCollect").join("setup.log")
}

/// Names of everything running, in lower case and without .exe. None when Windows will not say.
fn running() -> Option<Vec<String>> {
    let mut names = vec![];
    unsafe {
        let all = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0).ok()?;
        let mut entry = PROCESSENTRY32W { dwSize: size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        let mut more = Process32FirstW(all, &mut entry).is_ok();
        while more {
            let end = entry.szExeFile.iter().position(|&c| c == 0).unwrap_or(entry.szExeFile.len());
            let name = String::from_utf16_lossy(&entry.szExeFile[..end]).to_lowercase();
            names.push(name.strip_suffix(".exe").unwrap_or(&name).to_string());
            more = Process32NextW(all, &mut entry).is_ok();
        }
        let _ = CloseHandle(all);
    }
    Some(names)
}

/// The Creative Cloud part Adobe's installer talks to.
fn creative_cloud_runs() -> bool {
    running().is_some_and(|names| names.iter().any(|name| name == "adobe desktop service"))
}

const RUN_KEY: windows::core::PCWSTR = windows::core::w!(r"Software\Microsoft\Windows\CurrentVersion\Run");
const RUN_NAME: windows::core::PCWSTR = windows::core::w!("TotalCollect updates");

/// Setup's own copy, which looks for updates.
fn updater() -> PathBuf {
    env("LOCALAPPDATA").join(r"Programs\TotalCollect\TotalCollect-Setup.exe")
}

/// Runs one of Windows' own tools without a window and gives back what it printed.
fn system(tool: &str, args: &[&std::ffi::OsStr]) -> Result<String, String> {
    let exe = env("SystemRoot").join("System32").join(tool);
    let done = std::process::Command::new(exe).args(args).creation_flags(CREATE_NO_WINDOW).output().map_err(|e| format!("{tool}: {e}"))?;
    if !done.status.success() {
        return Err(format!("{tool} stopped with {}: {}", done.status, String::from_utf8_lossy(&done.stderr).trim()));
    }
    Ok(String::from_utf8_lossy(&done.stdout).into_owned())
}

/// Looks for a newer release and installs it. With `dry` it stops after the download has been checked.
pub fn update(host: &Windows, dry: bool) -> Result<(), String> {
    let folder = env("LOCALAPPDATA").join("TotalCollect").join("update");
    let _ = std::fs::remove_dir_all(&folder); // the last update's Setup
    // Sign-in can come before the network, so curl keeps trying for a few minutes.
    let web = ["-fsSL", "--proto", "=https", "--proto-redir", "=https", "--retry", "8", "--retry-all-errors", "--retry-delay", "20", "-A", "TotalCollect-Setup"];
    let curl = |more: &[&std::ffi::OsStr]| system("curl.exe", &[&web.map(std::ffi::OsStr::new)[..], more].concat());
    let Some(offer) = crate::update::offer(&curl(&[crate::update::LATEST.as_ref()])?, flow::VERSION) else {
        host.log(&format!("TotalCollect {} is up to date.", flow::VERSION));
        return Ok(());
    };
    std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    let setup = folder.join(format!("TotalCollect-{}-Setup.exe", offer.version));
    curl(&["-o".as_ref(), setup.as_os_str(), offer.url.as_ref()])?;
    let printed = system("certutil.exe", &["-hashfile".as_ref(), setup.as_os_str(), "SHA256".as_ref()])?;
    if !printed.lines().any(|line| line.trim().replace(' ', "").eq_ignore_ascii_case(&offer.sha256)) {
        let _ = std::fs::remove_file(&setup);
        return Err(format!("The download of {} does not match its checksum, so it was deleted.", offer.version));
    }
    host.log(&format!("Downloaded and checked TotalCollect {}.", offer.version));
    if dry {
        return Ok(());
    }
    while !host.open_apps().is_empty() {
        std::thread::sleep(Duration::from_secs(30));
    }
    // Not waited for: the new Setup replaces this file, which has to be closed by then.
    std::process::Command::new(&setup).arg("--silent").creation_flags(CREATE_NO_WINDOW).spawn().map(|_| ()).map_err(|e| e.to_string())
}

impl Host for Windows {
    fn open_apps(&self) -> Vec<String> {
        let Some(names) = running() else { return vec!["Adobe apps".into()] }; // cannot look, so do not claim they are closed
        let mut open: Vec<String> = vec![];
        for name in names {
            if let Some((_, shown)) = BLOCKERS.iter().find(|(process, _)| process.to_lowercase() == name) {
                if !open.iter().any(|o| o == shown) {
                    open.push(shown.to_string());
                }
            }
        }
        open.sort_by_key(|name| BLOCKERS.iter().position(|(_, shown)| shown == name));
        open
    }
    fn adobe_installer(&self) -> Option<PathBuf> {
        Some(env("ProgramFiles").join(r"Common Files\Adobe\Adobe Desktop Common\RemoteComponents\UPI\UnifiedPluginInstallerAgent\UnifiedPluginInstallerAgent.exe"))
            .filter(|path| path.is_file())
    }
    fn run_adobe(&self, exe: &Path, action: &str, argument: &str) -> std::io::Result<i32> {
        let null = std::process::Stdio::null;
        let mut code = ADOBE_NO_ANSWER;
        let panel = env("APPDATA").join(r"Adobe\UXP\Plugins\External").join(format!("{}_{}", crate::registry::PLUGIN_ID, flow::VERSION));
        let names = || std::fs::read_dir(&panel).into_iter().flatten().flatten().map(|entry| entry.file_name());
        let mut seen: std::collections::HashSet<_> = names().collect();
        self.file(argument.rsplit('\\').next().unwrap_or(argument));
        for attempt in 1..=ATTEMPTS {
            let start = Instant::now();
            let mut agent = std::process::Command::new(exe).raw_arg(format!("{action} \"{argument}\"")).creation_flags(CREATE_NO_WINDOW)
                .stdin(null()).stdout(null()).stderr(null()).spawn()?;
            // It only passes the request to Creative Cloud, so stopping it leaves nothing half done. A normal run takes two seconds.
            code = loop {
                for name in names() {
                    if seen.insert(name.clone()) {
                        self.file(&name.to_string_lossy());
                    }
                }
                if let Some(status) = agent.try_wait()? {
                    break status.code().unwrap_or(-1);
                }
                if start.elapsed() > ADOBE_LIMIT {
                    let _ = agent.kill();
                    let _ = agent.wait();
                    break ADOBE_NO_ANSWER;
                }
                std::thread::sleep(Duration::from_millis(50));
            };
            self.log(&format!("Adobe's installer, try {attempt}: code {code} after {} ms", start.elapsed().as_millis()));
            if code == 0 || (action != "/install" && code != ADOBE_NO_ANSWER) || attempt == ATTEMPTS {
                break;
            }
            std::thread::sleep(Duration::from_secs(3)); // Creative Cloud may still be loading
        }
        Ok(code)
    }
    fn wake_creative_cloud(&self) -> bool {
        if creative_cloud_runs() {
            return true;
        }
        let start = Instant::now();
        self.file("Creative Cloud.exe");
        // The same command Windows runs at sign-in, so no window opens.
        let app = env("ProgramFiles").join(r"Adobe\Adobe Creative Cloud\ACC\Creative Cloud.exe");
        let null = std::process::Stdio::null;
        if let Err(error) = std::process::Command::new(app).arg("--showwindow=false").stdin(null()).stdout(null()).stderr(null()).spawn() {
            self.log(&format!("Creative Cloud did not start: {error}"));
            return false;
        }
        while !creative_cloud_runs() {
            if start.elapsed() > Duration::from_secs(45) {
                self.log("Creative Cloud did not start in 45 s");
                return false;
            }
            std::thread::sleep(Duration::from_millis(200));
        }
        self.log(&format!("Started Creative Cloud in {} ms", start.elapsed().as_millis()));
        true
    }
    fn updates(&self, on: bool) -> std::io::Result<()> {
        use windows::Win32::System::Registry::*;
        let copy = updater();
        if !on {
            let _ = unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, RUN_KEY, RUN_NAME) };
            let removed = if copy.is_file() { std::fs::remove_file(&copy) } else { Ok(()) };
            let _ = std::fs::remove_dir(copy.parent().unwrap()); // only when empty
            return removed;
        }
        let own = std::env::current_exe()?;
        if own != copy {
            std::fs::create_dir_all(copy.parent().unwrap())?;
            std::fs::copy(own, &copy)?;
        }
        let command: Vec<u16> = format!("\"{}\" --update\0", copy.display()).encode_utf16().collect();
        unsafe { RegSetKeyValueW(HKEY_CURRENT_USER, RUN_KEY, RUN_NAME, REG_SZ.0, Some(command.as_ptr().cast()), (command.len() * 2) as u32) }.ok()?;
        Ok(())
    }
    fn upi_db(&self) -> PathBuf {
        env("APPDATA").join(r"Adobe\UPI\Configuration\DB\UPI.db")
    }
    fn panel_list(&self) -> PathBuf {
        env("APPDATA").join(r"Adobe\UXP\PluginsInfo\v1\premierepro.json")
    }
    fn tool(&self) -> PathBuf {
        env("LOCALAPPDATA").join(r"Programs\TotalCollect\TotalCollect.exe")
    }
    fn temp(&self) -> PathBuf {
        std::env::temp_dir()
    }
    fn log(&self, line: &str) {
        if self.print {
            let _ = writeln!(std::io::stdout(), "{line}"); // println! would panic without a console
        }
        if let Some(path) = &self.log_file {
            let _ = std::fs::create_dir_all(path.parent().unwrap());
            if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
                let _ = writeln!(file, "{} {line}", flow::stamp());
            }
        }
    }
    fn step(&self, done: usize) {
        if let Some(tell) = self.tell {
            tell(serde_json::json!({"type": "step", "done": done}));
        }
    }
    fn file(&self, name: &str) {
        if let Some(tell) = self.tell {
            tell(serde_json::json!({"type": "file", "name": name}));
        }
    }
}
