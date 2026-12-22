//! Adobe's plugin installer database, `UPI.db`, through the SQLite that ships with the system.
use std::ffi::{c_char, c_int, c_void, CStr, CString};
use std::path::Path;
use std::ptr::{null, null_mut};

type Handle = *mut c_void;
type Row = extern "C" fn(*mut c_void, c_int, *mut *mut c_char, *mut *mut c_char) -> c_int;

#[cfg_attr(windows, link(name = "winsqlite3", kind = "raw-dylib"))]
#[cfg_attr(target_os = "macos", link(name = "sqlite3"))]
extern "C" {
    fn sqlite3_open_v2(path: *const c_char, db: *mut Handle, flags: c_int, vfs: *const c_char) -> c_int;
    fn sqlite3_close(db: Handle) -> c_int;
    fn sqlite3_busy_timeout(db: Handle, ms: c_int) -> c_int;
    fn sqlite3_exec(db: Handle, sql: *const c_char, row: Option<Row>, state: *mut c_void, error: *mut *mut c_char) -> c_int;
    fn sqlite3_errmsg(db: Handle) -> *const c_char;
    fn sqlite3_backup_init(to: Handle, to_name: *const c_char, from: Handle, from_name: *const c_char) -> Handle;
    fn sqlite3_backup_step(backup: Handle, pages: c_int) -> c_int;
    fn sqlite3_backup_finish(backup: Handle) -> c_int;
}
const READ_ONLY: c_int = 1;
const READ_WRITE: c_int = 2;
const CREATE: c_int = 4;
const DONE: c_int = 101;

const COUNT: &str = "SELECT count(*) FROM Tb_ExtBasicInfo WHERE ExtIDInFile = 'com.totalcollect.premiere'";
const DELETE: &str = "DELETE FROM Tb_FilePath WHERE FilePath GLOB 'com.totalcollect.premiere_*'; \
    DELETE FROM Tb_ExtBasicInfo WHERE ExtIDInFile = 'com.totalcollect.premiere'";

struct Db(Handle);
impl Drop for Db {
    fn drop(&mut self) {
        unsafe { sqlite3_close(self.0) };
    }
}
impl Db {
    fn open(path: &Path, flags: c_int) -> Result<Db, String> {
        let name = CString::new(path.to_str().ok_or("The path to UPI.db is not valid Unicode.")?).map_err(|e| e.to_string())?;
        let mut db = Db(null_mut());
        let code = unsafe { sqlite3_open_v2(name.as_ptr(), &mut db.0, flags, null()) };
        db.check(code, "Open UPI.db")?;
        // Creative Cloud keeps running in the background and may hold a short lock.
        unsafe { sqlite3_busy_timeout(db.0, 3000) };
        Ok(db)
    }
    fn check(&self, code: c_int, what: &str) -> Result<(), String> {
        if code == 0 {
            return Ok(());
        }
        let text = if self.0.is_null() { "out of memory".into() } else { unsafe { CStr::from_ptr(sqlite3_errmsg(self.0)) }.to_string_lossy() };
        Err(format!("{what}: {text} ({code})"))
    }
    fn exec(&self, sql: &str) -> Result<(), String> {
        let text = CString::new(sql).unwrap();
        self.check(unsafe { sqlite3_exec(self.0, text.as_ptr(), None, null_mut(), null_mut()) }, sql)
    }
    fn count(&self) -> Result<usize, String> {
        extern "C" fn row(state: *mut c_void, _: c_int, values: *mut *mut c_char, _: *mut *mut c_char) -> c_int {
            unsafe { *(state as *mut usize) = CStr::from_ptr(*values).to_str().ok().and_then(|n| n.parse().ok()).unwrap_or(0) };
            0
        }
        let mut found = 0usize;
        let sql = CString::new(COUNT).unwrap();
        self.check(unsafe { sqlite3_exec(self.0, sql.as_ptr(), Some(row), &mut found as *mut usize as *mut c_void, null_mut()) }, COUNT)?;
        Ok(found)
    }
}

/// How many TotalCollect rows there are. Writes nothing.
pub fn count(path: &Path) -> Result<usize, String> {
    Db::open(path, READ_ONLY)?.count()
}

/// Takes every TotalCollect row out, after a full copy of the database. Any row must go: Adobe's installer adds the new
/// version beside the old one, and Premiere loads the first.
pub fn clean(path: &Path, backup: &Path) -> Result<usize, String> {
    let db = Db::open(path, READ_WRITE)?;
    if db.count()? == 0 {
        return Ok(0);
    }
    db.exec("BEGIN IMMEDIATE")?;
    let result = (|| {
        let found = db.count()?;
        if found > 0 {
            copy(path, backup)?;
            db.exec(DELETE)?;
        }
        db.exec("COMMIT")?;
        Ok(found)
    })();
    if result.is_err() {
        let _ = db.exec("ROLLBACK");
    }
    result
}

fn copy(path: &Path, backup: &Path) -> Result<(), String> {
    let from = Db::open(path, READ_ONLY)?;
    let to = Db::open(backup, READ_WRITE | CREATE)?;
    let main = c"main".as_ptr();
    let job = unsafe { sqlite3_backup_init(to.0, main, from.0, main) };
    if job.is_null() {
        return to.check(1, "Start the UPI.db backup");
    }
    let step = unsafe { sqlite3_backup_step(job, -1) };
    let finish = unsafe { sqlite3_backup_finish(job) };
    if step != DONE {
        return Err(format!("The UPI.db backup stopped ({step})."));
    }
    to.check(finish, "Finish the UPI.db backup")
}

#[cfg(test)]
pub fn run(path: &Path, sql: &str) {
    Db::open(path, READ_WRITE | CREATE).unwrap().exec(sql).unwrap();
}
