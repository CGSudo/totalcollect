pub mod gzip;
pub mod hash;
pub mod paths;
pub mod pointer;

pub fn version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}
pub mod aep;
pub mod copy;
pub mod fonts;
pub mod inventory;
mod js;
pub mod planner;
pub mod prproj;
pub mod relink;
pub mod runlog;
pub mod verify;
