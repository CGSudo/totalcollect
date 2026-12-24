use crate::{
    aep, copy, gzip, paths,
    prproj::{self, extension_in},
};
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    fs,
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Checked {
    pub premiere: usize,
    pub after_effects: usize,
}

#[derive(Serialize)]
pub struct Problem {
    pub project: String,
    pub path: String,
    pub reason: String,
}

#[derive(Serialize)]
pub struct Verification {
    pub ok: bool,
    pub checked: Checked,
    pub problems: Vec<Problem>,
    #[serde(rename = "leftOut", skip_serializing_if = "Vec::is_empty")]
    pub left_out: Vec<String>,
}

fn project_type(path: &str) -> Option<bool> {
    if extension_in(path, "prproj") {
        Some(true)
    } else if extension_in(path, "aep") {
        Some(false)
    } else {
        None
    }
}

pub fn resolve_path(path: &str, base: &str) -> Result<String, String> {
    let mut path = prproj::file_path(path);
    if path
        .get(..5)
        .is_some_and(|s| s.eq_ignore_ascii_case("file:"))
    {
        return Err("URI malformed".into());
    }
    if let Some((prefix, suffix)) = path.split_once(':') {
        let mut bytes = prefix.bytes();
        if bytes.next().is_some_and(|b| b.is_ascii_alphabetic()) {
            if (prefix.len() == 1 && !suffix.starts_with(['/', '\\']))
                || (prefix.len() > 1
                    && bytes.all(|b| b.is_ascii_alphanumeric() || b"+.-".contains(&b)))
            {
                return Err("Unsupported file path".into());
            }
        }
    }
    if paths::windows(base)
        && path.starts_with(['/', '\\'])
        && !path
            .as_bytes()
            .get(1)
            .is_some_and(|b| matches!(b, b'/' | b'\\'))
    {
        path = paths::absolute(base, "/").root + &path[1..];
    }
    Ok(paths::absolute(&path.replace('\\', "/"), base).path())
}

struct Verify<'a> {
    root: String,
    expected_outside: HashMap<&'a str, bool>,
    outside: HashSet<String>,
    metadata: HashMap<String, Result<Option<fs::Metadata>, String>>,
    result: Verification,
}

impl Verify<'_> {
    fn inspect(&mut self, path: &str) -> Result<Option<&fs::Metadata>, String> {
        self.metadata
            .entry(paths::path_key(path, "/"))
            .or_insert_with(|| copy::inspect(path))
            .as_ref()
            .map(Option::as_ref)
            .map_err(Clone::clone)
    }

    fn check(&mut self, target: &str, folder: bool) -> Result<Option<String>, String> {
        if !paths::inside(&paths::path_key(target, "/"), &self.root) {
            return Ok(Some("Outside the package".into()));
        }
        let mut dir = if folder {
            target.into()
        } else {
            paths::parent_path(target)
        };
        loop {
            let Some(info) = self.inspect(&dir)? else {
                return Ok(Some(format!("Missing directory: {dir}")));
            };
            if !copy::real_directory(info) {
                return Ok(Some(format!("Redirected or invalid directory: {dir}")));
            }
            if paths::path_key(&dir, "/") == self.root {
                break;
            }
            let parent = paths::parent_path(&dir);
            if parent == dir {
                return Ok(Some("Outside the package".into()));
            }
            dir = parent;
        }
        if folder {
            return Ok(None);
        }
        Ok(match self.inspect(target)? {
            None => Some("Missing file".into()),
            Some(info) if !info.is_file() => Some("Redirected or invalid file".into()),
            _ => None,
        })
    }

    fn problem(&mut self, project: &str, path: &str, reason: String) {
        self.result.problems.push(Problem {
            project: project.into(),
            path: path.into(),
            reason,
        });
    }

    fn project(
        &mut self,
        project: &str,
        premiere: bool,
        pending: &mut Vec<String>,
    ) -> Result<(), String> {
        if let Some(reason) = self.check(project, false)? {
            self.problem(project, project, reason);
            return Ok(());
        }
        let bytes = fs::read(paths::io_path(project))
            .map_err(|error| copy::node_error(&error, "open", project))?;
        let (footage, warnings) = if premiere {
            let xml =
                gzip::gunzip(&bytes).map_err(|_| "Expected a gzip-compressed Premiere project")?;
            let xml = String::from_utf8_lossy(&xml);
            let paths = prproj::premiere_media_paths(xml.strip_prefix('\u{feff}').unwrap_or(&xml))?;
            (
                paths
                    .into_iter()
                    .map(|fullpath| aep::VerifiedFootage {
                        fullpath,
                        is_folder_target: false,
                    })
                    .collect(),
                Vec::new(),
            )
        } else {
            aep::verify_aep_structure(&bytes)?
        };
        for reason in warnings {
            self.problem(project, project, reason);
        }
        let mut links = HashSet::new();
        for entry in footage {
            let folder = entry.is_folder_target;
            let full = entry.fullpath;
            let target = match resolve_path(&full, &paths::parent_path(project)) {
                Ok(path) => path,
                Err(reason) => {
                    self.problem(project, &full, reason);
                    continue;
                }
            };
            let key = paths::path_key(&target, "/");
            if !links.insert((key.clone(), folder)) {
                continue;
            }
            if premiere {
                self.result.checked.premiere += 1;
            } else {
                self.result.checked.after_effects += 1;
            }
            let expected = self.expected_outside.get(key.as_str()).copied();
            if expected == Some(true) {
                continue;
            }
            if !paths::inside(&key, &self.root) && expected.is_some() {
                if self.outside.insert(target.clone()) {
                    self.result.left_out.push(target);
                }
                continue;
            }
            match self.check(&target, folder) {
                Ok(Some(reason)) => self.problem(project, &target, reason),
                Ok(None) if !folder && project_type(&target).is_some() => pending.push(target),
                Err(reason) => self.problem(project, &full, reason),
                _ => {}
            }
        }
        Ok(())
    }
}

pub fn verify_package(root: &str, projects: Vec<String>) -> Result<Verification, String> {
    verify_package_with_left_out(root, projects, &[])
}

pub fn verify_package_with_left_out(
    root: &str,
    mut projects: Vec<String>,
    left_out: &[crate::relink::LeftOut],
) -> Result<Verification, String> {
    let root = resolve_path(root, "/")?;
    let mut verify = Verify {
        root: paths::path_key(&root, "/"),
        metadata: HashMap::new(),
        expected_outside: left_out
            .iter()
            .map(|(key, _, spare)| (key.as_str(), *spare))
            .collect(),
        outside: HashSet::new(),
        result: Verification {
            ok: false,
            checked: Checked {
                premiere: 0,
                after_effects: 0,
            },
            problems: Vec::new(),
            left_out: Vec::new(),
        },
    };
    let mut visited = HashSet::new();
    let mut index = 0;
    while index < projects.len() {
        let project = resolve_path(&projects[index], &root)?;
        index += 1;
        let Some(premiere) = project_type(&project) else {
            continue;
        };
        if !visited.insert(paths::path_key(&project, "/")) {
            continue;
        }
        if let Err(reason) = verify.project(&project, premiere, &mut projects) {
            verify.problem(&project, &project, reason);
        }
    }
    verify.result.ok = verify.result.problems.is_empty();
    Ok(verify.result)
}

pub fn left_out_warning(result: &Verification) -> Option<String> {
    let count = result.left_out.len();
    (count != 0).then(|| {
        let paths = result.left_out[..count.min(10)].join(", ");
        let more = if count > 10 { " …" } else { "" };
        format!(
            "{count} links left at the original location because of your options: {paths}{more}"
        )
    })
}

pub fn verification_summary(result: &Verification) -> String {
    format!(
        "Verification {} · PR links checked {} · AE links checked {} · {} problems",
        if result.ok { "passed" } else { "failed" },
        result.checked.premiere,
        result.checked.after_effects,
        result.problems.len()
    )
}
