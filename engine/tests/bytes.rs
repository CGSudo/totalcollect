use totalcollect::{gzip, hash, paths, pointer};

#[test]
fn stored_gzip_matches_node_at_block_boundaries() {
    for (len, expected) in [
        (0, &include_bytes!("golden/gzip-0.gz")[..]),
        (65_535, &include_bytes!("golden/gzip-65535.gz")[..]),
        (65_536, &include_bytes!("golden/gzip-65536.gz")[..]),
        (131_070, &include_bytes!("golden/gzip-131070.gz")[..]),
    ] {
        let source: Vec<u8> = (0..len).map(|i| (i * 31 + 7) as u8).collect();
        assert_eq!(gzip::gzip(&source), expected, "length {len}");
        assert_eq!(gzip::gunzip(expected).unwrap(), source);
    }
}

#[test]
fn sha256_matches_node() {
    let cases: Vec<(String, String)> =
        serde_json::from_str(include_str!("golden/hash.json")).unwrap();
    for (source, expected) in cases {
        assert_eq!(hash::hex(source.as_bytes()), expected);
    }
}

#[test]
fn path_keys_match_node() {
    let cases: Vec<(String, String, String)> =
        serde_json::from_str(include_str!("golden/path-keys.json")).unwrap();
    for (source, base, expected) in cases {
        assert_eq!(paths::path_key(&source, &base), expected, "{source}");
    }
}

#[test]
fn pointer_matches_node() {
    assert_eq!(
        pointer::pointer_html("../A & B/é?#.mov", &["Top".into(), "A & B \"<>".into()]),
        include_str!("golden/pointer.html")
    );
}
