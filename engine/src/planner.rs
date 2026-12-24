use crate::{
    inventory::{arr, strv, truth},
    js, paths,
    prproj::extension_in,
};
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use unicode_normalization::UnicodeNormalization;

#[derive(Clone)]
pub struct Options {
    pub structure: String,
    pub dest_dir: String,
    pub reserved_names: Vec<String>,
    pub in_place: bool,
    pub outside_only: bool,
    pub used_only: bool,
    pub clean: bool,
    pub sequences: Vec<String>,
    pub skip_muted: bool,
    pub skip_disabled: bool,
    pub used_angles_only: bool,
    pub fonts: bool,
    pub luts: bool,
    pub mogrt: bool,
    pub sidecars: bool,
    pub previews: bool,
    pub graphics_media: bool,
    pub name_after_panel: bool,
    pub proxy_mode: String,
}

impl Default for Options {
    fn default() -> Self {
        Self {
            structure: "bins".into(),
            dest_dir: String::new(),
            reserved_names: Vec::new(),
            in_place: false,
            outside_only: false,
            used_only: false,
            clean: false,
            sequences: Vec::new(),
            skip_muted: false,
            skip_disabled: false,
            used_angles_only: false,
            fonts: true,
            luts: true,
            mogrt: true,
            sidecars: true,
            previews: false,
            graphics_media: true,
            name_after_panel: false,
            proxy_mode: "both".into(),
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Copy {
    pub src: String,
    pub dest: String,
    pub size: u64,
    pub kind: String,
    pub is_folder: bool,
    pub refs: Vec<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unavailable: Option<&'static str>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pointer {
    pub at: String,
    pub target: String,
    pub bin_path: Vec<String>,
}

#[derive(Default, Serialize)]
pub struct Totals {
    pub copies: usize,
    pub pointers: usize,
    pub folders: usize,
    pub bytes: u64,
}

#[derive(Default, Serialize)]
pub struct RelinkMap {
    pub premiere: Vec<Value>,
    pub ae: Vec<Value>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    pub copies: Vec<Copy>,
    pub pointers: Vec<Pointer>,
    pub warnings: Vec<String>,
    pub totals: Totals,
    pub relink_map: RelinkMap,
    pub rebin_plan: Vec<Value>,
    pub copy_groups: Map<String, Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chosen_sequences: Option<Vec<Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub keep: Option<Vec<Value>>,
}

fn basename(path: &str) -> &str {
    if paths::windows(path) {
        path.rsplit(['/', '\\'])
            .find(|s| !s.is_empty())
            .unwrap_or_default()
    } else {
        path.rsplit('/').find(|s| !s.is_empty()).unwrap_or_default()
    }
}

pub(crate) fn type_bin_path(
    kind: &str,
    main: bool,
    chosen: Option<bool>,
    path: &str,
) -> Vec<String> {
    if kind.starts_with("sequence-") || matches!(kind, "multicam" | "merged") {
        if chosen.unwrap_or(main) {
            return vec!["Main Sequences".into()];
        }
        if main {
            return vec!["Other Sequences".into()];
        }
        if kind != "sequence-main" {
            return vec!["Nested Sequences".into()];
        }
    }
    let bin = match kind {
        "sequence-main" => "Main Sequences",
        "video" | "footage" => "Video",
        "audio" => "Music",
        "still" | "image-sequence" => "Images",
        "adjustment-layer" => "Adjustment Layers",
        "graphics" | "mogrt" => "Graphics",
        "ae-comp" => "After Effects",
        _ => "Others",
    };
    let mut bins = vec![bin.into()];
    if matches!(bin, "Video" | "Images" | "Music") {
        if let Some((_, format)) = basename(path).rsplit_once('.') {
            if (1..=8).contains(&format.len()) && format.bytes().all(|b| b.is_ascii_alphanumeric())
            {
                let format = format.to_ascii_uppercase();
                bins.push(match format.as_str() {
                    "JPEG" => "JPG".into(),
                    "TIFF" => "TIF".into(),
                    "AIFF" => "AIF".into(),
                    _ => format,
                });
            }
        }
    }
    bins
}

fn fold(s: &str) -> String {
    s.nfc().collect::<String>().to_lowercase()
}

pub fn sanitize_name(name: &str) -> String {
    let clean: String = name
        .nfc()
        .map(|c| {
            if c <= '\u{1f}' || "<>:\"/\\|?*".contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    let clean = clean.trim_end_matches(['.', ' ']);
    let device = clean
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end_matches(' ')
        .to_lowercase();
    if ["con", "prn", "aux", "nul"].contains(&device.as_str())
        || device
            .strip_prefix("com")
            .or_else(|| device.strip_prefix("lpt"))
            .is_some_and(|n| {
                ["1", "2", "3", "4", "5", "6", "7", "8", "9", "¹", "²", "³"].contains(&n)
            })
    {
        format!("_{clean}")
    } else if clean.is_empty() {
        "_".into()
    } else {
        clean.into()
    }
}

struct Slot {
    directory: bool,
    name: String,
    path: String,
}

#[derive(Default)]
pub(crate) struct Names {
    slots: HashMap<String, Option<Slot>>,
}

impl Names {
    pub(crate) fn claim(
        &mut self,
        warnings: &mut Warnings,
        folder: &str,
        raw: &str,
        directory: bool,
        file: bool,
    ) -> String {
        let name = sanitize_name(raw);
        let ext_at = if file {
            name.rfind('.').filter(|&i| i > 0).unwrap_or(name.len())
        } else {
            name.len()
        };
        let prefix = if folder.is_empty() {
            String::new()
        } else {
            format!("{folder}/")
        };
        let mut candidate = name.clone();
        for index in 2.. {
            let path = format!("{prefix}{candidate}");
            let key = fold(&path);
            let current = self.slots.get(&key);
            if directory {
                if let Some(Some(slot)) = current {
                    if slot.directory && slot.name == raw {
                        return slot.path.clone();
                    }
                }
            }
            let partial = format!("{key}.partial");
            if current.is_none() && (directory || !self.slots.contains_key(&partial)) {
                self.slots.insert(
                    key,
                    Some(Slot {
                        directory,
                        name: raw.into(),
                        path: path.clone(),
                    }),
                );
                if !directory {
                    self.slots.insert(partial, None);
                }
                if candidate != name {
                    warnings.add(format!("collision renamed: {prefix}{name} → {path}"));
                }
                return path;
            }
            candidate = format!("{} ({index}){}", &name[..ext_at], &name[ext_at..]);
        }
        unreachable!()
    }
}

#[derive(Default)]
pub(crate) struct Warnings {
    pub(crate) entries: Vec<String>,
    seen: HashSet<String>,
}

impl Warnings {
    fn add(&mut self, message: impl Into<String>) {
        let message = message.into();
        if self.seen.insert(message.clone()) {
            self.entries.push(message);
        }
    }
}

fn id(value: &Value) -> String {
    js::stringify(value)
}

fn track_key(sequence: &Value, use_: &Value) -> String {
    id(&json!([sequence, use_["trackType"], use_["trackIndex"]]))
}

#[derive(Default)]
struct Selection {
    used: Option<HashSet<String>>,
    track_items: HashSet<String>,
    tracks: HashSet<String>,
    sequences: HashSet<String>,
    chosen_sequences: Option<Vec<Value>>,
    keep: Option<Vec<Value>>,
    played: Option<HashSet<String>>,
}

#[derive(Clone, Copy, Default)]
struct Rules {
    skip_muted: bool,
    skip_disabled: bool,
    used_angles_only: bool,
}

struct Graph<'a> {
    by_id: HashMap<String, &'a Value>,
    items: HashMap<String, &'a Value>,
    panel_sequence: HashMap<String, &'a Value>,
}

#[derive(Default)]
struct Reached {
    items: HashSet<String>,
    order: Vec<Value>,
    track_items: HashSet<String>,
    tracks: HashSet<String>,
    sequences: HashSet<String>,
}

impl Reached {
    fn item(&mut self, value: &Value) {
        if self.items.insert(id(value)) {
            self.order.push(value.clone());
        }
    }
}

fn reach(graph: &Graph<'_>, roots: &[&Value], rules: Rules, warnings: &mut Warnings) -> Reached {
    let mut visited = HashSet::new();
    let mut found = Reached::default();
    let mut pending: Vec<_> = roots.iter().map(|&v| (v, None)).collect();
    while let Some((sequence, angle)) = pending.pop() {
        let sequence_id = id(&sequence["id"]);
        // JSON.stringify uses null for either an absent angle or the audio-only sentinel.
        let visit_angle = angle.filter(|&index| index != i64::MIN);
        if !visited.insert((sequence_id.clone(), visit_angle)) {
            continue;
        }
        found.sequences.insert(sequence_id.clone());
        if let Some(item) = graph.panel_sequence.get(&sequence_id) {
            found.item(item);
        }
        for usage in arr(&sequence["uses"]) {
            if (rules.skip_muted && truth(&usage["muted"]))
                || (rules.skip_disabled && truth(&usage["disabled"]))
                || (angle.is_some()
                    && usage["trackType"] == "video"
                    && usage.get("trackIndex").is_some()
                    && usage["trackIndex"].as_f64().map(|n| n as i64) != angle)
            {
                continue;
            }
            let item = id(&usage["itemId"]);
            found.item(&usage["itemId"]);
            found.track_items.insert(id(&usage["trackItemId"]));
            found.tracks.insert(track_key(&sequence["id"], usage));
            let nested_id = usage
                .get("sequenceId")
                .filter(|v| !v.is_null())
                .or_else(|| graph.items.get(&item).and_then(|v| v.get("sequenceId")));
            let Some(nested) = nested_id.and_then(|v| graph.by_id.get(&id(v)).copied()) else {
                continue;
            };
            let multicam = rules.used_angles_only && truth(&nested["multicam"]);
            if multicam
                && usage["trackType"] == "audio"
                && arr(&nested["uses"])
                    .iter()
                    .any(|v| v["trackType"] == "audio")
            {
                // The reference uses null to suppress all video tracks in this traversal.
                pending.push((nested, Some(i64::MIN)));
            } else {
                let tracks = nested.get("tracks").unwrap_or(&nested["uses"]);
                let candidate = usage["angle"]
                    .as_f64()
                    .filter(|n| n.fract() == 0.0)
                    .map(|n| n as i64);
                let mapped = candidate.filter(|&angle| {
                    multicam
                        && arr(tracks).iter().any(|v| {
                            v["trackType"] == "video"
                                && v["trackIndex"].as_f64() == Some(angle as f64)
                        })
                });
                if multicam && mapped.is_none() {
                    warnings.add(format!(
                        "Multicam angle unresolved; kept all angles: {}",
                        strv(&nested["name"])
                    ));
                }
                pending.push((nested, mapped));
            }
        }
    }
    found
}

fn selection(premiere: &Value, options: &Options, warnings: &mut Warnings) -> Selection {
    let mut state = Selection::default();
    let sequences = &premiere["sequences"];
    let list = arr(sequences);
    let graph = Graph {
        by_id: list.iter().map(|v| (id(&v["id"]), v)).collect(),
        items: arr(&premiere["items"])
            .iter()
            .chain(arr(&premiere["timelineItems"]))
            .map(|v| (id(&v["id"]), v))
            .collect(),
        panel_sequence: arr(&premiere["items"])
            .iter()
            .filter(|v| v.get("sequenceId").is_some())
            .map(|v| (id(&v["sequenceId"]), &v["id"]))
            .collect(),
    };
    let mut roots: Vec<_> = list.iter().filter(|v| truth(&v["main"])).collect();
    if roots.is_empty() {
        roots = list.iter().collect();
    }
    let cleaning = options.clean && !roots.is_empty();
    if options.clean && !cleaning {
        warnings.add("Nothing was cleaned up because this project has no sequences.");
    }
    if !(options.used_only
        || cleaning
        || !options.sequences.is_empty()
        || options.skip_muted
        || options.skip_disabled
        || options.used_angles_only)
    {
        play(&mut state, &graph, &roots, warnings);
        return state;
    }
    if !sequences.is_array() {
        if let Some(usage) = premiere["sequenceUsage"]
            .as_object()
            .filter(|_| !options.skip_muted && !options.skip_disabled && !options.used_angles_only)
        {
            let names = if options.sequences.is_empty() {
                usage.keys().cloned().collect()
            } else {
                options.sequences.clone()
            };
            state.used = Some(
                names
                    .iter()
                    .filter_map(|name| usage.get(name))
                    .flat_map(arr)
                    .map(id)
                    .collect(),
            );
        } else {
            warnings
                .add("Premiere timeline graph unavailable. Media selection was kept unfiltered.");
        }
        return state;
    }
    if !options.sequences.is_empty() {
        roots.clear();
        let chosen = state.chosen_sequences.insert(Vec::new());
        for selected in &options.sequences {
            let key = id(&json!(selected));
            let exact = graph.by_id.get(&key).copied().or_else(|| {
                let item = graph.items.get(&key)?;
                graph.by_id.get(&id(&item["sequenceId"])).copied()
            });
            let matches: Vec<_> = exact.map_or_else(
                || {
                    list.iter()
                        .filter(|v| v["name"] == selected.as_str())
                        .collect()
                },
                |v| vec![v],
            );
            if matches.is_empty() {
                warnings.add(format!("Unknown sequence: {selected}"));
            }
            if matches.len() > 1 {
                warnings.add(format!("Sequence name matched multiple IDs: {selected}"));
            }
            for sequence in matches {
                roots.push(sequence);
                if !chosen.contains(&sequence["id"]) {
                    chosen.push(sequence["id"].clone());
                }
            }
        }
    }
    let rules = Rules {
        skip_muted: options.skip_muted,
        skip_disabled: options.skip_disabled,
        used_angles_only: options.used_angles_only,
    };
    let found = reach(&graph, &roots, rules, warnings);
    state.used = Some(found.items);
    state.track_items = found.track_items;
    state.tracks = found.tracks;
    state.sequences = found.sequences;
    if cleaning && !roots.is_empty() {
        state.keep = Some(reach(&graph, &roots, Rules::default(), warnings).order);
    }
    play(&mut state, &graph, &roots, warnings);
    state
}

// Only what someone sees or hears has to be there. A missing file on a muted track is no reason to fail.
fn play(state: &mut Selection, graph: &Graph<'_>, roots: &[&Value], warnings: &mut Warnings) {
    if !roots.is_empty() {
        let rules = Rules {
            skip_muted: true,
            skip_disabled: true,
            used_angles_only: false,
        };
        state.played = Some(reach(graph, roots, rules, warnings).items);
    }
}

struct Candidate {
    spare: bool,
    old: String,
    src: String,
    frame: Option<String>,
    unavailable: Option<&'static str>,
    folder: bool,
    size: u64,
    kind: String,
}

impl Candidate {
    fn relink(&self, dest: &str) -> String {
        if let Some(frame) = &self.frame {
            format!("{dest}/{}", sanitize_name(frame))
        } else {
            dest.into()
        }
    }
}

struct Premiere {
    candidate: Option<Candidate>,
    aep: Option<usize>,
    item_id: Option<Value>,
    name: String,
    bins: Vec<String>,
    role: &'static str,
    path: String,
}

struct Placed {
    copy: Copy,
    bins: HashSet<Vec<String>>,
    bin_path: Option<Vec<String>>,
}

struct SequenceRoles<'a> {
    main: HashSet<String>,
    chosen: Option<&'a [Value]>,
}

impl SequenceRoles<'_> {
    fn bin_path(&self, item: &Value, path: &str) -> Vec<String> {
        type_bin_path(
            strv(&item["kind"]),
            self.main.contains(&id(&item["sequenceId"])),
            self.chosen.map(|ids| ids.contains(&item["sequenceId"])),
            path,
        )
    }
}

struct Planner<'a> {
    options: &'a Options,
    project_dir: String,
    project_key: String,
    played: Option<HashSet<String>>,
    dest: &'a str,
    files: HashMap<String, &'a Value>,
    projects: &'a [Value],
    actual: HashMap<String, usize>,
    stored: HashMap<String, usize>,
    warnings: Warnings,
    pointers: Vec<Pointer>,
    relink: RelinkMap,
    copies: Vec<Placed>,
    copied: HashMap<String, usize>,
    names: Names,
    visited: HashSet<usize>,
    groups: Map<String, Value>,
}

fn string_list(value: &Value) -> Vec<String> {
    arr(value)
        .iter()
        .filter_map(Value::as_str)
        .map(str::to_owned)
        .collect()
}

fn as_string(value: &Value) -> String {
    if let Some(s) = value.as_str() {
        return s.into();
    }
    if value.is_null() {
        return "null".into();
    }
    js::stringify(value)
}

impl Planner<'_> {
    fn key(&self, path: &str) -> String {
        paths::path_key(path, &self.project_dir)
    }

    fn project(&self, entry: &Value, path: &str) -> Option<usize> {
        if let Some(actual) = entry["aep"]["scannedPath"]
            .as_str()
            .filter(|s| !s.is_empty())
        {
            self.actual.get(&self.key(actual)).copied()
        } else {
            self.stored.get(&self.key(path)).copied()
        }
    }

    fn folder_at(&mut self, bins: &[String], base: &str) -> String {
        let mut path = base.to_owned();
        for bin in bins {
            path = self
                .names
                .claim(&mut self.warnings, &path, bin, true, false);
        }
        path
    }

    fn check_length(&mut self, path: &str) {
        let extra = if self.dest.is_empty() {
            0
        } else {
            self.dest.encode_utf16().count() + 1
        };
        if path.encode_utf16().count() + extra > 240 {
            self.warnings.add(format!("dest path > 240 chars: {path}"));
        }
    }

    fn candidate(
        &mut self,
        entry: &Value,
        name: &str,
        kind: &str,
        offline: bool,
        owner: Option<usize>,
        aep: Option<usize>,
        spareable: bool,
    ) -> Option<Candidate> {
        let old = entry["fullpath"]
            .as_str()
            .or_else(|| entry["mediaPath"].as_str());
        let old = old.filter(|s| !s.is_empty());
        if offline && old.is_none() {
            self.warnings.add(format!("offline: {name}"));
        }
        let old = old?;
        let owner_dir = owner.map(|i| paths::parent_path(strv(&self.projects[i]["path"])));
        let base = owner_dir.as_deref().unwrap_or(&self.project_dir);
        let raw = aep
            .map(|i| strv(&self.projects[i]["path"]))
            .or_else(|| entry["file"]["path"].as_str())
            .unwrap_or(old);
        let source = if paths::windows(raw) || raw.starts_with('/') {
            raw.into()
        } else {
            paths::absolute(raw, base).path()
        };
        if self.options.outside_only && paths::inside(&self.key(&source), &self.project_key) {
            return None;
        }
        let info = self
            .files
            .get(&self.key(&source))
            .copied()
            .unwrap_or(&Value::Null);
        let field = |k: &str| entry["file"].get(k).or_else(|| info.get(k));
        let exists = if aep.is_some() {
            Some(&Value::Bool(true))
        } else {
            field("exists")
        };
        let folder = truth(&entry["isFolder"])
            || truth(&entry["isFolderTarget"])
            || field("isFolder").is_some_and(truth)
            || field("type").is_some_and(|v| v == "directory");
        let frame = !folder
            && (truth(&entry["isImageSequence"])
                || kind == "image-sequence"
                || (owner.is_some() && truth(&entry["isSequence"])));
        let wrong = field("typeMismatch").is_some_and(truth);
        let mut unavailable = None;
        if exists == Some(&Value::Bool(false))
            || exists == Some(&Value::Null)
            || (wrong && !folder && !frame)
        {
            unavailable = Some(if exists == Some(&Value::Bool(false)) {
                "missing"
            } else if wrong {
                "wrong target type"
            } else {
                "unavailable"
            });
        }
        if offline && exists != Some(&Value::Bool(true)) {
            unavailable.get_or_insert("offline");
        }
        let spare = spareable
            && unavailable.is_some()
            && self
                .played
                .as_ref()
                .is_some_and(|played| !played.contains(&self.key(&source)));
        if let Some(reason) = unavailable {
            let reason = if spare { "not needed" } else { reason };
            self.warnings.add(format!("{reason}: {source}"));
        }
        Some(Candidate {
            spare,
            old: old.into(),
            src: if frame {
                paths::parent_path(&source)
            } else {
                source.clone()
            },
            frame: frame.then(|| basename(&source).into()),
            unavailable,
            folder: folder || frame,
            size: if frame {
                0
            } else {
                field("size").and_then(Value::as_u64).unwrap_or(0)
            },
            kind: kind.into(),
        })
    }

    fn add_premiere(
        &mut self,
        entry: &Value,
        item: &Value,
        role: &'static str,
        roles: &SequenceRoles<'_>,
        result: &mut Vec<Premiere>,
    ) {
        let old = strv(&entry["mediaPath"]);
        if extension_in(old, "mogrt cube look") {
            return;
        }
        let kind = if role == "media" {
            strv(&item["kind"])
        } else {
            role
        };
        let bins = if self.options.structure == "type" {
            roles.bin_path(item, old)
        } else {
            string_list(&item["binPath"])
        };
        let offline = role != "proxy" && (truth(&item["isOffline"]) || item["kind"] == "offline");
        let aep = self.project(entry, old);
        let spareable = item.get("id").is_some() && role != "unassigned";
        let name = strv(&item["name"]);
        let candidate = self.candidate(entry, name, kind, offline, None, aep, spareable);
        if candidate.is_some() || aep.is_some() {
            result.push(Premiere {
                candidate,
                aep,
                item_id: item.get("id").cloned(),
                name: strv(&item["name"]).into(),
                bins,
                role,
                path: entry["file"]["path"].as_str().unwrap_or(old).into(),
            });
        }
        if truth(&entry["aep"]["error"]) {
            self.warnings.add(format!(
                "unscanned After Effects project: {}",
                strv(&entry["aep"]["storedPath"])
            ));
        }
    }

    fn premiere_folder(
        &mut self,
        path: &str,
        bins: &[String],
        disks: &HashMap<String, Vec<String>>,
    ) -> String {
        match self.options.structure.as_str() {
            "bins" | "type" => self.folder_at(bins, ""),
            "flat" => String::new(),
            _ => {
                let abs = paths::absolute(path, &self.project_dir);
                let mut parts = abs.parts;
                parts.pop();
                if disks.len() > 1 {
                    let volume = if abs.root == "/" {
                        "root".into()
                    } else {
                        abs.root
                            .split(['/', '\\'])
                            .filter(|s| !s.is_empty())
                            .collect::<Vec<_>>()
                            .join(" - ")
                            .trim_end_matches(':')
                            .into()
                    };
                    parts.insert(0, volume);
                    self.folder_at(&parts, "")
                } else {
                    let start = disks
                        .get(&fold(&abs.root))
                        .map_or(0, Vec::len)
                        .min(parts.len());
                    self.folder_at(&parts[start..], "")
                }
            }
        }
    }

    fn place(
        &mut self,
        record: &Candidate,
        folder: &str,
        reference: Value,
        bin: Option<&[String]>,
        name: Option<&str>,
    ) -> String {
        if extension_in(&record.src, "aepx") {
            self.warnings.add(format!(
                "After Effects XML project will be copied but not relinked: {}",
                record.src
            ));
        }
        let key = self.key(&record.src);
        let index = if let Some(&existing) = self.copied.get(&key) {
            if let Some(bin) = bin {
                let placed = &self.copies[existing];
                if let Some(first) = placed
                    .bin_path
                    .as_ref()
                    .filter(|_| placed.copy.unavailable.is_none() && !placed.bins.contains(bin))
                {
                    let first = first.clone();
                    let label = if first.is_empty() {
                        "Root".into()
                    } else {
                        first.join(" - ")
                    };
                    let label = format!("{} (in {label}).html", basename(&placed.copy.src));
                    let dest = placed.copy.dest.clone();
                    let folder = self.folder_at(bin, "");
                    let at = self
                        .names
                        .claim(&mut self.warnings, &folder, &label, false, true);
                    let from: Vec<_> = at.split('/').collect();
                    let to: Vec<_> = dest.split('/').collect();
                    let dirs = &from[..from.len() - 1];
                    let common = dirs.iter().zip(&to).take_while(|(a, b)| a == b).count();
                    let target = dirs[common..]
                        .iter()
                        .map(|_| "..")
                        .chain(to[common..].iter().copied())
                        .collect::<Vec<_>>()
                        .join("/");
                    self.check_length(&at);
                    self.pointers.push(Pointer {
                        at,
                        target,
                        bin_path: first,
                    });
                }
            }
            existing
        } else {
            let original = basename(&record.src);
            let mut label = original.to_owned();
            if let Some(name) =
                name.filter(|s| self.options.name_after_panel && !record.folder && !s.is_empty())
            {
                let ext = original
                    .rfind('.')
                    .filter(|&at| at + 1 < original.len())
                    .map_or("", |at| &original[at..]);
                let name = name
                    .rfind('.')
                    .filter(|&at| at + 1 < name.len() && fold(&name[at..]) == fold(ext))
                    .map_or(name, |at| &name[..at]);
                label = format!("{name}{ext}");
            }
            let mut dest =
                self.names
                    .claim(&mut self.warnings, folder, &label, false, !record.folder);
            if !self.dest.is_empty()
                && extension_in(&record.src, "aep")
                && self.key(&format!("{}/{}", self.dest.trim_end_matches('/'), dest)) == key
            {
                let label = label.rsplit_once('.').map_or(label.clone(), |(stem, ext)| {
                    format!("{stem} (TotalCollect).{ext}")
                });
                dest = self
                    .names
                    .claim(&mut self.warnings, folder, &label, false, true);
            }
            self.check_length(&dest);
            let copy = Copy {
                src: record.src.clone(),
                dest,
                size: record.size,
                kind: record.kind.clone(),
                is_folder: record.folder,
                refs: Vec::new(),
                unavailable: record.unavailable,
            };
            let index = self.copies.len();
            self.copied.insert(key, index);
            self.copies.push(Placed {
                copy,
                bins: HashSet::new(),
                bin_path: None,
            });
            index
        };
        let placed = &mut self.copies[index];
        if let Some(bin) = bin {
            placed.bin_path.get_or_insert_with(|| bin.to_vec());
            placed.bins.insert(bin.to_vec());
        }
        placed.copy.refs.push(reference);
        placed.copy.dest.clone()
    }

    fn ae(&mut self, aep: usize, folder: &str, dest: Option<&str>) {
        if !self.visited.insert(aep) {
            return;
        }
        let project = &self.projects[aep];
        if let Some(error) = project["error"].as_str().filter(|s| !s.is_empty()) {
            self.warnings.add(format!(
                "unscanned After Effects project: {} ({error})",
                strv(&project["path"])
            ));
        }
        for warning in arr(&project["warnings"]).iter().filter_map(Value::as_str) {
            self.warnings.add(warning);
        }
        let name = basename(
            dest.or_else(|| project["storedPath"].as_str())
                .unwrap_or(strv(&project["path"])),
        );
        let label = if extension_in(name, "aep aepx") {
            name.rsplit_once('.').unwrap().0
        } else {
            name
        };
        let label = format!("{label} (Footage)");
        let parent = dest.map_or(folder, |d| d.rsplit_once('/').map_or("", |(dir, _)| dir));
        for entry in arr(&project["footage"]) {
            let mut bins = string_list(&entry["aeFolderPath"]);
            let old = strv(&entry["fullpath"]);
            if bins.last().is_some_and(|b| b == basename(old)) {
                bins.pop();
            }
            let nested = self.project(entry, old);
            let kind = if nested.is_some() {
                "aep"
            } else {
                "ae-footage"
            };
            let candidate = self.candidate(
                entry,
                strv(&entry["name"]),
                kind,
                truth(&entry["isOffline"]),
                Some(aep),
                nested,
                false,
            );
            if truth(&entry["aep"]["error"]) {
                self.warnings.add(format!(
                    "unscanned After Effects project: {}",
                    strv(&entry["aep"]["storedPath"])
                ));
            }
            if candidate.is_none() && nested.is_none() {
                continue;
            }
            let mut subfolders = vec![label.clone()];
            subfolders.extend(bins.clone());
            let sub = self.folder_at(&subfolders, parent);
            let new = candidate.as_ref().map(|record| {
                let mut reference = json!({});
                if let Some(dest) = dest {
                    reference["aepDest"] = json!(dest);
                }
                reference["binPath"] = json!(bins);
                reference["oldPath"] = json!(record.old);
                let new = self.place(record, &sub, reference, None, None);
                if let Some(dest) = dest {
                    let mut relink =
                        json!({"aepDest":dest,"oldPath":record.old,"newPath":record.relink(&new)});
                    if let Some(reason) = record.unavailable {
                        relink["unavailable"] = json!(reason);
                    }
                    if record.folder {
                        relink["sequence"] = json!(true);
                        if let Some(name) = entry.get("name") {
                            relink["sequenceName"] = name.clone();
                        }
                    }
                    self.relink.ae.push(relink);
                }
                new
            });
            if let Some(nested) = nested {
                self.ae(nested, &sub, new.as_deref());
            }
        }
    }

    fn extra(&mut self, entry: &Value, kind: &str, folder: &str) {
        let path = strv(&entry["path"]);
        if truth(&entry["file"]["typeMismatch"]) {
            self.warnings.add(format!("wrong target type: {path}"));
            return;
        }
        let payload = json!({"mediaPath":path,"file":entry["file"],"isFolder":entry["isFolder"]});
        let Some(record) = self
            .candidate(&payload, "", kind, false, None, None, false)
            .filter(|c| c.unavailable.is_none())
        else {
            return;
        };
        let mut reference = json!({"role":kind,"oldPath":path});
        if let Some(evidence) = entry.get("evidence") {
            reference["evidence"] = evidence.clone();
        }
        let dest = self.place(&record, folder, reference, None, None);
        if !matches!(kind, "sidecars" | "fonts") {
            self.relink.premiere.push(
                json!({"oldPath":entry["storedPath"].as_str().unwrap_or(path),"newPath":dest}),
            );
        }
        if let Some(group) = self.groups.get_mut(kind).and_then(Value::as_array_mut) {
            let path = json!(dest);
            if !group.contains(&path) {
                group.push(path);
            }
        }
    }

    fn included(&self, state: &Selection, entry: &Value) -> bool {
        let Some(used) = &state.used else { return true };
        if truth(&entry["trackItemId"]) {
            state.track_items.contains(&id(&entry["trackItemId"]))
        } else if truth(&entry["trackType"]) {
            state
                .tracks
                .contains(&track_key(&entry["sequenceId"], entry))
        } else if !entry["itemId"].is_null() {
            used.contains(&id(&entry["itemId"]))
        } else if truth(&entry["sequenceId"]) {
            state.sequences.contains(&id(&entry["sequenceId"]))
        } else {
            !truth(&entry["aepPath"])
                || self
                    .visited
                    .iter()
                    .any(|&i| self.projects[i]["path"] == entry["aepPath"])
        }
    }
}

pub fn plan_collect(inventory: &Value, options: &Options) -> Result<Plan, String> {
    if !["bins", "type", "flat", "disk"].contains(&options.structure.as_str()) {
        return Err(format!(
            "Invalid collection structure: {}",
            options.structure
        ));
    }
    let premiere = &inventory["premiere"];
    let project_dir = paths::parent_path(strv(&inventory["input"]));
    let key = |path| paths::path_key(path, &project_dir);
    let projects = arr(&inventory["afterEffects"]);
    let mut plan = Planner {
        options,
        project_dir: project_dir.clone(),
        played: None,
        project_key: key(&project_dir),
        dest: if options.in_place {
            &project_dir
        } else {
            &options.dest_dir
        },
        files: arr(&inventory["files"])
            .iter()
            .map(|f| (key(strv(&f["path"])), f))
            .collect(),
        projects,
        actual: projects
            .iter()
            .enumerate()
            .map(|(i, v)| (key(strv(&v["path"])), i))
            .collect(),
        stored: projects
            .iter()
            .enumerate()
            .map(|(i, v)| (key(v["storedPath"].as_str().unwrap_or(strv(&v["path"]))), i))
            .collect(),
        warnings: Warnings::default(),
        pointers: Vec::new(),
        relink: RelinkMap::default(),
        copies: Vec::new(),
        copied: HashMap::new(),
        names: Names::default(),
        visited: HashSet::new(),
        groups: ["fonts", "luts", "mogrt", "sidecars", "previews"]
            .into_iter()
            .map(|key| (key.into(), json!([])))
            .collect(),
    };
    for warning in arr(&inventory["warnings"])
        .iter()
        .chain(arr(&premiere["warnings"]))
        .filter_map(Value::as_str)
    {
        plan.warnings.add(warning);
    }
    for reserved in [
        ".totalcollect",
        "TotalCollect-plan.md",
        "TotalCollect-plan.json",
        "TotalCollect-report.md",
        "TotalCollect-manifest.sha256",
        "READ ME - TotalCollect.txt",
    ]
    .into_iter()
    .chain(options.reserved_names.iter().map(String::as_str))
    {
        plan.names
            .claim(&mut plan.warnings, "", reserved, false, true);
    }
    if [inventory, premiere]
        .into_iter()
        .any(|v| truth(&v["production"]) || truth(&v["isProduction"]))
    {
        plan.warnings.add("Productions project hint");
    }
    if [inventory, premiere]
        .into_iter()
        .any(|v| truth(&v["teamProject"]) || truth(&v["isTeamProject"]))
    {
        plan.warnings.add("Team Project hint");
    }
    let used = selection(premiere, options, &mut plan.warnings);
    if let Some(ids) = &used.played {
        let mut played = HashSet::new();
        for item in arr(&premiere["items"])
            .iter()
            .chain(arr(&premiere["timelineItems"]))
            .filter(|v| ids.contains(&id(&v["id"])))
        {
            let proxy = json!({"mediaPath":item["proxyPath"],"file":item["proxyFile"]});
            for entry in [item, &proxy]
                .into_iter()
                .chain(arr(&item["additionalMedia"]))
            {
                let path = entry["file"]["path"]
                    .as_str()
                    .or_else(|| entry["mediaPath"].as_str());
                if let Some(path) = path.filter(|path| !path.is_empty()) {
                    played.insert(plan.key(path));
                }
            }
        }
        plan.played = Some(played);
    }
    let roles = SequenceRoles {
        main: arr(&premiere["sequences"])
            .iter()
            .filter(|v| truth(&v["main"]))
            .map(|v| id(&v["id"]))
            .collect(),
        chosen: used.chosen_sequences.as_deref(),
    };
    let rebin_plan = if options.structure == "type" {
        arr(&premiere["items"])
            .iter()
            .map(|v| {
                let mut row = json!({});
                if let Some(item_id) = v.get("id") {
                    row["itemId"] = item_id.clone();
                }
                row["targetBinPath"] = json!(roles.bin_path(v, strv(&v["mediaPath"])));
                row
            })
            .collect()
    } else {
        Vec::new()
    };
    let mut candidates = Vec::new();
    for item in arr(&premiere["items"])
        .iter()
        .chain(arr(&premiere["timelineItems"]))
    {
        if used
            .used
            .as_ref()
            .is_some_and(|used| !used.contains(&id(&item["id"])))
        {
            continue;
        }
        if options.proxy_mode != "only" || item["kind"] == "ae-comp" {
            plan.add_premiere(item, item, "media", &roles, &mut candidates);
            for entry in arr(&item["additionalMedia"]) {
                plan.add_premiere(entry, item, "additional-media", &roles, &mut candidates);
            }
        } else if truth(&item["mediaPath"]) && !truth(&item["proxyPath"]) {
            plan.warnings
                .add(format!("Proxy only: no proxy for {}", strv(&item["name"])));
        }
        if options.proxy_mode != "originals" && truth(&item["proxyPath"]) {
            plan.add_premiere(
                &json!({"mediaPath":item["proxyPath"],"file":item["proxyFile"]}),
                item,
                "proxy",
                &roles,
                &mut candidates,
            );
        }
    }
    if used.used.is_none() {
        for item in arr(&premiere["unassignedMedia"]) {
            plan.add_premiere(item, item, "unassigned", &roles, &mut candidates);
        }
    }
    let mut disks = HashMap::<String, Vec<String>>::new();
    if options.structure == "disk" {
        for entry in &candidates {
            if let Some(record) = &entry.candidate {
                let path = paths::absolute(&record.src, "/");
                let mut dirs = path.parts;
                dirs.pop();
                let common = disks
                    .entry(fold(&path.root))
                    .or_insert_with(|| dirs.clone());
                let count = common
                    .iter()
                    .zip(&dirs)
                    .take_while(|(a, b)| {
                        if paths::windows(&path.root) {
                            fold(a) == fold(b)
                        } else {
                            a == b
                        }
                    })
                    .count();
                common.truncate(count);
            }
        }
    }
    let mut pending = Vec::new();
    for entry in candidates {
        let path = entry
            .candidate
            .as_ref()
            .map_or(entry.path.as_str(), |record| &record.src);
        let folder = plan.premiere_folder(path, &entry.bins, &disks);
        let mut dest = None;
        if let Some(record) = entry.candidate {
            let mut reference = json!({});
            if let Some(id) = &entry.item_id {
                reference["itemId"] = id.clone();
            }
            reference["binPath"] = json!(entry.bins);
            reference["role"] = json!(entry.role);
            reference["oldPath"] = json!(record.old);
            let placed = plan.place(
                &record,
                &folder,
                reference,
                Some(&entry.bins),
                (entry.role == "media").then_some(entry.name.as_str()),
            );
            let mut row = json!({});
            if let Some(id) = entry.item_id {
                row["itemId"] = id;
            }
            row["oldPath"] = json!(record.old);
            row["newPath"] = json!(record.relink(&placed));
            if entry.role != "media" {
                row["role"] = json!(entry.role);
            }
            if let Some(reason) = record.unavailable {
                row["unavailable"] = json!(reason);
            }
            if record.spare {
                row["spare"] = json!(true);
            }
            plan.relink.premiere.push(row);
            dest = Some(placed);
        }
        if let Some(aep) = entry.aep {
            pending.push((aep, folder, dest));
        }
    }
    for (aep, folder, dest) in pending {
        plan.ae(aep, &folder, dest.as_deref());
    }
    let extras = inventory.get("extras").unwrap_or(&premiere["extras"]);
    for (kind, bin, enabled) in [
        ("fonts", "Fonts", options.fonts),
        ("luts", "LUTs", options.luts),
        ("mogrt", "Graphics", options.mogrt),
        ("graphicsMedia", "Graphics", options.graphics_media),
        ("previews", "Previews", options.previews),
    ] {
        if !enabled {
            continue;
        }
        for entry in arr(&extras[kind]) {
            if !plan.included(&used, entry) {
                continue;
            }
            if kind == "fonts" && entry["status"] != "local" {
                let name = ["postScriptName", "name", "family"]
                    .iter()
                    .find_map(|&key| entry[key].as_str())
                    .unwrap_or("undefined");
                let status = entry
                    .get("status")
                    .map(as_string)
                    .unwrap_or_else(|| "undefined".into());
                plan.warnings.add(format!("{name}: {status}"));
            }
            if truth(&entry["path"]) {
                let mut folder = entry
                    .get("binPath")
                    .map(string_list)
                    .unwrap_or_else(|| vec![bin.into()]);
                folder.extend(string_list(&entry["subfolder"]));
                let folder = plan.folder_at(&folder, "");
                plan.extra(entry, kind, &folder);
            }
        }
    }
    if options.sidecars {
        for entry in arr(&extras["sidecars"]) {
            let Some(&index) = plan.copied.get(&plan.key(strv(&entry["mediaPath"]))) else {
                continue;
            };
            let media = &plan.copies[index].copy;
            if media.unavailable.is_some() {
                continue;
            }
            if basename(&media.src) != basename(&media.dest) {
                plan.warnings.add(format!(
                    "Sidecar association may need repair after a filename collision: {}",
                    media.dest
                ));
            }
            let parent = media
                .dest
                .rsplit_once('/')
                .map_or("", |(p, _)| p)
                .to_owned();
            let folder = plan.folder_at(&string_list(&entry["subfolder"]), &parent);
            plan.extra(entry, "sidecars", &folder);
        }
    }
    for entry in arr(&extras["unresolved"]) {
        if plan.included(&used, entry) {
            plan.warnings.add(format!(
                "{}: {}",
                strv(&entry["kind"]),
                strv(&entry["reason"])
            ));
        }
    }
    let copies: Vec<_> = plan
        .copies
        .into_iter()
        .map(|p| p.copy)
        .filter(|c| c.unavailable.is_none())
        .collect();
    let totals = Totals {
        copies: copies.len(),
        pointers: plan.pointers.len(),
        folders: copies.iter().filter(|c| c.is_folder).count(),
        bytes: copies.iter().map(|c| c.size).sum(),
    };
    Ok(Plan {
        copies,
        pointers: plan.pointers,
        warnings: plan.warnings.entries,
        totals,
        relink_map: plan.relink,
        rebin_plan,
        copy_groups: plan.groups,
        chosen_sequences: used.chosen_sequences,
        keep: used.keep,
    })
}
