use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
};
use totalcollect::{aep, gzip, hash, prproj};

fn root() -> &'static Path {
    Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap()
}
fn golden(name: &str) -> PathBuf {
    root().join("engine/tests/golden").join(name)
}
fn replacement(path: &str) -> String {
    format!(
        "E:/TotalCollect-Golden/Media/{}",
        path.rsplit(['\\', '/'])
            .find(|s| !s.is_empty())
            .unwrap_or("undefined")
    )
}

#[test]
fn premiere_fixture_bytes_rebin_ids_and_round_trip() {
    let cases: Value = serde_json::from_str(include_str!("golden/prproj.json")).unwrap();
    for (file, metadata) in cases.as_object().unwrap() {
        let data = fs::read(root().join(file)).unwrap();
        let xml = String::from_utf8(gzip::gunzip(&data).unwrap()).unwrap();
        let original = prproj::parse_prproj(&xml).unwrap_or_else(|error| panic!("{file}: {error}"));
        for (mode, rebin) in [("paths", false), ("type", true)] {
            let rewritten = prproj::rewrite_prproj(
                &xml,
                "E:/TotalCollect-Golden/Result.prproj",
                rebin,
                |source| Some(replacement(source)),
            )
            .unwrap_or_else(|error| panic!("{file}, {mode}: {error}"));
            let name = metadata["name"].as_str().unwrap();
            let expected =
                gzip::gunzip(&fs::read(golden(&format!("{name}-{mode}.xml.gz"))).unwrap()).unwrap();
            let actual = rewritten.xml.as_bytes();
            if expected != actual {
                let start = expected
                    .iter()
                    .zip(actual)
                    .position(|(a, b)| a != b)
                    .unwrap_or(actual.len().min(expected.len()));
                let section = |bytes: &[u8]| {
                    String::from_utf8_lossy(
                        &bytes[start.saturating_sub(45)..(start + 450).min(bytes.len())],
                    )
                    .into_owned()
                };
                panic!(
                    "{file}, {mode} difference at {start}\nJS {}\nRust {}",
                    section(&expected),
                    section(actual)
                );
            }
            assert_eq!(
                json!(rewritten.rebin),
                metadata[mode]["rebin"],
                "{file}, {mode}"
            );
            let parsed = prproj::parse_prproj(&rewritten.xml).unwrap();
            assert_eq!(parsed.items.len(), original.items.len(), "{file}, {mode}");
        }
    }
}

#[test]
fn aep_fixtures_match_node_byte_digests() {
    let cases: Value = serde_json::from_str(include_str!("golden/aep.json")).unwrap();
    for (file, expected) in cases.as_object().unwrap() {
        let bytes = fs::read(root().join(file)).unwrap();
        let actual = aep::rewrite_aep(
            &bytes,
            "E:/TotalCollect-Golden/After Effects/Fx.aep",
            |source, _| Some(replacement(source)),
        )
        .unwrap_or_else(|error| panic!("{file}: {error}"));
        assert_eq!(
            hash::hex(&actual.bytes),
            expected.as_str().unwrap(),
            "{file}"
        );
        let original = aep::parse_aep(&bytes).unwrap();
        let rewritten = aep::parse_aep(&actual.bytes).unwrap();
        assert_eq!(original.footage.len(), rewritten.footage.len(), "{file}");
        for (before, after) in original.footage.iter().zip(&rewritten.footage) {
            assert_eq!(after.fullpath, replacement(&before.fullpath));
            assert_eq!(
                after.relative_hint.is_some(),
                before.relative_hint.is_some()
            );
        }
        assert!(aep::verify_aep_structure(&actual.bytes).is_ok(), "{file}");
    }
}
