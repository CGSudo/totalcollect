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
