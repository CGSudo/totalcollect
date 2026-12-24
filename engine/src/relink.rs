use crate::{
    aep,
    copy::{self, Output, Results, Sequence},
    gzip, hash,
    inventory::{self, strv, truth},
    paths,
    planner::{self, Options, Plan},
    prproj::{self, extension_in, media_path_key},
};
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    fs,
};

pub fn collected_base(base: &str, in_place: bool) -> String {
    if in_place {
        format!("{base} (TotalCollect)")
    } else {
        base.into()
    }
}

/// A link left at its original: comparison key, original path, and whether it is spare (missing, and never seen or heard).
pub type LeftOut = (String, String, bool);

pub fn left_out_links(
    inventory: &Value,
    options: &Options,
    plan: &Plan,
) -> Result<Vec<LeftOut>, String> {
    let spares = plan
        .relink_map
        .premiere
        .iter()
        .filter(|entry| entry["spare"] == true)
        .map(|entry| {
            let old = strv(&entry["oldPath"]);
            (
                media_path_key(old, strv(&inventory["input"])),
                old.to_owned(),
                true,
            )
        });
    if !options.used_only
        && !options.clean
        && options.sequences.is_empty()
        && !options.skip_muted
        && !options.skip_disabled
        && !options.used_angles_only
        && !options.outside_only
        && options.proxy_mode == "both"
    {
        return Ok(spares.collect());
    }
    let links = |plan: &Plan| {
        let sources: HashMap<_, _> = plan
            .copies
            .iter()
            .map(|copy| (copy.dest.as_str(), copy.src.as_str()))
            .collect();
        let input = strv(&inventory["input"]);
        let mut ordered = Vec::new();
        let mut indices = HashMap::new();
        let mut insert = |key: String, path: &str| {
            if let Some(&index) = indices.get(&key) {
                ordered[index] = (key, path.to_owned());
            } else {
                indices.insert(key.clone(), ordered.len());
                ordered.push((key, path.to_owned()));
            }
        };
        for copy in &plan.copies {
            insert(paths::path_key(&copy.src, "/"), &copy.src);
        }
        for entry in plan.relink_map.premiere.iter().chain(&plan.relink_map.ae) {
            let old = strv(&entry["oldPath"]);
            let owner = entry["aepDest"]
                .as_str()
                .and_then(|dest| sources.get(dest).copied())
                .unwrap_or(input);
            let original = sources.get(strv(&entry["newPath"])).copied().unwrap_or(old);
            insert(media_path_key(old, owner), original);
        }
        ordered
    };
    let full = planner::plan_collect(
        inventory,
        &Options {
            used_only: false,
            clean: false,
            sequences: Vec::new(),
            skip_muted: false,
            skip_disabled: false,
            used_angles_only: false,
            outside_only: false,
            proxy_mode: "both".into(),
            ..options.clone()
        },
    )?;
    let kept: HashSet<_> = links(plan).into_iter().map(|(key, _)| key).collect();
    Ok(links(&full)
        .into_iter()
        .filter(|(key, _)| !kept.contains(key))
        .map(|(key, path)| (key, path, false))
        .chain(spares)
        .collect())
}

fn missing_frames(name: &str, members: &Sequence) -> Option<(u64, String)> {
    if name.contains(['\n', '\r', '\u{2028}', '\u{2029}']) {
        return None;
    }
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let (head, first, last, tail) = name.rmatch_indices('[').find_map(|(index, _)| {
        let (range, tail) = name[index + 1..].split_once(']')?;
        let (first, last) = range.split_once('-')?;
        (digits(first) && digits(last)).then_some((&name[..index], first, last, tail))
    })?;
    let width = first.len();
    let first = first.parse::<u64>().ok()?;
    let last = last.parse::<u64>().ok()?;
    let lower_head = head.to_lowercase();
    let lower_tail = tail.to_lowercase();
    let present: HashSet<_> = members
        .files
        .iter()
        .filter_map(|member| {
            let file = inventory::base_name(&member.src).to_lowercase();
            let number = file.strip_prefix(&lower_head)?.strip_suffix(&lower_tail)?;
            if !digits(number) {
                return None;
            }
            let frame = number.parse::<u64>().ok()?;
            (frame >= first && frame <= last && format!("{frame:0width$}") == number)
                .then_some(frame)
        })
        .collect();
    if present.is_empty() {
        return None;
    }
    let count = last - first - (present.len() as u64 - 1);
    let first_missing = (first..=last).find(|frame| !present.contains(frame))?;
    Some((count, format!("{head}{first_missing:0width$}{tail}")))
}

pub struct Failure {
    pub path: String,
    pub error: String,
}

pub struct Rewrite {
    pub output_project: String,
    pub relinked: Vec<String>,
    pub warnings: Vec<String>,
    pub failures: Vec<Failure>,
    pub rebin: Option<prproj::Rebin>,
}

struct Targets<'a> {
    io: &'a Output,
    plan: &'a Plan,
    recorded: HashSet<String>,
    files: Vec<(&'a str, Option<&'a str>, bool)>,
    indices: HashMap<&'a str, usize>,
    targets: Vec<(String, bool)>,
    failures: Vec<Failure>,
}

impl<'a> Targets<'a> {
    fn add_file(&mut self, dest: &'a str, source: Option<&'a str>, folder: bool) {
        let entry = (dest, source, folder);
        if let Some(&index) = self.indices.get(dest) {
            self.files[index] = entry;
        } else {
            self.indices.insert(dest, self.files.len());
            self.files.push(entry);
        }
    }

    fn failure(&mut self, path: &str, error: String) {
        if let Some(entry) = self.failures.iter_mut().find(|e| e.path == path) {
            entry.error = error;
        } else {
            self.failures.push(Failure {
                path: path.into(),
                error,
            });
        }
    }

    fn link(
        &mut self,
        entry: &Value,
        owner: &str,
        links: &mut HashMap<String, String>,
        windows: bool,
    ) -> Result<Option<String>, String> {
        if entry["spare"] == true {
            return Ok(None);
        }
        let old = strv(&entry["oldPath"]);
        let new = strv(&entry["newPath"]);
        let path = self.io.path(new);
        if let Some(reason) = entry["unavailable"].as_str() {
            self.failure(
                old,
                format!("Source {reason}. Expected collected path: {path}"),
            );
            if copy::inspect(&path)?.is_some() {
                return Ok(None);
            }
        } else if let Some(&i) = self.indices.get(new) {
            let folder = self.files[i].2;
            if let Some(entry) = self.targets.iter_mut().find(|(target, _)| target == &path) {
                entry.1 = folder;
            } else {
                self.targets.push((path.clone(), folder));
            }
        } else {
            let child = |prefix: &str| {
                new.strip_prefix(prefix)
                    .is_some_and(|rest| rest.starts_with('/'))
            };
            if !self
                .plan
                .copies
                .iter()
                .any(|copy| copy.dest == new || child(&copy.dest))
                || self.recorded.iter().any(|dest| child(dest))
            {
                self.failure(old, format!("No collected target for {path}"));
            }
            return Ok(None);
        }
        let path = if windows {
            path.replace('/', "\\")
        } else {
            path
        };
        links.insert(media_path_key(old, owner), path.clone());
        Ok(Some(path))
    }
}

fn read_bytes(path: &str) -> Result<Vec<u8>, String> {
    fs::read(paths::io_path(path)).map_err(|error| copy::node_error(&error, "open", path))
}

pub struct Request<'a> {
    pub source: &'a str,
    pub source_bytes: &'a [u8],
    pub xml: &'a str,
    pub project_file: &'a str,
    pub plan: &'a Plan,
    pub prepared: &'a HashMap<String, Sequence>,
    pub io: &'a Output,
    pub rebin_by_type: bool,
}

pub fn rewrite_collection(request: Request<'_>, copied: &mut Results) -> Result<Rewrite, String> {
    rewrite_collection_with_left_out(request, copied, &[])
}

pub fn rewrite_collection_with_left_out(
    request: Request<'_>,
    copied: &mut Results,
    left_out: &[LeftOut],
) -> Result<Rewrite, String> {
    let Request {
        source,
        source_bytes,
        xml,
        project_file,
        plan,
        prepared,
        io,
        rebin_by_type,
    } = request;
    let mut targets = Targets {
        io,
        plan,
        recorded: copied
            .results
            .iter()
            .filter(|e| e.status != "failed")
            .map(|e| e.dest.clone())
            .collect(),
        files: Vec::new(),
        indices: HashMap::new(),
        targets: Vec::new(),
        failures: Vec::new(),
    };
    for copy in &plan.copies {
        if !targets.recorded.contains(copy.dest.as_str()) {
            continue;
        }
        targets.add_file(&copy.dest, Some(&copy.src), copy.is_folder);
        if let Some(sequence) = prepared.get(&copy.dest) {
            for member in &sequence.files {
                targets.add_file(&member.dest, Some(&member.src), false);
            }
            for dir in &sequence.directories {
                targets.add_file(dir, None, true);
            }
        }
    }
    let mut warnings = Vec::new();
    for project in &plan.copies {
        if project.is_folder
            || !extension_in(&project.dest, "aep")
            || !targets.recorded.contains(project.dest.as_str())
        {
            continue;
        }
        let path = io.path(&project.dest);
        let result = (|| {
            io.protect(&path)?;
            copy::regular(&path)?;
            let mut links = HashMap::new();
            for entry in plan
                .relink_map
                .ae
                .iter()
                .filter(|entry| entry["aepDest"] == project.dest)
            {
                if let Some(resolved) =
                    targets.link(entry, &project.src, &mut links, paths::windows(&path))?
                {
                    links.insert(media_path_key(&resolved, &path), resolved);
                }
            }
            let original = read_bytes(&path)?;
            let result = aep::rewrite_aep(&original, &path, |old, _| {
                links.get(&media_path_key(old, &project.src)).cloned()
            })?;
            warnings.extend(
                result
                    .warnings
                    .into_iter()
                    .map(|warning| format!("{path} — {warning}")),
            );
            if result.bytes != original {
                let actual = aep::parse_aep(&result.bytes)?
                    .footage
                    .into_iter()
                    .map(|entry| entry.fullpath)
                    .collect::<HashSet<_>>();
                if result.linked.iter().any(|linked| !actual.contains(linked)) {
                    return Err("Rewritten AEP paths did not round-trip".into());
                }
                io.write(&path, &result.bytes, false)?;
            }
            copied.relinked(&project.dest, &path)?;
            if let Some(digest) = copied.manifest.get_mut(&project.dest) {
                *digest = hash::file(&paths::io_path(&path)).map_err(|e| e.to_string())?;
            }
            Ok::<_, String>(())
        })();
        if let Err(error) = result {
            targets.failure(&path, error);
        }
    }
    for entry in plan
        .relink_map
        .ae
        .iter()
        .filter(|entry| truth(&entry["sequence"]))
    {
        let new = strv(&entry["newPath"]);
        let folder = plan
            .copies
            .iter()
            .filter(|copy| copy.is_folder)
            .find(|copy| {
                new == copy.dest
                    || new
                        .strip_prefix(&copy.dest)
                        .is_some_and(|rest| rest.starts_with('/'))
            });
        if let Some((count, first)) = folder
            .and_then(|copy| prepared.get(&copy.dest))
            .and_then(|sequence| missing_frames(strv(&entry["sequenceName"]), sequence))
        {
            let old = strv(&entry["oldPath"]);
            warnings.push(format!(
                "Sequence has {count} missing frames at the source: {old} (first: {first})"
            ));
        }
    }
    let mut links: HashMap<_, _> = left_out
        .iter()
        .map(|(key, path, _)| (key.clone(), path.clone()))
        .collect();
    for &(dest, src, _) in &targets.files {
        if let Some(src) = src {
            links.insert(media_path_key(src, source), io.path(dest));
        }
    }
    for entry in &plan.relink_map.premiere {
        targets.link(entry, source, &mut links, false)?;
    }
    let target = io.path(project_file);
    let cleaned = match &plan.keep {
        Some(keep) => Some(prproj::clean_prproj(xml, keep)?),
        None => None,
    };
    let result = prproj::rewrite_prproj_with_sequences(
        cleaned.as_deref().unwrap_or(xml),
        &target,
        rebin_by_type,
        plan.chosen_sequences.as_deref(),
        |p| links.get(&media_path_key(p, source)).cloned(),
    )?;
    if source_bytes != read_bytes(source)? {
        return Err("The source project changed during collection. Run again after saving.".into());
    }
    io.protect(&target)?;
    let current = copy::regular(&target)?.is_some();
    if current {
        let decoded = gzip::gunzip(&read_bytes(&target)?).map_err(|e| e.to_string())?;
        if decoded != result.xml.as_bytes() {
            return Err(format!(
                "Collected project destination is occupied: {target}"
            ));
        }
    } else {
        io.write(&target, &gzip::gzip(result.xml.as_bytes()), true)?;
    }
    if gzip::gunzip(&read_bytes(&target)?).map_err(|e| e.to_string())? != result.xml.as_bytes() {
        return Err(format!(
            "Collected Premiere project failed verification: {target}"
        ));
    }
    for (path, folder) in std::mem::take(&mut targets.targets) {
        if !copy::inspect(&path)?.is_some_and(|info| {
            if folder {
                copy::real_directory(&info)
            } else {
                info.is_file()
            }
        }) {
            targets.failure(
                &path,
                "Collected target is missing or has the wrong type".into(),
            );
        }
    }
    Ok(Rewrite {
        output_project: target,
        relinked: result
            .linked
            .into_iter()
            .filter(|path| !left_out.iter().any(|(_, original, _)| original == path))
            .collect(),
        warnings,
        failures: targets.failures,
        rebin: result.rebin,
    })
}
