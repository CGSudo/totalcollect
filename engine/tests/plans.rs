use serde_json::{json, Value};
use std::{fs, path::Path};
use totalcollect::{gzip, planner};

fn difference(expected: &Value, actual: &Value, field: &str) -> Option<String> {
    if !expected.is_object() && !expected.is_array() && expected == actual {
        return None;
    }
    match (expected, actual) {
        (Value::Object(a), Value::Object(b)) => {
            if a.keys().ne(b.keys()) {
                return Some(format!("{field} keys: {:?} vs {:?}", a.keys(), b.keys()));
            }
            a.iter()
                .find_map(|(k, v)| difference(v, &b[k], &format!("{field}.{k}")))
        }
        (Value::Array(a), Value::Array(b)) => a
            .iter()
            .zip(b)
            .enumerate()
            .find_map(|(i, (a, b))| difference(a, b, &format!("{field}[{i}]")))
            .or_else(|| {
                (a.len() != b.len()).then(|| format!("{field} length: {} vs {}", a.len(), b.len()))
            }),
        (Value::Number(a), Value::Number(b)) if a.as_f64() == b.as_f64() => None,
        _ => Some(format!("{field}: {expected} vs {actual}")),
    }
}

#[test]
fn fixture_plans_match_node() {
    let engine = Path::new(env!("CARGO_MANIFEST_DIR"));
    let root = engine.parent().unwrap();
    let cases: Value = serde_json::from_str(include_str!("golden/prproj.json")).unwrap();
    let mut differences = Vec::new();
    for (file, metadata) in cases.as_object().unwrap() {
        let file = root.join(file);
        let name = metadata["name"].as_str().unwrap();
        let expected = fs::read(engine.join(format!("tests/golden/{name}-plans.json.gz"))).unwrap();
        let expected: Value = serde_json::from_slice(&gzip::gunzip(&expected).unwrap()).unwrap();
        for structure in ["bins", "type", "flat", "disk"] {
            let options = planner::Options {
                structure: structure.into(),
                dest_dir: "E:/TotalCollect-Golden".into(),
                reserved_names: vec![file.file_name().unwrap().to_string_lossy().into_owned()],
                ..Default::default()
            };
            let actual = json!(planner::plan_collect(&expected["input"], &options).unwrap());
            if let Some(diff) = difference(&expected["plans"][structure], &actual, "$") {
                differences.push(format!("{name} {structure} {diff}"));
            }
        }
    }
    assert!(differences.is_empty(), "{}", differences.join("\n"));
}
