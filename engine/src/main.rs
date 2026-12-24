#![allow(non_snake_case)]

use std::{
    collections::HashMap,
    env, fs,
    io::{self, Write},
    process::ExitCode,
    time::{Instant, SystemTime},
};
use totalcollect::{
    copy::{self, Output, ResultEntry, Sequence},
    gzip,
    inventory::{self, arr},
    paths,
    planner::{self, Options},
    prproj::extension_in,
    relink,
    runlog::{self, Package, README_NAME},
    verify::{self, verification_summary},
};

const FLAGS: &str = concat!(
    " [--structure bins|flat|disk|type] [--dry-run] [--hash] [--concurrency N] [--outside-only]",
    " [--used-only] [--clean] [--sequence name-or-id] [--skip-muted] [--skip-disabled] [--used-angles-only]",
    " [--no-fonts] [--no-luts] [--no-mogrt] [--no-sidecars] [--previews]"
);
const USAGE: &str = "Usage: node tools/collect.mjs <project.prproj> <destDir|--in-place>";

fn help() {
    println!(
        "Usage: TotalCollect.exe <project.prproj> [more.prproj ...] [destDir|--in-place]{FLAGS}"
    );
    println!(
        "Without a destination, each project gets a sibling folder named <project> (TotalCollect)."
    );
}

struct Args {
    options: Options,
    projects: Vec<String>,
    dest: Option<String>,
    hash: bool,
    dry_run: bool,
    plan_json: bool,
    concurrency: usize,
}

fn arguments(values: &[String]) -> Result<Args, String> {
    let mut args = Args {
        options: Options::default(),
        projects: Vec::new(),
        dest: None,
        hash: false,
        dry_run: false,
        plan_json: false,
        concurrency: 4,
    };
    let mut defaults_done = false;
    let mut positionals = Vec::new();
    let mut values = values.iter();
    while let Some(argument) = values.next() {
        if defaults_done || !argument.starts_with('-') || argument == "-" {
            positionals.push(argument.clone());
            continue;
        }
        if argument == "--" {
            defaults_done = true;
            continue;
        }
        let (name, inline) = argument
            .split_once('=')
            .map_or((argument.as_str(), None), |(n, v)| (n, Some(v)));
        if matches!(name, "--structure" | "--concurrency" | "--sequence") {
            let value = if let Some(value) = inline {
                value
            } else if let Some(next) = values.next() {
                if next.starts_with('-') && next != "-" {
                    return Err(format!("Option '{name}' argument is ambiguous.\nDid you forget to specify the option argument for '{name}'?\nTo specify an option argument starting with a dash use '{name}=-XYZ'."));
                }
                next
            } else {
                return Err(format!("Option '{name} <value>' argument missing"));
            };
            match name {
                "--structure" => args.options.structure = value.into(),
                "--sequence" => args.options.sequences.push(value.into()),
                "--concurrency" => {
                    let value = value.trim();
                    let n = if let Some(hex) = value
                        .strip_prefix("0x")
                        .or_else(|| value.strip_prefix("0X"))
                    {
                        u64::from_str_radix(hex, 16).ok().map(|n| n as f64)
                    } else if let Some(binary) = value
                        .strip_prefix("0b")
                        .or_else(|| value.strip_prefix("0B"))
                    {
                        u64::from_str_radix(binary, 2).ok().map(|n| n as f64)
                    } else if let Some(octal) = value
                        .strip_prefix("0o")
                        .or_else(|| value.strip_prefix("0O"))
                    {
                        u64::from_str_radix(octal, 8).ok().map(|n| n as f64)
                    } else {
                        value.parse::<f64>().ok()
                    };
                    args.concurrency = n
                        .filter(|n| {
                            n.is_finite()
                                && n.fract() == 0.0
                                && (1.0..=9_007_199_254_740_991.0).contains(n)
                        })
                        .and_then(|n| usize::try_from(n as u64).ok())
                        .unwrap_or(0);
                }
                _ => unreachable!(),
            }
        } else {
            let value = match name {
                "--dry-run" => &mut args.dry_run,
                "--hash" => &mut args.hash,
                "--in-place" => &mut args.options.in_place,
                "--outside-only" => &mut args.options.outside_only,
                "--used-only" => &mut args.options.used_only,
                "--clean" => &mut args.options.clean,
                "--skip-muted" => &mut args.options.skip_muted,
                "--skip-disabled" => &mut args.options.skip_disabled,
                "--used-angles-only" => &mut args.options.used_angles_only,
                "--no-fonts" => &mut args.options.fonts,
                "--no-luts" => &mut args.options.luts,
                "--no-mogrt" => &mut args.options.mogrt,
                "--no-sidecars" => &mut args.options.sidecars,
                "--previews" => &mut args.options.previews,
                "--plan-json" => &mut args.plan_json,
                _ => {
                    let unknown = if name.starts_with("--") {
                        name.into()
                    } else {
                        name.get(..2).unwrap_or(name).to_owned()
                    };
                    return Err(format!("Unknown option '{unknown}'. To specify a positional argument starting with a '-', place it at the end of the command after '--', as in '-- \"{unknown}\""));
                }
            };
            if inline.is_some() {
                return Err(format!("Option '{name}' does not take an argument"));
            }
            *value = !name.starts_with("--no-");
        }
    }
    if positionals
        .last()
        .is_some_and(|path| !extension_in(path, "prproj"))
    {
        args.dest = positionals.pop();
    }
    if positionals.is_empty()
        || positionals.iter().any(|path| !extension_in(path, "prproj"))
        || !["bins", "flat", "disk", "type"].contains(&args.options.structure.as_str())
        || args.concurrency == 0
    {
        return Err(format!("{USAGE}{FLAGS}"));
    }
    args.projects = positionals;
    Ok(args)
}

fn native_absolute(path: &str) -> Result<String, String> {
    let path = std::path::absolute(path).map_err(|error| error.to_string())?;
    Ok(paths::native(
        &paths::absolute(&paths::portable(&path), "/").path(),
    ))
}

fn source_file(path: &str) -> Result<String, String> {
    let abs = native_absolute(path)?;
    inventory::realpath(&abs).map_err(|error| {
        format!(
            "{}, realpath '{abs}'",
            copy::node_error(&error, "realpath", &abs)
                .split(", realpath")
                .next()
                .unwrap_or_default()
        )
    })
}

fn collected_default(directory: &str, base: &str) -> Result<String, String> {
    let name = format!("{base} (TotalCollect)");
    let mut dest = inventory::join_native(directory, &name);
    for suffix in 2.. {
        if copy::inspect(&dest)?.is_none() {
            return Ok(dest);
        }
        dest = inventory::join_native(directory, &format!("{name} ({suffix})"));
    }
    unreachable!()
}

fn collected_name(base: &str) -> bool {
    let lower = base.to_ascii_lowercase();
    if lower.ends_with("(totalcollect)") {
        return true;
    }
    lower
        .rsplit_once("(totalcollect) (")
        .is_some_and(|(_, suffix)| {
            suffix
                .strip_suffix(')')
                .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
        })
}

fn unsupported(xml: &str, source: &str) -> Result<(), String> {
    let xml = xml.to_ascii_lowercase();
    if ["<teamprojectid>", "<teamprojectguid>", "<teamprojectpath>"]
        .into_iter()
        .any(|tag| {
            xml.match_indices(tag).any(|(at, _)| {
                xml[at + tag.len()..]
                    .chars()
                    .next()
                    .is_some_and(|c| c != '<' && !c.is_whitespace())
            })
        })
        || xml.match_indices("<isteamproject>").any(|(at, tag)| {
            xml[at + tag.len()..]
                .trim_start()
                .split_once('<')
                .is_some_and(|(value, _)| matches!(value.trim_end(), "true" | "1"))
        })
    {
        return Err("Team Projects are unsupported. Open a standalone project.".into());
    }
    let mut folder = paths::native(&paths::parent_path(source));
    loop {
        let list = inventory::listing(&folder)
            .map_err(|error| copy::node_error(&error, "scandir", &folder))?;
        if list
            .iter()
            .any(|entry| extension_in(&entry.name, "prodset"))
        {
            return Err("Productions are unsupported. Open a standalone project.".into());
        }
        let parent = paths::native(&paths::parent_path(&folder));
        if parent == folder {
            break;
        }
        folder = parent;
    }
    Ok(())
}

#[cfg(windows)]
fn free_space(path: &str) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "Kernel32")]
    extern "system" {
        fn GetDiskFreeSpaceExW(
            directory: *const u16,
            free: *mut u64,
            total: *mut u64,
            available: *mut u64,
        ) -> i32;
    }
    let wide: Vec<_> = paths::io_path(path)
        .as_os_str()
        .encode_wide()
        .chain([0])
        .collect();
    let mut free = 0;
    let ok = unsafe {
        GetDiskFreeSpaceExW(
            wide.as_ptr(),
            &mut free,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    (ok != 0).then_some(free)
}

#[cfg(not(windows))]
fn free_space(_path: &str) -> Option<u64> {
    None
}

fn prepare(
    plan: &mut planner::Plan,
    output: &Output,
    project_file: &str,
) -> Result<HashMap<String, Sequence>, String> {
    output.protect(&output.root)?;
    for path in [
        "TotalCollect-plan.json",
        "TotalCollect-plan.md",
        "TotalCollect-report.md",
        "TotalCollect-manifest.sha256",
        README_NAME,
        copy::JOURNAL,
    ] {
        output.protect(&output.path(path))?;
    }
    let mut prepared = HashMap::new();
    for copy in plan.copies.iter_mut().filter(|copy| copy.is_folder) {
        let sequence = copy::sequence_contents(&copy.src, &copy.dest, &mut plan.warnings);
        copy.size = sequence.files.iter().map(|file| file.size).sum();
        plan.warnings.extend(
            sequence
                .errors
                .iter()
                .map(|error| format!("sequence folder: {error}")),
        );
        for path in sequence
            .directories
            .iter()
            .skip(1)
            .map(String::as_str)
            .chain(sequence.files.iter().map(|f| f.dest.as_str()))
        {
            if output.path(path).encode_utf16().count() > 240 {
                plan.warnings.push(format!("dest path > 240 chars: {path}"));
            }
        }
        prepared.insert(copy.dest.clone(), sequence);
    }
    plan.totals.bytes = plan.copies.iter().map(|copy| copy.size).sum();
    plan.warnings
        .push("Check that cloud placeholders are downloaded before packaging.".into());
    for path in [project_file, README_NAME, "TotalCollect-report.md"] {
        let path = output.path(path);
        if path.encode_utf16().count() > 240 {
            plan.warnings.push(format!("dest path > 240 chars: {path}"));
        }
    }
    let mut probe = output.root.clone();
    while copy::inspect(&probe)?.is_none() {
        let parent = paths::native(&paths::parent_path(&probe));
        if parent == probe {
            break;
        }
        probe = parent;
    }
    if let Some(free) = free_space(&probe) {
        if free < plan.totals.bytes {
            return Err(format!(
                "Insufficient destination disk space: {free} bytes available, {} bytes planned.",
                plan.totals.bytes
            ));
        }
    } else {
        plan.warnings
            .push("Destination free space is unavailable. Check it before packaging.".into());
    }
    Ok(prepared)
}

fn collect_one(args: &mut Args, project: &str, batch: bool) -> Result<bool, String> {
    let start = Instant::now();
    let date = runlog::iso_date(SystemTime::now());
    let source = source_file(project)?;
    let name = inventory::base_name(&source);
    let stem = name
        .rsplit_once('.')
        .filter(|(_, ext)| ext.eq_ignore_ascii_case("prproj"))
        .map_or(name, |(stem, _)| stem);
    let base = planner::sanitize_name(stem);
    let source_dir = paths::native(&paths::parent_path(&source));
    let dest = if args.options.in_place {
        source_dir.clone()
    } else if let Some(dest) = &args.dest {
        let dest = native_absolute(dest)?;
        if batch {
            collected_default(&dest, &base)?
        } else {
            dest
        }
    } else {
        collected_default(&source_dir, &base)?
    };
    let dry_run = args.dry_run || args.plan_json;
    if !dry_run
        && (if args.options.in_place {
            collected_name(&base)
        } else {
            paths::inside(&paths::path_key(&source, "/"), &paths::path_key(&dest, "/"))
        })
    {
        eprintln!("The source project is already inside the collection destination. Choose the original project to collect again.");
        return Ok(true);
    }
    let bytes = fs::read(paths::io_path(&source))
        .map_err(|error| copy::node_error(&error, "open", &source))?;
    let xml = gzip::gunzip(&bytes).map_err(|error| {
        if !bytes.starts_with(&[31, 139]) {
            "incorrect header check".into()
        } else {
            error.to_string()
        }
    })?;
    let xml = String::from_utf8_lossy(&xml);
    unsupported(&xml, &source)?;
    let input = inventory::inventory(&source, Some(&xml))?;
    let mut project_file = format!(
        "{}.prproj",
        relink::collected_base(&base, args.options.in_place)
    );
    if !args.options.in_place && !dry_run {
        for suffix in 2.. {
            if copy::inspect(&inventory::join_native(&dest, &project_file))?.is_none() {
                break;
            }
            project_file = format!("{base} ({suffix}).prproj");
        }
    }
    args.options.dest_dir = dest;
    args.options.reserved_names = vec![project_file.clone()];
    let mut plan = planner::plan_collect(&input, &args.options)?;
    let output = Output::new(args.options.dest_dir.clone(), &source, &input, &plan);
    let prepared = prepare(&mut plan, &output, &project_file)?;
    if args.plan_json {
        print!("{}", runlog::dry_run(&plan).0);
        return Ok(true);
    }
    copy::directory(&output.root)?;
    let mut complete = true;
    if dry_run {
        let (json, markdown) = runlog::dry_run(&plan);
        output.write(
            &output.path("TotalCollect-plan.json"),
            json.as_bytes(),
            false,
        )?;
        output.write(
            &output.path("TotalCollect-plan.md"),
            markdown.as_bytes(),
            false,
        )?;
    } else {
        let _lock = copy::lock_package(&output)?;
        let left_out = relink::left_out_links(&input, &args.options, &plan)?;
        let mut copied = copy::copy_files(&plan, &prepared, &output, args.hash, args.concurrency)?;
        let rewritten = relink::rewrite_collection_with_left_out(
            relink::Request {
                source: &source,
                source_bytes: &bytes,
                xml: &xml,
                project_file: &project_file,
                plan: &plan,
                prepared: &prepared,
                io: &output,
                rebin_by_type: args.options.structure == "type",
            },
            &mut copied,
            &left_out,
        )?;
        plan.warnings.extend(rewritten.warnings);
        let mut failures: Vec<_> = copied
            .results
            .iter()
            .chain(&copied.pointers)
            .filter(|entry| entry.status == "failed")
            .map(|entry| ResultEntry {
                dest: entry.dest.clone(),
                status: "failed",
                errors: entry.errors.clone(),
            })
            .collect();
        failures.extend(rewritten.failures.into_iter().map(|f| ResultEntry {
            dest: f.path,
            status: "failed",
            errors: vec![f.error],
        }));
        let projects = std::iter::once(rewritten.output_project.clone())
            .chain(
                plan.copies
                    .iter()
                    .filter(|c| !c.is_folder && extension_in(&c.dest, "aep prproj"))
                    .map(|c| output.path(&c.dest)),
            )
            .collect();
        let verification = verify::verify_package_with_left_out(&output.root, projects, &left_out)?;
        plan.warnings
            .extend(verify::left_out_warning(&verification));
        complete = verification.ok && failures.is_empty();
        let status = if complete { "complete" } else { "failed" };
        let package = Package {
            source: &source,
            project_file: &project_file,
            output_project: &rewritten.output_project,
            date: &date,
            elapsed: start.elapsed().as_secs_f64(),
            plan: &plan,
            copies: &copied,
            fonts: arr(&input["extras"]["fonts"]),
            failures: &failures,
            verification: &verification,
            rebin: rewritten.rebin.as_ref(),
            status,
        };
        output.write(
            &output.path("TotalCollect-report.md"),
            package.report().as_bytes(),
            false,
        )?;
        output.write(
            &output.path(README_NAME),
            package.readme().as_bytes(),
            false,
        )?;
        let (path, log) = package.log();
        output.write(&output.path(&path), log.as_bytes(), false)?;
        if args.hash {
            output.write(
                &output.path("TotalCollect-manifest.sha256"),
                package.manifest().as_bytes(),
                false,
            )?;
        }
        println!("Collected project: {}", rewritten.output_project);
        if !failures.is_empty() {
            eprintln!(
                "{} collection failures. See TotalCollect-report.md.",
                failures.len()
            );
        }
        println!("{} · Package {status}", verification_summary(&verification));
        for problem in runlog::problem_lines(&verification) {
            eprintln!("{problem}");
        }
    }
    println!(
        "{}, {} warnings",
        runlog::totals_text(&plan.totals).join(", "),
        plan.warnings.len()
    );
    Ok(complete)
}

fn main() -> ExitCode {
    let values: Vec<_> = env::args().skip(1).collect();
    if values.is_empty() {
        help();
        println!("Press Enter to exit.");
        let _ = io::stdout().flush();
        let _ = io::stdin().read_line(&mut String::new());
        return ExitCode::SUCCESS;
    }
    if values == ["--help"] || values == ["-h"] {
        help();
        return ExitCode::SUCCESS;
    }
    let mut args = match arguments(&values) {
        Ok(args) => args,
        Err(error) => {
            eprintln!("{error}");
            return ExitCode::FAILURE;
        }
    };
    let projects = args.projects.clone();
    let batch = projects.len() > 1;
    let mut success = true;
    for project in projects {
        match collect_one(&mut args, &project, batch) {
            Ok(complete) => success &= complete,
            Err(error) => {
                eprintln!("{error}");
                success = false;
            }
        }
    }
    if success {
        ExitCode::SUCCESS
    } else {
        ExitCode::FAILURE
    }
}
