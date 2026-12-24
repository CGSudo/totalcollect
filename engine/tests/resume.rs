use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs,
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};
use totalcollect::{copy, gzip, hash, inventory, paths, planner, relink, verify};

#[test]
fn interrupted_copy_resumes_and_verifies() {
    let unique = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let scratch = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("target")
        .join(format!("resume-{}-{unique}", std::process::id()));
    let input = scratch.join("source");
    let output = scratch.join("output");
    fs::create_dir_all(&input).unwrap();
    fs::create_dir_all(output.join(".totalcollect")).unwrap();
    let source = input.join("Demo.prproj");
    let footage = input.join("clip.mov");
    fs::write(&footage, b"source clip").unwrap();
    let xml = format!("<PremiereData><RootProjectItem><ProjectItemContainer><Items/></ProjectItemContainer></RootProjectItem>\
        <Media ObjectID=\"1\"><FilePath>{}</FilePath></Media></PremiereData>", footage.display());
    let bytes = gzip::gzip(xml.as_bytes());
    fs::write(&source, &bytes).unwrap();
    let input = inventory::inventory(&source.to_string_lossy(), Some(&xml)).unwrap();
    let root = output.to_string_lossy().into_owned();
    let plan = planner::plan_collect(
        &input,
        &planner::Options {
            dest_dir: root.clone(),
            ..Default::default()
        },
    )
    .unwrap();
    let io = copy::Output::new(root, &source.to_string_lossy(), &input, &plan);
    let lock = copy::lock_package(&io).unwrap();
    assert!(copy::lock_package(&io).is_err());
    let journal = output.join(copy::JOURNAL);
    let pending = json!({"src":footage,"dest":"clip.mov","size":11,"mtimeMs":0,"status":"pending"});
    fs::write(&journal, format!("{pending}\n{{\"dest\":")).unwrap();
    fs::write(output.join("clip.mov.totalcollect-partial"), b"incomplete").unwrap();
    fs::write(output.join("clip.mov.partial"), b"another program").unwrap();
    let mut copies = copy::copy_files(&plan, &HashMap::new(), &io, true, 2).unwrap();
    assert_eq!(copies.results[0].status, "copied");
    assert_eq!(fs::read(output.join("clip.mov")).unwrap(), b"source clip");
    assert!(!output.join("clip.mov.totalcollect-partial").exists());
    assert_eq!(
        fs::read(output.join("clip.mov.partial")).unwrap(),
        b"another program"
    );
    let rewrite = relink::rewrite_collection(
        relink::Request {
            source: &source.to_string_lossy(),
            source_bytes: &bytes,
            xml: &xml,
            project_file: "Demo.prproj",
            plan: &plan,
            prepared: &HashMap::new(),
            io: &io,
            rebin_by_type: false,
        },
        &mut copies,
    )
    .unwrap();
    assert!(rewrite.failures.is_empty());
    let request = verify::verify_package(&io.root, vec![rewrite.output_project]).unwrap();
    assert!(request.ok);
    assert_eq!(request.checked.premiere, 1);

    let next = copy::copy_files(&plan, &HashMap::new(), &io, true, 2).unwrap();
    assert_eq!(next.results[0].status, "skipped");
    assert_eq!(next.manifest["clip.mov"], hash::hex(b"source clip"));
    let statuses: Vec<_> = fs::read_to_string(journal)
        .unwrap()
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .map(|line| line["status"].clone())
        .collect();
    assert_eq!(statuses, ["pending", "pending", "done"]);
    assert_eq!(
        fs::read(paths::io_path(&source.to_string_lossy())).unwrap(),
        bytes
    );
    drop(lock);
    fs::remove_dir_all(&scratch).unwrap();
}
