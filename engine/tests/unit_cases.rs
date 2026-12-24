use serde_json::{json, Value};
use totalcollect::{
    aep, fonts,
    inventory::{arr, strv, truth},
    planner, pointer, prproj,
};

fn unhex(value: &Value) -> Vec<u8> {
    strv(value)
        .as_bytes()
        .chunks_exact(2)
        .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap())
        .collect()
}

fn text(path: &Value) -> Vec<String> {
    arr(path).iter().map(|s| strv(s).to_owned()).collect()
}

fn options(value: &Value) -> planner::Options {
    let mut result = planner::Options::default();
    if let Some(structure) = value["structure"].as_str() {
        result.structure = structure.into();
    }
    if let Some(proxy) = value["proxyMode"].as_str() {
        result.proxy_mode = proxy.into();
    }
    result.dest_dir = strv(&value["destDir"]).into();
    result.reserved_names = text(&value["reservedNames"]);
    result.sequences = text(&value["sequences"]);
    result.in_place = truth(&value["inPlace"]);
    result.outside_only = truth(&value["outsideProjectOnly"]);
    result.used_only = truth(&value["usedOnly"]);
    result.clean = truth(&value["clean"]);
    result.skip_muted = truth(&value["skipMuted"]);
    result.skip_disabled = truth(&value["skipDisabled"]);
    result.used_angles_only = truth(&value["usedAnglesOnly"]);
    result.name_after_panel = truth(&value["nameAfterPanel"]);
    result.fonts = value["fonts"] != false;
    result.luts = value["luts"] != false;
    result.mogrt = value["mogrt"] != false;
    result.graphics_media = value["graphicsMedia"] != false;
    result.sidecars = value["sidecars"] != false;
    result.previews = truth(&value["previews"]);
    result
}

fn replay(case: &Value) -> Result<Value, String> {
    let args = &case["args"];
    let source = strv(&args[0]);
    Ok(match strv(&case["method"]) {
        "planCollect" => json!(planner::plan_collect(&args[0], &options(&args[1]))?),
        "cleanPrproj" => json!(prproj::clean_prproj(source, args[1].as_array().unwrap())?),
        "pointerHtml" => json!(pointer::pointer_html(source, &text(&args[1]["binPath"]))),
        "mediaPathKey" => json!(prproj::media_path_key(source, strv(&args[1]))),
        "parsePrproj" => json!(prproj::parse_prproj(source)?),
        "rewritePrproj" => {
            let result = prproj::rewrite_prproj_with_sequences(
                source,
                strv(&args[1]["target"]),
                truth(&args[1]["rebinByType"]),
                args[1]["chosenSequences"].as_array().map(Vec::as_slice),
                |path| args[2][path].as_str().map(str::to_owned),
            )?;
            let mut value = json!({"xml":result.xml, "linked":result.linked});
            if let Some(rebin) = result.rebin {
                value["rebin"] = json!(rebin);
            }
            value
        }
        "parseAep" => json!(aep::parse_aep(&unhex(&args[0]))?),
        "rewriteAep" => {
            let result = aep::rewrite_aep(&unhex(&args[0]), strv(&args[1]), |path, _| {
                args[2][path].as_str().map(str::to_owned)
            })?;
            let bytes: String = result.bytes.iter().map(|b| format!("{b:02x}")).collect();
            json!({"bytes":bytes,"linked":result.linked,"warnings":result.warnings})
        }
        "ascendCounts" => json!(aep::ascend_counts(source, strv(&args[1]), truth(&args[2]))),
        "fontNames" => json!(fonts::font_names(&unhex(&args[0]))),
        method => panic!("Unrecognized reference method: {method}"),
    })
}

fn verify(expected: &Value, actual: &Value, path: &str) -> Option<String> {
    if expected == actual {
        return None;
    }
    match (expected, actual) {
        (Value::Number(a), Value::Number(b)) if a.as_f64() == b.as_f64() => None,
        (Value::Object(a), Value::Object(b)) => {
            if a.len() != b.len() || a.keys().any(|key| !b.contains_key(key)) {
                Some(format!("{path} keys: {:?} vs {:?}", a.keys(), b.keys()))
            } else {
                a.iter()
                    .find_map(|(k, v)| verify(v, &b[k], &format!("{path}.{k}")))
            }
        }
        (Value::Array(a), Value::Array(b)) => a
            .iter()
            .zip(b)
            .enumerate()
            .find_map(|(i, (a, b))| verify(a, b, &format!("{path}[{i}]")))
            .or_else(|| {
                (a.len() != b.len()).then(|| format!("{path} length: {} vs {}", a.len(), b.len()))
            }),
        _ => {
            let short = |value: &Value| value.to_string().chars().take(120).collect::<String>();
            Some(format!("{path}: {} vs {}", short(expected), short(actual)))
        }
    }
}

#[test]
fn reference_unit_cases() {
    let cases: Vec<Value> = serde_json::from_str(include_str!("golden/unit-cases.json")).unwrap();
    let mut mismatches = Vec::new();
    for (i, case) in cases.iter().enumerate() {
        let result = replay(case);
        let difference = match result {
            Ok(value) if case.get("error").is_none() => verify(&case["output"], &value, "$"),
            Ok(_) => Some(format!("expected error {}", case["error"])),
            Err(error) if case["error"] == error => None,
            Err(error) => Some(format!("unexpected error {error}")),
        };
        if let Some(difference) = difference {
            mismatches.push(format!("{i} {} {difference}", case["method"]));
        }
    }
    assert!(mismatches.is_empty(), "{}", mismatches.join("\n"));
}
