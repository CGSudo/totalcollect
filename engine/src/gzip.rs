use flate2::{read::GzDecoder, Crc};
use std::io::{self, Read};

pub fn gunzip(bytes: &[u8]) -> io::Result<Vec<u8>> {
    let mut output = Vec::new();
    GzDecoder::new(bytes).read_to_end(&mut output)?;
    Ok(output)
}

pub fn gzip(bytes: &[u8]) -> Vec<u8> {
    const LIMIT: usize = 65_535;
    let blocks = bytes.len().div_ceil(LIMIT).max(1);
    let mut output = Vec::with_capacity(bytes.len() + 18 + blocks * 5);
    output.extend_from_slice(&[31, 139, 8, 0, 0, 0, 0, 0, 0, 255]);
    for index in 0..blocks {
        let start = index * LIMIT;
        let block = &bytes[start..(start + LIMIT).min(bytes.len())];
        let len = block.len() as u16;
        output.push(u8::from(index + 1 == blocks));
        output.extend_from_slice(&len.to_le_bytes());
        output.extend_from_slice(&(!len).to_le_bytes());
        output.extend_from_slice(block);
    }
    let mut crc = Crc::new();
    crc.update(bytes);
    output.extend_from_slice(&crc.sum().to_le_bytes());
    output.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
    output
}
