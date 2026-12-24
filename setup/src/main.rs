#![cfg_attr(not(test), windows_subsystem = "windows")]
//! TotalCollect Setup. See README.md for the parts, the options and the exit codes.
mod db;
mod flow;
mod registry;
mod update;
#[cfg(test)]
mod tests;
#[cfg(windows)]
mod win;
#[cfg(windows)]
mod window;

use flow::{Fail, Payload};

const PAYLOAD: Payload = Payload {
    panel: include_bytes!(concat!(env!("OUT_DIR"), "/panel.ccx")),
    tool: include_bytes!(concat!(env!("OUT_DIR"), "/TotalCollect.exe")),
};
const HELP: &str = "TotalCollect Setup

  (no option)   open the Setup window
  --silent      install without a window
  --uninstall   remove TotalCollect; add --silent for no window
  --update      install the newest version from GitHub once the Adobe apps are closed;
                with --dry-run it only downloads and checks it
  --dry-run     say what would happen and change nothing; works with --uninstall
  --plain       use plain Windows dialogs instead of the Setup window
  --help        show this text

Exit codes: 0 done, 1 wrong option, 2 an Adobe app is open, 3 Creative Cloud is missing,
4 Setup's own files could not be changed, 5 Adobe's records could not be read or cleaned,
6 Adobe's installer failed, 7 the check afterwards failed, 8 closed without finishing, 10 the update check failed";

#[cfg(windows)]
fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let has = |name: &str| args.iter().any(|a| a == name);
    let (silent, remove, dry) = (has("--silent"), has("--uninstall"), has("--dry-run"));
    let unknown = args.iter().find(|a| !["--silent", "--uninstall", "--update", "--dry-run", "--plain", "--help"].contains(&a.as_str()));
    if has("--help") || unknown.is_some() {
        window::attach_console();
        let host = win::Windows { tell: None, print: true, log_file: None };
        if let Some(name) = unknown {
            flow::Host::log(&host, &format!("Unknown option {name}\n"));
        }
        flow::Host::log(&host, HELP);
        std::process::exit(unknown.is_some() as i32);
    }
    if has("--update") {
        let host = win::Windows { tell: None, print: dry, log_file: Some(win::log_path()) };
        if dry {
            window::attach_console();
        }
        let result = win::update(&host, dry);
        if let Err(error) = &result {
            flow::Host::log(&host, &format!("No update: {error}"));
        }
        std::process::exit(if result.is_ok() { 0 } else { 10 });
    }
    if !silent && !dry {
        std::process::exit(window::run(remove, has("--plain")));
    }
    window::attach_console();
    let host = win::Windows { tell: None, print: true, log_file: (!dry).then(win::log_path) };
    let result = if dry { flow::dry_run(&host, remove) } else { act(&host, remove) };
    std::process::exit(report(&host, &result));
}

#[cfg(not(windows))]
fn main() {
    eprintln!("Setup runs on Windows only. The Mac version is planned: docs/plan-mac.md");
    std::process::exit(1);
}

fn act(host: &dyn flow::Host, remove: bool) -> Result<(), Fail> {
    if remove { flow::uninstall(host) } else { flow::install(host, &PAYLOAD) }?;
    // The panel works without updates, so a problem here is only noted.
    match host.updates(!remove) {
        Ok(()) => host.log(if remove { "Automatic updates are off." } else { "Automatic updates are on." }),
        Err(error) => host.log(&format!("Automatic updates could not be changed: {error}")),
    }
    Ok(())
}

/// Writes the outcome to the log and gives the exit code.
fn report(host: &dyn flow::Host, result: &Result<(), Fail>) -> i32 {
    match result {
        Ok(()) => {
            host.log("Finished.");
            0
        }
        Err(fail) => {
            let (what, fix) = fail.words();
            host.log(&format!("{what} {fix} [{}: {}]", fail.code(), fail.detail()));
            fail.code()
        }
    }
}
