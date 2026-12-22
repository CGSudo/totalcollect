//! The real steps on made-up copies of Adobe's records in a temp folder. Nothing here touches this computer's Adobe files.
use crate::flow::{self, Fail, Host, Payload, VERSION};
use crate::{db, registry};
use std::cell::{Cell, RefCell};
use std::fs;
use std::path::{Path, PathBuf};

const PAYLOAD: Payload = Payload { panel: b"panel", tool: b"tool" };

struct Fake {
    root: PathBuf,
    open: RefCell<Vec<Vec<String>>>, // one answer per check, the last one repeats
    adobe: bool,
    wakes: bool,
    exit: i32,
    lists: Option<&'static str>, // version Adobe's installer writes; None writes nothing
    ran: RefCell<Vec<String>>,
    lines: RefCell<Vec<String>>,
    steps: Cell<usize>,
}
impl Fake {
    fn new(name: &str) -> Fake {
        let root = std::env::temp_dir().join(format!("tc-setup-test-{name}-{}", flow::stamp()));
        fs::create_dir_all(root.join("temp")).unwrap();
        Fake { root, open: RefCell::new(vec![vec![]]), adobe: true, wakes: true, exit: 0, lists: Some(VERSION), ran: Default::default(),
            lines: Default::default(), steps: Cell::new(0) }
    }
    /// Two old TotalCollect registrations beside another maker's panel, as Adobe leaves them.
    fn with_old(self) -> Self {
        db::run(&self.upi_db(), "CREATE TABLE Tb_ExtBasicInfo (ExtID INTEGER PRIMARY KEY, ExtIDInFile TEXT, ExtVersion TEXT);
            CREATE TABLE Tb_FilePath (FileID INTEGER PRIMARY KEY, FilePath TEXT);
            INSERT INTO Tb_ExtBasicInfo VALUES (1,'com.totalcollect.premiere','0.5.0'),(2,'com.other.panel','1.0.0'),(3,'com.totalcollect.premiere','0.6.0');
            INSERT INTO Tb_FilePath VALUES (1,'com.totalcollect.premiere_0.5.0'),(2,'com.other.panel_1.0.0'),(3,'com.totalcollect.premiere_0.6.0')");
        fs::write(self.panel_list(), "\u{feff}{\"extra\":1.50,\"plugins\":[{\"pluginId\":\"com.totalcollect.premiere\",\"versionString\":\"0.5.0\"},\
            {\"versionString\":\"1.0.0\",\"pluginId\":\"com.other.panel\",\"name\":\"Übung\"},{\"pluginId\":\"COM.totalcollect.premiere\",\"versionString\":\"0.6.0\"}]}").unwrap();
        self
    }
    fn files(&self, part: &str) -> Vec<PathBuf> {
        fs::read_dir(&self.root).unwrap().map(|e| e.unwrap().path()).filter(|p| p.to_string_lossy().contains(part)).collect()
    }
}
impl Drop for Fake {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}
impl Host for Fake {
    fn open_apps(&self) -> Vec<String> {
        let mut open = self.open.borrow_mut();
        if open.len() > 1 { open.remove(0) } else { open[0].clone() }
    }
    fn adobe_installer(&self) -> Option<PathBuf> {
        self.adobe.then(|| "upia".into())
    }
    fn run_adobe(&self, _: &Path, action: &str, argument: &str) -> std::io::Result<i32> {
        self.ran.borrow_mut().push(format!("{action} {argument}"));
        if action == "/install" {
            assert!([PAYLOAD.panel, crate::PAYLOAD.panel].contains(&&fs::read(argument).unwrap()[..]));
        }
        if let (0, "/install", Some(version)) = (self.exit, action, self.lists) {
            let mut list: serde_json::Value = fs::read_to_string(self.panel_list()).ok().map_or(serde_json::json!({"plugins":[]}), |t| serde_json::from_str(&t).unwrap());
            list["plugins"].as_array_mut().unwrap().push(serde_json::json!({"pluginId": registry::PLUGIN_ID, "versionString": version}));
            fs::write(self.panel_list(), list.to_string()).unwrap();
        }
        Ok(self.exit)
    }
    fn wake_creative_cloud(&self) -> bool { self.wakes }
    fn upi_db(&self) -> PathBuf { self.root.join("UPI.db") }
    fn panel_list(&self) -> PathBuf { self.root.join("premierepro.json") }
    fn tool(&self) -> PathBuf { self.root.join("Programs").join("TotalCollect").join("TotalCollect.exe") }
    fn temp(&self) -> PathBuf { self.root.join("temp") }
    fn log(&self, line: &str) { self.lines.borrow_mut().push(line.into()) }
    fn step(&self, done: usize) { self.steps.set(done) }
}

#[test]
fn installs_over_old_versions_and_leaves_one_entry() {
    let host = Fake::new("upgrade").with_old();
    let before = fs::read(host.panel_list()).unwrap();
    flow::install(&host, &PAYLOAD).unwrap();
    assert_eq!(flow::installed(&host).unwrap(), [VERSION]);
    assert_eq!(db::count(&host.upi_db()).unwrap(), 0);
    assert_eq!(host.steps.get(), 5);
    assert_eq!(fs::read(host.tool()).unwrap(), PAYLOAD.tool);
    // The other panel and unknown fields are kept.
    let list = fs::read_to_string(host.panel_list()).unwrap();
    assert!(list.starts_with(r#"{"extra":1.5,"plugins":[{"versionString":"1.0.0","pluginId":"com.other.panel","name":"Übung"}"#), "{list}");
    // Both backups hold the old state, and no temporary file stays behind.
    let backups = host.files(".bak");
    assert_eq!(backups.len(), 2);
    for backup in backups {
        if backup.to_string_lossy().contains("UPI.db") { assert_eq!(db::count(&backup).unwrap(), 2) } else { assert_eq!(fs::read(backup).unwrap(), before) }
    }
    assert!(host.files(".partial").is_empty() && fs::read_dir(host.temp()).unwrap().next().is_none());
}

#[test]
fn first_install_works_without_adobe_records() {
    let host = Fake::new("first");
    flow::install(&host, &PAYLOAD).unwrap();
    assert!(!host.upi_db().exists() && host.files(".bak").is_empty());
}

#[test]
fn refuses_while_an_adobe_app_is_open_and_changes_nothing() {
    let host = Fake::new("open").with_old();
    host.open.replace(vec![vec!["Premiere Pro".into()]]);
    let list = fs::read(host.panel_list()).unwrap();
    let fail = flow::install(&host, &PAYLOAD).unwrap_err();
    assert_eq!((fail.code(), fail), (2, Fail::AppsOpen(vec!["Premiere Pro".into()])));
    assert_eq!((db::count(&host.upi_db()).unwrap(), fs::read(host.panel_list()).unwrap()), (2, list));
    assert!(host.ran.borrow().is_empty() && !host.tool().exists());
}

#[test]
fn checks_again_before_each_change() {
    // Premiere opens after the first check: the database must stay as it was.
    let host = Fake::new("late").with_old();
    host.open.replace(vec![vec![], vec!["Premiere Pro".into()]]);
    assert_eq!(flow::install(&host, &PAYLOAD).unwrap_err().code(), 2);
    assert_eq!(db::count(&host.upi_db()).unwrap(), 2);
    // Premiere opens just before Adobe's installer would start.
    let host = Fake::new("later").with_old();
    host.open.replace(vec![vec![], vec![], vec![], vec!["Premiere Pro".into()]]);
    assert_eq!(flow::install(&host, &PAYLOAD).unwrap_err().code(), 2);
    assert!(host.ran.borrow().is_empty());
}

#[test]
fn a_failed_install_keeps_the_earlier_panel() {
    let before = |host: &Fake| fs::read(host.panel_list()).unwrap();
    // Creative Cloud will not start: nothing of Adobe's is touched.
    let mut host = Fake::new("asleep").with_old();
    host.wakes = false;
    let list = before(&host);
    assert_eq!(flow::install(&host, &PAYLOAD).unwrap_err(), Fail::CreativeCloudClosed);
    assert_eq!((before(&host), db::count(&host.upi_db()).unwrap(), host.ran.borrow().len()), (list, 2, 0));
    // Adobe's installer fails after the cleanup: the list goes back.
    let mut host = Fake::new("back").with_old();
    host.exit = -642;
    let list = before(&host);
    assert_eq!(flow::install(&host, &PAYLOAD).unwrap_err(), Fail::Adobe(-642));
    assert_eq!(before(&host), list);
}

#[test]
fn every_failure_has_its_own_code_and_words() {
    let mut host = Fake::new("cc");
    host.adobe = false;
    assert_eq!(flow::install(&host, &PAYLOAD).unwrap_err().code(), 3);

    let host = Fake::new("damaged").with_old();
    assert_eq!(flow::install(&host, &Payload { panel: b"", tool: b"" }).unwrap_err().code(), 4);
    assert_eq!(db::count(&host.upi_db()).unwrap(), 2);

    // A list Setup does not understand stops it before the database changes.
    let host = Fake::new("list").with_old();
    fs::write(host.panel_list(), r#"{"plugins":{}}"#).unwrap();
    assert_eq!(flow::install(&host, &PAYLOAD).unwrap_err().code(), 5);
    assert_eq!(db::count(&host.upi_db()).unwrap(), 2);

    let mut host = Fake::new("adobe");
    host.exit = 9;
    assert_eq!(flow::install(&host, &PAYLOAD).unwrap_err(), Fail::Adobe(9));

    let mut host = Fake::new("stale");
    host.lists = Some("0.5.0");
    assert_eq!(flow::install(&host, &PAYLOAD).unwrap_err(), Fail::Check(vec!["0.5.0".into()]));
    let mut host = Fake::new("silent");
    host.lists = None;
    let fail = flow::install(&host, &PAYLOAD).unwrap_err();
    assert_eq!(fail.code(), 7);
    let (what, fix) = fail.words();
    assert!(what.contains("does not list") && !fix.is_empty());
}

#[test]
fn a_locked_or_foreign_database_is_rolled_back() {
    let host = Fake::new("schema").with_old();
    db::run(&host.upi_db(), "DROP TABLE Tb_FilePath");
    assert_eq!(flow::install(&host, &PAYLOAD).unwrap_err().code(), 5);
    assert_eq!(db::count(&host.upi_db()).unwrap(), 2);
    assert!(host.ran.borrow().is_empty());
}

#[test]
fn uninstall_removes_everything_even_if_adobe_reports_an_error() {
    let mut host = Fake::new("remove").with_old();
    fs::create_dir_all(host.tool().parent().unwrap()).unwrap();
    fs::write(host.tool(), "tool").unwrap();
    host.exit = 1;
    flow::uninstall(&host).unwrap();
    assert_eq!(*host.ran.borrow(), ["/remove TotalCollect"]);
    assert_eq!((db::count(&host.upi_db()).unwrap(), flow::installed(&host).unwrap().len()), (0, 0));
    assert!(!host.tool().parent().unwrap().exists());
    assert!(fs::read_to_string(host.panel_list()).unwrap().contains("com.other.panel"));
    flow::uninstall(&host).unwrap(); // a second run finds nothing and is fine
}

#[test]
fn dry_run_writes_nothing() {
    let host = Fake::new("dry").with_old();
    let look = || fs::read_dir(&host.root).unwrap().map(|e| { let e = e.unwrap(); (e.path(), e.metadata().unwrap().modified().unwrap()) }).collect::<Vec<_>>();
    let before = look();
    flow::dry_run(&host, false).unwrap();
    assert_eq!(before, look());
    assert!(host.ran.borrow().is_empty());
    assert!(host.lines.borrow().iter().any(|l| l.ends_with("UPI.db: 2")));
}

#[test]
fn stamp_has_the_backup_form() {
    let stamp = flow::stamp();
    assert_eq!(stamp.len(), 23);
    assert!(("20261201".."21000101").contains(&&stamp[..8]), "{stamp}");
}

/// Times the real steps on copies: TC_COPIES is a folder with copies of UPI.db and premierepro.json, and the payload is the real one.
#[test]
#[ignore]
fn timing_on_copies() {
    let copies = PathBuf::from(std::env::var("TC_COPIES").unwrap());
    let host = Fake::new("timing");
    for name in ["UPI.db", "premierepro.json"] {
        fs::copy(copies.join(name), host.root.join(name)).unwrap();
    }
    let result = flow::install(&host, &crate::PAYLOAD);
    println!("{result:?}\n{}", host.lines.borrow().join("\n"));
    result.unwrap();
}
