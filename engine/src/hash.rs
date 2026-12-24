use sha2::{Digest, Sha256};
use std::fs::File;
use std::io;
use std::path::Path;

pub fn hex(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

pub fn file(path: &Path) -> io::Result<String> {
    let mut digest = Sha256::new();
    io::copy(
        &mut io::BufReader::with_capacity(1 << 22, File::open(path)?),
        &mut digest,
    )?;
    Ok(format!("{:x}", digest.finalize()))
}
