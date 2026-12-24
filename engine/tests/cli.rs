use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    process::{Command, Output},
    time::{SystemTime, UNIX_EPOCH},
};
use totalcollect::{fonts, gzip, inventory, paths};

struct Scratch(PathBuf);

impl Scratch {
    fn new() -> Self {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("cli-{}-{nonce}", std::process::id()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }

    fn file(&self, name: &str, content: &[u8]) -> PathBuf {
        let path = self.0.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, content).unwrap();
        path
    }

    fn project(&self, name: &str, media: &[&str], bins: &[&str]) -> PathBuf {
        let mut root_refs = String::new();
        let mut objects = String::new();
        for (i, media) in media.iter().enumerate() {
            if let Some(bin) = bins.get(i) {
                root_refs.push_str(&format!("<Item ObjectURef=\"bin{i}\"/>"));
                objects.push_str(&format!("<BinProjectItem ObjectUID=\"bin{i}\"><ProjectItem><Name>{bin}</Name></ProjectItem>\
                    <ProjectItemContainer><Items><Item ObjectURef=\"item{i}\"/></Items></ProjectItemContainer></BinProjectItem>"));
            } else {
                root_refs.push_str(&format!("<Item ObjectURef=\"item{i}\"/>"));
            }
            let label = if media.contains("frames") {
                "Plate [01-02].png"
            } else {
                media
            };
            let source = self.0.join(media).to_string_lossy().replace('&', "&amp;");
            objects.push_str(&format!(
                "<ClipProjectItem ObjectUID=\"item{i}\"><ProjectItem><Name>{label}</Name></ProjectItem><MasterClip ObjectURef=\"master{i}\"/></ClipProjectItem>\
                 <MasterClip ObjectUID=\"master{i}\"><Clips><Clip ObjectURef=\"clip{i}\"/></Clips></MasterClip>\
                 <VideoClip ObjectUID=\"clip{i}\"><Clip><Source ObjectURef=\"source{i}\"/></Clip></VideoClip>\
                 <VideoMediaSource ObjectUID=\"source{i}\"><MediaSource><Media ObjectURef=\"media{i}\"/></MediaSource></VideoMediaSource>\
                 <Media ObjectUID=\"media{i}\"><ActualMediaFilePath>{source}</ActualMediaFilePath></Media>"
            ));
        }
        let xml = format!("<PremiereData><RootProjectItem ObjectUID=\"root\"><ProjectItemContainer><Items>{root_refs}</Items>\
            </ProjectItemContainer></RootProjectItem>{objects}</PremiereData>");
        self.file(name, &gzip::gzip(xml.as_bytes()))
    }

    fn invoke(&self, arguments: &[&str]) -> Output {
        Command::new(env!("CARGO_BIN_EXE_TotalCollect"))
            .args(arguments)
            .current_dir(&self.0)
            .output()
            .unwrap()
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn zip(name: &str, contents: &[u8]) -> Vec<u8> {
    let mut local = [0; 30];
    let mut central = [0; 46];
    let mut end = [0; 22];
    local[..4].copy_from_slice(b"PK\x03\x04");
    central[..4].copy_from_slice(b"PK\x01\x02");
    end[..4].copy_from_slice(b"PK\x05\x06");
    let length = (name.len() as u16).to_le_bytes();
    let size = (contents.len() as u32).to_le_bytes();
    local[26..28].copy_from_slice(&length);
    central[20..24].copy_from_slice(&size);
    central[24..28].copy_from_slice(&size);
    central[28..30].copy_from_slice(&length);
    end[8..12].copy_from_slice(&[1, 0, 1, 0]);
    end[12..16].copy_from_slice(&((46 + name.len()) as u32).to_le_bytes());
    end[16..20].copy_from_slice(&((30 + name.len() + contents.len()) as u32).to_le_bytes());
    [
        local.as_slice(),
        name.as_bytes(),
        contents,
        &central,
        name.as_bytes(),
        &end,
    ]
    .concat()
}

#[test]
fn dry_run_discovers_only_related_sidecars_and_previews_and_reads_graphic_packages() {
    let scratch = Scratch::new();
    let names = [
        "RED/A001_001.R3D",
        "Black/Cam.braw",
        "Sony/Clip/C0001.MXF",
        "ARRI/A001.ari",
        "fx.mogrt",
        "grade.cube",
    ];
    let project = scratch.project("project.prproj", &names, &[]);
    for name in names.into_iter().chain([
        "RED/A001_002.R3D",
        "RED/A001.RMD",
        "RED/OTHER_002.R3D",
        "Black/Cam.braw.sidecar",
        "Sony/Metadata/C0001M01.XML",
        "Sony/Metadata/C0002M01.XML",
        "ARRI/A001.xml",
        "ARRI/A001_metadata/clip.xml",
        "project.prproj.PRV/render.mov",
        "Adobe Premiere Pro Audio Previews/project.prproj.PRV/voice.cfa",
        "Adobe Premiere Pro Audio Previews/another.prproj.PRV/wrong.cfa",
    ]) {
        scratch.file(name, b"fixture");
    }
    scratch.file(
        "fx.mogrt",
        &zip("graphic.aegraphic", &zip("media/logo.png", b"synthetic")),
    );
    let input = inventory::inventory(&project.to_string_lossy(), None).unwrap();
    assert_eq!(
        input["extras"]["graphicsPackages"][0]["members"],
        json!(["graphic.aegraphic", "graphic.aegraphic/media/logo.png"])
    );
    let run = scratch.invoke(&[
        "project.prproj",
        "result",
        "--dry-run",
        "--structure",
        "type",
        "--previews",
    ]);
    assert!(
        run.status.success(),
        "{}",
        String::from_utf8_lossy(&run.stderr)
    );
    let dir = scratch.0.join("result");
    let plan: Value =
        serde_json::from_slice(&fs::read(dir.join("TotalCollect-plan.json")).unwrap()).unwrap();
    let files = |group: &str| {
        let mut list = inventory::arr(&plan["copyGroups"][group])
            .iter()
            .map(inventory::strv)
            .collect::<Vec<_>>();
        list.sort();
        list
    };
    assert_eq!(
        files("sidecars"),
        [
            "Video/ARI/A001.xml",
            "Video/ARI/A001_metadata",
            "Video/BRAW/Cam.braw.sidecar",
            "Video/MXF/Metadata/C0001M01.XML",
            "Video/R3D/A001.RMD",
            "Video/R3D/A001_002.R3D"
        ]
    );
    assert_eq!(
        files("previews"),
        [
            "Previews/Adobe Premiere Pro Audio Previews/project.prproj.PRV",
            "Previews/project.prproj.PRV"
        ]
    );
    assert_eq!(files("mogrt"), ["Graphics/fx.mogrt"]);
    assert_eq!(files("luts"), ["LUTs/grade.cube"]);
    assert_eq!(fs::read_dir(dir).unwrap().count(), 2);
}

#[test]
fn occupied_target_does_not_stop_other_media_and_pointers() {
    let scratch = Scratch::new();
    scratch.project(
        "project.prproj",
        &["one.mov", "two.mov", "two.mov"],
        &["A", "B", "C"],
    );
    scratch.file("one.mov", b"one");
    scratch.file("two.mov", b"two");
    fs::create_dir_all(scratch.0.join("result/A/one.mov")).unwrap();
    let run = scratch.invoke(&["project.prproj", "result"]);
    let root = scratch.0.join("result");
    assert_eq!(run.status.code(), Some(1));
    assert_eq!(fs::read(root.join("B/two.mov")).unwrap(), b"two");
    assert!(fs::read_to_string(root.join("C/two.mov (in B).html"))
        .unwrap()
        .contains("../B/two.mov"));
    assert!(fs::read_to_string(root.join("TotalCollect-report.md"))
        .unwrap()
        .contains("## Failed (1)\n\n- A/one.mov"));
}

#[test]
fn help_and_batch_collection_choose_unique_sibling_packages() {
    let scratch = Scratch::new();
    scratch.project("One.prproj", &["clip.mov"], &[]);
    scratch.project("Two.prproj", &["clip.mov"], &[]);
    scratch.file("clip.mov", b"clip");
    fs::create_dir(scratch.0.join("One (TotalCollect)")).unwrap();
    let help = scratch.invoke(&["--help"]);
    assert!(help.status.success());
    assert!(String::from_utf8_lossy(&help.stdout).contains("--used-angles-only"));
    let run = scratch.invoke(&["One.prproj", "Two.prproj", "--hash"]);
    let stdout = String::from_utf8_lossy(&run.stdout);
    assert!(
        run.status.success(),
        "{}",
        String::from_utf8_lossy(&run.stderr)
    );
    assert_eq!(stdout.matches("Package complete").count(), 2);
    assert!(scratch
        .0
        .join("One (TotalCollect) (2)/One.prproj")
        .is_file());
    assert!(scratch.0.join("Two (TotalCollect)/Two.prproj").is_file());
}

#[test]
fn font_resolution_matches_typographic_and_legacy_names_including_adobe() {
    let scratch = Scratch::new();
    let cases: Vec<Value> = serde_json::from_str(include_str!("golden/unit-cases.json")).unwrap();
    let hex = cases.iter().find(|c| c["method"] == "fontNames").unwrap()["args"][0]
        .as_str()
        .unwrap();
    let bytes = hex
        .as_bytes()
        .chunks_exact(2)
        .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap())
        .collect::<Vec<_>>();
    let local = scratch.file("local/unrelated-filename.otf", &bytes);
    let adobe = scratch.file("adobe/.123", &bytes);
    let locations = fonts::Locations {
        local: vec![paths::native(&paths::portable(local.parent().unwrap()))],
        adobe: Some(paths::native(&paths::portable(adobe.parent().unwrap()))),
    };
    let (fonts, warnings) = fonts::resolve_fonts(
        &[
            json!({"postScriptName":"ＦixtureSans-Bold"}),
            json!({"family":"Fixture Sans", "style":"Bold"}),
            json!({"name":"Absent"}),
        ],
        &locations,
    );
    assert!(warnings.is_empty());
    assert_eq!(
        fonts
            .iter()
            .map(|f| inventory::strv(&f["status"]))
            .collect::<Vec<_>>(),
        [
            "local",
            "Activate via Adobe Fonts if needed; the installed copy of this family is packaged",
            "local",
            "Activate via Adobe Fonts if needed; the installed copy of this family is packaged",
            "unresolved"
        ]
    );
    assert_eq!(fonts[0]["path"], paths::native(&paths::portable(&local)));
    assert!(fonts[1].get("path").is_none());

    // One used style brings the rest of its installed family, and never an unrelated font.
    let swap = |from: &str, to: &str| {
        let wide = |s: &str| {
            s.encode_utf16()
                .flat_map(u16::to_be_bytes)
                .collect::<Vec<_>>()
        };
        let (from, to) = (wide(from), wide(to));
        let mut out = bytes.clone();
        for at in 0..=out.len() - from.len() {
            if out[at..at + from.len()] == from[..] {
                out[at..at + from.len()].copy_from_slice(&to);
            }
        }
        out
    };
    let thin = scratch.file("local/z-thin.otf", &swap("Bold", "Thin"));
    scratch.file("local/z-other.otf", &swap("Fixture", "Another"));
    let (fonts, _) =
        fonts::resolve_fonts(&[json!({"postScriptName":"FixtureSans-Bold"})], &locations);
    assert_eq!(fonts.len(), 3);
    assert_eq!(fonts[2]["path"], paths::native(&paths::portable(&thin)));
    assert_eq!(fonts[2]["postScriptName"], "FixtureSans-Thin");
}

#[test]
fn in_place_keeps_originals_and_verifies_packaged_project() {
    let scratch = Scratch::new();
    let project = scratch.project("project.prproj", &["clip.mov"], &[]);
    let media = scratch.file("clip.mov", b"source clip");
    let before = fs::read(&project).unwrap();
    let run = scratch.invoke(&[
        "project.prproj",
        "--in-place",
        "--structure",
        "flat",
        "--hash",
    ]);
    assert!(
        run.status.success(),
        "{}",
        String::from_utf8_lossy(&run.stderr)
    );
    assert!(scratch.0.join("project (TotalCollect).prproj").is_file());
    assert_eq!(fs::read(project).unwrap(), before);
    assert_eq!(fs::read(media).unwrap(), b"source clip");
    assert!(String::from_utf8_lossy(&run.stdout).contains("Verification passed"));
    assert!(fs::read_to_string(scratch.0.join("TotalCollect-report.md"))
        .unwrap()
        .contains("## In-place (1)\n\n- clip.mov"));
}
