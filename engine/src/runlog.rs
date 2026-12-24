use crate::{
    copy::{ResultEntry, Results},
    inventory::strv,
    js, paths,
    planner::{Plan, Totals},
    prproj::{extension_in, Rebin},
    verify::{verification_summary, Verification},
};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    time::{SystemTime, UNIX_EPOCH},
};

pub const README_NAME: &str = "READ ME - TotalCollect.txt";

pub fn iso_date(time: SystemTime) -> String {
    let ms = time.duration_since(UNIX_EPOCH).map_or_else(
        |e| -(e.duration().as_millis() as i64),
        |d| d.as_millis() as i64,
    );
    let seconds = ms.div_euclid(1000);
    let day = seconds.div_euclid(86_400);
    // Convert the Unix day into a proleptic Gregorian date using 400-year eras.
    let shifted = day + 719_468;
    let era = shifted.div_euclid(146_097);
    let era_day = shifted.rem_euclid(146_097);
    let year_in_era = (era_day - era_day / 1460 + era_day / 36_524 - era_day / 146_096) / 365;
    let day_in_year = era_day - (365 * year_in_era + year_in_era / 4 - year_in_era / 100);
    let march_month = (5 * day_in_year + 2) / 153;
    let month_day = day_in_year - (153 * march_month + 2) / 5 + 1;
    let month = if march_month < 10 {
        march_month + 3
    } else {
        march_month - 9
    };
    let year = era * 400 + year_in_era + i64::from(month <= 2);
    let hh = seconds.div_euclid(3600).rem_euclid(24);
    let mm = seconds.div_euclid(60).rem_euclid(60);
    let ss = seconds.rem_euclid(60);
    format!(
        "{year:04}-{month:02}-{month_day:02}T{hh:02}:{mm:02}:{ss:02}.{:03}Z",
        ms.rem_euclid(1000)
    )
}

pub fn totals_text(totals: &Totals) -> Vec<String> {
    vec![
        format!("{} copy targets", totals.copies),
        format!("{} sequence folders", totals.folders),
        format!("{} pointers", totals.pointers),
        format!(
            "{} bytes ({:.3} GB)",
            totals.bytes,
            totals.bytes as f64 / 1e9
        ),
    ]
}

fn bullets(items: impl IntoIterator<Item = String>) -> Vec<String> {
    items.into_iter().map(|item| format!("- {item}")).collect()
}

fn section(lines: &mut Vec<String>, heading: &str, entries: Vec<String>) {
    lines.extend([String::new(), format!("## {heading}"), String::new()]);
    if entries.is_empty() {
        lines.push("None".into());
    } else {
        lines.extend(entries);
    }
}

fn list(lines: &mut Vec<String>, heading: &str, entries: Vec<String>) {
    lines.extend([String::new(), heading.into()]);
    let mut seen = HashSet::new();
    if entries.is_empty() {
        lines.push("- None".into());
    } else {
        lines.extend(bullets(
            entries
                .into_iter()
                .filter(|entry| seen.insert(entry.clone())),
        ));
    }
}

pub fn problem_lines(verification: &Verification) -> Vec<String> {
    verification
        .problems
        .iter()
        .map(|p| format!("{} — {} — {}", p.project, p.path, p.reason))
        .collect()
}

pub struct Package<'a> {
    pub source: &'a str,
    pub project_file: &'a str,
    pub output_project: &'a str,
    pub date: &'a str,
    pub elapsed: f64,
    pub plan: &'a Plan,
    pub copies: &'a Results,
    pub fonts: &'a [Value],
    pub failures: &'a [ResultEntry],
    pub verification: &'a Verification,
    pub rebin: Option<&'a Rebin>,
    pub status: &'a str,
}

impl Package<'_> {
    pub fn readme(&self) -> String {
        let lookup: HashMap<_, _> = self
            .copies
            .results
            .iter()
            .map(|entry| (entry.dest.as_str(), entry.status))
            .collect();
        let included = |status| matches!(status, Some("copied" | "skipped" | "in-place"));
        let count = |status| {
            self.copies
                .results
                .iter()
                .filter(|entry| entry.status == status)
                .count()
        };
        let name = crate::inventory::base_name(self.source);
        let project = name.rsplit_once('.').map_or(name, |(name, _)| name);
        let mut lines = vec![
            "TotalCollect package".into(), "".into(), format!("Project: {project}"), format!("Date: {}", self.date),
            format!("Files: {} copied, {} reused, {} already in place, {} copy failures.",
                count("copied"), count("skipped"), count("in-place"), count("failed")),
            "".into(), "Folders".into(),
            "- Project folders contain media organized by the selected layout. HTML pointers identify shared copies.".into(),
            "- (Footage) folders hold After Effects dependencies. Fonts, LUTs, graphics and previews have dedicated folders when collected.".into(),
            "- .totalcollect contains packaging metadata. TotalCollect-report contains the run details.".into(),
        ];
        list(
            &mut lines,
            "After Effects projects",
            self.plan
                .copies
                .iter()
                .filter(|c| !c.is_folder && extension_in(&c.dest, "aep aepx"))
                .map(|c| {
                    let status = lookup.get(c.dest.as_str()).copied();
                    let state = if !included(status) {
                        status.unwrap_or("pending")
                    } else if extension_in(&c.dest, "aepx") {
                        "included, not relinked"
                    } else if self.verification.problems.iter().any(|p| {
                        p.project
                            .replace('\\', "/")
                            .ends_with(&format!("/{}", c.dest))
                    }) {
                        "included, verification failed"
                    } else {
                        "included, links verified"
                    };
                    format!("{} — {state}", c.dest)
                })
                .collect(),
        );
        list(
            &mut lines,
            "Fonts copied",
            crate::inventory::arr(&self.plan.copy_groups["fonts"])
                .iter()
                .filter_map(Value::as_str)
                .filter(|dest| included(lookup.get(dest).copied()))
                .map(str::to_owned)
                .collect(),
        );
        lines.push("Install or share font files only as permitted by their licenses.".into());
        list(
            &mut lines,
            "Adobe Fonts to activate",
            self.fonts
                .iter()
                .filter(|font| strv(&font["status"]).starts_with("Activate via Adobe Fonts"))
                .filter_map(|font| {
                    ["postScriptName", "family", "name"]
                        .into_iter()
                        .find_map(|field| font[field].as_str())
                })
                .filter(|name| !name.is_empty())
                .map(str::to_owned)
                .collect(),
        );
        let affected = self
            .plan
            .warnings
            .iter()
            .filter(|warning| {
                let lower = warning.to_ascii_lowercase();
                [
                    "missing",
                    "offline",
                    "unavailable",
                    "not needed",
                    "unscanned after effects",
                ]
                .iter()
                .any(|p| lower.starts_with(p))
            })
            .cloned()
            .chain(
                self.failures
                    .iter()
                    .map(|entry| format!("{} — {}", entry.dest, entry.errors.join("; "))),
            )
            .chain(
                self.verification
                    .problems
                    .iter()
                    .map(|p| format!("{} — {}", p.path, p.reason)),
            )
            .collect();
        list(&mut lines, "Missing, offline or affected items", affected);
        lines.extend([
            "".into(), "How to open".into(), format!("- Open {} in Premiere Pro.", self.project_file),
            "- In Premiere Pro, use Edit Original on a Dynamic Link comp to open its project in After Effects.".into(), "".into(),
        ]);
        lines.join("\r\n")
    }

    pub fn report(&self) -> String {
        let mut lines = vec![
            "# TotalCollect report".into(),
            "".into(),
            format!("Status: {}", self.status),
        ];
        let verified = std::iter::once(verification_summary(self.verification))
            .chain(bullets(problem_lines(self.verification)))
            .collect();
        section(&mut lines, "Verification", verified);
        section(
            &mut lines,
            "Collected project",
            vec![self.output_project.into()],
        );
        let mut totals = totals_text(&self.plan.totals);
        totals.push(format!("Time {:.2} s", self.elapsed));
        section(&mut lines, "Totals", bullets(totals));
        if let Some(rebin) = self.rebin {
            let mut counts: Vec<_> = rebin
                .counts
                .iter()
                .map(|(name, count)| format!("{name} — {count}"))
                .collect();
            counts.push(format!("Original bins removed — {}", rebin.removed_bins));
            section(&mut lines, "Rebin", bullets(counts));
        }
        for (state, label) in [
            ("copied", "Copied"),
            ("in-place", "In-place"),
            ("skipped", "Skipped"),
        ] {
            let entries = bullets(
                self.copies
                    .results
                    .iter()
                    .filter(|p| p.status == state)
                    .map(|p| p.dest.clone()),
            );
            section(&mut lines, &format!("{label} ({})", entries.len()), entries);
        }
        section(
            &mut lines,
            &format!("Failed ({})", self.failures.len()),
            bullets(
                self.failures
                    .iter()
                    .map(|f| format!("{} — {}", f.dest, f.errors.join("; "))),
            ),
        );
        let count = self
            .copies
            .pointers
            .iter()
            .filter(|p| p.status == "written")
            .count();
        section(
            &mut lines,
            &format!("Pointers ({count})"),
            bullets(
                self.copies
                    .pointers
                    .iter()
                    .map(|p| format!("{} ({})", p.dest, p.status)),
            ),
        );
        section(
            &mut lines,
            "Warnings",
            bullets(self.plan.warnings.iter().cloned()),
        );
        lines.push(String::new());
        lines.join("\n")
    }

    pub fn log(&self) -> (String, String) {
        let level = |ok| if ok { "INFO " } else { "ERROR" };
        let name = self
            .date
            .trim_end_matches('Z')
            .replace('T', "_")
            .replace([':', '.'], "-");
        let log = format!(
            "{}  {}  [verify] {}  {}\n{}  {}  [run] Finished collect: {}  {}\n",
            self.date,
            level(self.verification.ok),
            verification_summary(self.verification),
            js::stringify(&json!(self.verification)),
            self.date,
            level(self.status == "complete"),
            self.status,
            js::stringify(&json!({"failures":self.failures}))
        );
        (format!(".totalcollect/logs/{name}-collect.log"), log)
    }

    pub fn manifest(&self) -> String {
        let mut entries: Vec<_> = self.copies.manifest.iter().collect();
        entries.sort_by(|(a, _), (b, _)| paths::utf16_cmp(a, b));
        entries
            .into_iter()
            .map(|(name, digest)| format!("{digest}  {name}\n"))
            .collect()
    }
}

struct Tree {
    name: String,
    children: Option<Vec<Tree>>,
    size: Option<u64>,
    folder: bool,
    target: Option<String>,
}

impl Tree {
    fn insert(
        nodes: &mut Vec<Tree>,
        dest: &str,
        size: Option<u64>,
        folder: bool,
        target: Option<&str>,
    ) {
        if let Some((name, child)) = dest.split_once('/') {
            let i = nodes
                .iter()
                .position(|node| node.name == name)
                .unwrap_or_else(|| {
                    nodes.push(Tree {
                        name: name.into(),
                        children: Some(Vec::new()),
                        size: None,
                        folder: true,
                        target: None,
                    });
                    nodes.len() - 1
                });
            Self::insert(
                nodes[i].children.get_or_insert_with(Vec::new),
                child,
                size,
                folder,
                target,
            );
        } else {
            let row = Tree {
                name: dest.into(),
                children: None,
                size,
                folder,
                target: target.map(str::to_owned),
            };
            if let Some(i) = nodes.iter().position(|node| node.name == dest) {
                nodes[i] = row;
            } else {
                nodes.push(row);
            }
        }
    }

    fn json(&self) -> Value {
        if let Some(children) = &self.children {
            json!({"name":self.name,"children":children.iter().map(Tree::json).collect::<Vec<_>>()})
        } else if let Some(size) = self.size {
            json!({"name":self.name,"size":size,"isFolder":self.folder})
        } else {
            json!({"name":self.name,"target":self.target})
        }
    }

    fn lines(&self, indent: usize, lines: &mut Vec<String>) {
        let dir = if self.folder { "/" } else { "" };
        let size = self
            .size
            .map(|size| format!(" ({size} bytes)"))
            .unwrap_or_default();
        let target = self
            .target
            .as_ref()
            .map(|target| format!(" → {target}"))
            .unwrap_or_default();
        lines.push(format!(
            "{}- {}{dir}{size}{target}",
            " ".repeat(indent),
            self.name
        ));
        if let Some(children) = &self.children {
            for child in children {
                child.lines(indent + 2, lines);
            }
        }
    }
}

pub fn dry_run(plan: &Plan) -> (String, String) {
    let mut tree = Vec::new();
    for copy in &plan.copies {
        Tree::insert(&mut tree, &copy.dest, Some(copy.size), copy.is_folder, None);
    }
    for pointer in &plan.pointers {
        Tree::insert(&mut tree, &pointer.at, None, false, Some(&pointer.target));
    }
    let mut value = json!(plan);
    value["tree"] = Value::Array(tree.iter().map(Tree::json).collect());
    let mut lines = vec!["# TotalCollect plan".into()];
    section(&mut lines, "Totals", bullets(totals_text(&plan.totals)));
    section(
        &mut lines,
        "Warnings",
        bullets(plan.warnings.iter().cloned()),
    );
    let mut dest = Vec::new();
    for node in &tree {
        node.lines(0, &mut dest);
    }
    section(&mut lines, "Destination tree", dest);
    lines.push(String::new());
    (
        format!("{}\n", serde_json::to_string_pretty(&value).unwrap()),
        lines.join("\n"),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn iso_dates_match_javascript() {
        for (ms, iso) in [
            (0, "1970-01-01T00:00:00.000Z"),
            (951_827_696_123, "2000-02-29T12:34:56.123Z"),
            (1_796_647_252_123, "2026-12-07T12:40:52.123Z"),
        ] {
            assert_eq!(iso_date(UNIX_EPOCH + Duration::from_millis(ms)), iso);
        }
    }
}
