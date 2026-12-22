use crate::js::{sequence_range, stringify, trim};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;

#[derive(Clone, Copy)]
struct Chunk {
    id: [u8; 4],
    kind: Option<[u8; 4]>,
    offset: usize,
    start: usize,
    end: usize,
    next: usize,
}

fn chunk(bytes: &[u8], offset: usize, end: usize) -> Result<Chunk, String> {
    if end - offset < 8 {
        return Err(format!("Truncated AEP chunk header at {offset}"));
    }
    let id = bytes[offset..offset + 4].try_into().unwrap();
    let size = u32::from_be_bytes(bytes[offset + 4..offset + 8].try_into().unwrap()) as usize;
    let group = matches!(&id, b"LIST" | b"RIFX");
    let stop = offset + 8 + size;
    let next = stop + (size & 1);
    if next > end || (group && size < 4) {
        return Err(format!(
            "Invalid AEP chunk {} at {offset}",
            String::from_utf8_lossy(&id)
        ));
    }
    let kind = group.then(|| bytes[offset + 8..offset + 12].try_into().unwrap());
    Ok(Chunk {
        id,
        kind,
        offset,
        start: offset + 8 + 4 * usize::from(group),
        end: stop,
        next,
    })
}

struct Archive<'a> {
    bytes: &'a [u8],
    root: Chunk,
    top: Vec<Chunk>,
}

impl<'a> Archive<'a> {
    fn new(bytes: &'a [u8]) -> Result<Self, String> {
        if bytes.is_empty() {
            return Err("Expected RIFX Egg! AEP".into());
        }
        let root = chunk(bytes, 0, bytes.len())?;
        if root.id != *b"RIFX" || root.kind != Some(*b"Egg!") {
            return Err("Expected RIFX Egg! AEP".into());
        }
        let mut archive = Self {
            bytes,
            root,
            top: Vec::new(),
        };
        archive.top = archive.children(root).collect::<Result<_, _>>()?;
        Ok(archive)
    }
    fn children(&self, node: Chunk) -> impl Iterator<Item = Result<Chunk, String>> + 'a {
        let bytes = self.bytes;
        let mut at = node.start;
        std::iter::from_fn(move || {
            if at == node.end {
                return None;
            }
            let child = chunk(bytes, at, node.end);
            at = child.as_ref().map_or(node.end, |child| child.next);
            Some(child)
        })
    }
    fn text(&self, node: Chunk) -> String {
        let bytes = &self.bytes[node.start..node.end];
        let bytes = bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(bytes);
        String::from_utf8_lossy(bytes)
            .trim_end_matches('\0')
            .to_owned()
    }
    fn walk(&self, mut visit: impl FnMut(Chunk, Option<[u8; 4]>, bool)) {
        let mut pending: Vec<_> = self
            .top
            .iter()
            .copied()
            .map(|node| (node, None, false))
            .collect();
        while let Some((node, parent, text)) = pending.pop() {
            if node.kind == Some(*b"LRdr") {
                continue;
            }
            visit(node, parent, text);
            if node.kind.is_some() && node.kind != Some(*b"btdk") {
                for child in self.children(node).map_while(Result::ok) {
                    pending.push((child, node.kind, text || node.kind == Some(*b"btds")));
                }
            }
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Folder {
    pub name: String,
    pub children: Vec<Folder>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Counts {
    pub ascendcount_base: usize,
    pub ascendcount_target: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Footage {
    pub name: String,
    pub ae_folder_path: Vec<String>,
    pub fullpath: String,
    pub is_folder_target: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub platform: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_sequence: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub relative_hint: Option<Counts>,
}

#[derive(Debug, Serialize)]
pub struct Project {
    pub folders: Folder,
    pub footage: Vec<Footage>,
    pub warnings: Vec<String>,
    pub fonts: Vec<Value>,
    pub expressions: bool,
}

fn push_unique(list: &mut Vec<String>, value: String) {
    if !list.contains(&value) {
        list.push(value);
    }
}

type Visitor<'a> = dyn FnMut(Value, Chunk, &[Chunk], &Footage) + 'a;

struct Panel<'a, 'b> {
    archive: &'a Archive<'a>,
    footage: Vec<Footage>,
    warnings: Vec<String>,
    visit: &'b mut Visitor<'b>,
}

impl Panel<'_, '_> {
    fn folder(
        &mut self,
        folder: Chunk,
        name: String,
        path: &mut Vec<String>,
        ancestors: &mut Vec<Chunk>,
    ) -> Result<Folder, String> {
        let mut tree = Folder {
            name,
            children: Vec::new(),
        };
        ancestors.push(folder);
        for item in self.archive.children(folder) {
            let item = item?;
            if item.kind != Some(*b"Item") {
                continue;
            }
            let entries = self.archive.children(item).collect::<Result<Vec<_>, _>>()?;
            let name = entries
                .iter()
                .find(|entry| entry.id == *b"Utf8")
                .map(|entry| self.archive.text(*entry))
                .unwrap_or_default();
            ancestors.push(item);
            for pin in entries.iter().filter(|entry| entry.kind == Some(*b"Pin ")) {
                self.aliases(*pin, &name, path, ancestors)?;
            }
            if let Some(sub) = entries.iter().find(|entry| entry.kind == Some(*b"Sfdr")) {
                path.push(name.clone());
                tree.children
                    .push(self.folder(*sub, name, path, ancestors)?);
                path.pop();
            }
            ancestors.pop();
        }
        ancestors.pop();
        Ok(tree)
    }

    fn aliases(
        &mut self,
        group: Chunk,
        name: &str,
        path: &[String],
        ancestors: &mut Vec<Chunk>,
    ) -> Result<(), String> {
        ancestors.push(group);
        for child in self.archive.children(group) {
            let child = child?;
            if child.kind == Some(*b"LRdr") {
                continue;
            }
            if child.kind.is_some() {
                self.aliases(child, name, path, ancestors)?;
            } else if group.kind == Some(*b"Als2") && child.id == *b"alas" {
                let Ok(alias) = serde_json::from_str::<Value>(&self.archive.text(child)) else {
                    self.warnings
                        .push(format!("Invalid alas JSON at {}", child.start));
                    continue;
                };
                let Some(fullpath) = alias["fullpath"].as_str().filter(|s| !s.is_empty()) else {
                    self.warnings
                        .push(format!("Missing alas fullpath at {}", child.start));
                    continue;
                };
                let name = if name.is_empty() {
                    fullpath
                        .rsplit(['/', '\\'])
                        .find(|s| !s.is_empty())
                        .unwrap_or_default()
                } else {
                    name
                };
                let entry = Footage {
                    name: name.into(),
                    ae_folder_path: path.to_vec(),
                    fullpath: fullpath.into(),
                    is_folder_target: alias["target_is_folder"] == true,
                    platform: alias.get("platform").cloned(),
                    is_sequence: sequence_range(name).then_some(true),
                    relative_hint: serde_json::from_value(alias.clone()).ok(),
                };
                (self.visit)(alias, child, ancestors, &entry);
                self.footage.push(entry);
            }
        }
        ancestors.pop();
        Ok(())
    }
}

fn read_panel(archive: &Archive<'_>, visit: &mut Visitor<'_>) -> Result<Project, String> {
    let mut panel = Panel {
        archive,
        footage: Vec::new(),
        warnings: Vec::new(),
        visit,
    };
    let root = "Root".to_owned();
    let folders = if let Some(fold) = archive
        .top
        .iter()
        .find(|chunk| chunk.kind == Some(*b"Fold"))
    {
        panel.folder(*fold, root, &mut Vec::new(), &mut vec![archive.root])?
    } else {
        panel.warnings.push("No LIST:Fold Project panel".into());
        Folder {
            name: root,
            children: Vec::new(),
        }
    };
    Ok(Project {
        folders,
        footage: panel.footage,
        warnings: panel.warnings,
        fonts: Vec::new(),
        expressions: false,
    })
}

pub fn parse_aep(bytes: &[u8]) -> Result<Project, String> {
    let archive = Archive::new(bytes)?;
    let mut project = read_panel(&archive, &mut |_, _, _, _| {})?;
    let mut fonts = Vec::<(String, Value)>::new();
    let mut record = |name: &str, value| {
        if let Some(entry) = fonts.iter_mut().find(|entry| entry.0 == name) {
            entry.1 = value;
        } else {
            fonts.push((name.into(), value));
        }
    };
    archive.walk(|chunk, _, text| {
        if chunk.kind == Some(*b"btdk") && text {
            let payload = archive.text(chunk);
            for raw in payload.split("/99").skip(1) {
                let Some(raw) = raw.strip_prefix(|c: char| crate::js::space(c)) else { continue };
                let Some(raw) = raw.trim_start_matches(crate::js::space).strip_prefix("/CoolTypeFont") else { continue };
                let Some(raw) = raw.trim_start_matches(crate::js::space).strip_prefix("/0") else { continue };
                let Some(raw) = raw.trim_start_matches(crate::js::space).strip_prefix("<<") else { continue };
                let Some(raw) = raw.trim_start_matches(crate::js::space).strip_prefix("/0") else { continue };
                let Some(raw) = raw.trim_start_matches(crate::js::space).strip_prefix('(') else { continue };
                let Some((name, _)) = raw.split_once(')') else { continue };
                let name = name.trim_start_matches('\u{fffd}').replace('\0', "");
                if !name.is_empty() && name != "AdobeInvisFont" &&
                    name.bytes().all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
                {
                    record(&name, json!({"postScriptName":name,"evidence":"LIST:btds/LIST:btdk CoolTypeFont","offset":chunk.start}));
                }
            }
        } else if chunk.id == *b"fnam" && text {
            let raw = archive.text(chunk);
            let name = trim(raw.strip_prefix("Utf8")
                .map(|s| s.trim_start_matches(|c| c == '\0' || crate::js::space(c))).unwrap_or(&raw));
            if (2..=127).contains(&name.chars().count()) &&
                name.starts_with(char::is_alphanumeric) &&
                name.chars().all(|c| c.is_alphanumeric() || " ._-".contains(c))
            {
                record(name, json!({"name":name,"evidence":"LIST:btds/fnam","offset":chunk.start}));
            }
        } else if !project.expressions && chunk.kind.is_none() && chunk.id != *b"alas" {
            let bytes = &archive.bytes[chunk.start..chunk.end];
            if bytes.contains(&b'$') || bytes.contains(&b'"') || bytes.contains(&b'\'') {
                project.expressions = contains_expression(&archive.text(chunk));
            }
        }
    });
    project.fonts = fonts.into_iter().map(|(_, value)| value).collect();
    Ok(project)
}

fn contains_expression(text: &str) -> bool {
    for (at, character) in text.char_indices() {
        let suffix = &text[at + character.len_utf8()..];
        if character == '$' {
            if suffix
                .trim_start_matches(crate::js::space)
                .strip_prefix('.')
                .and_then(|s| {
                    s.trim_start_matches(crate::js::space)
                        .strip_prefix("evalFile")
                })
                .is_some_and(|s| !s.starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_'))
            {
                return true;
            }
        } else if matches!(character, '"' | '\'') {
            let prefix = if suffix
                .get(..6)
                .is_some_and(|s| s.eq_ignore_ascii_case("file:/"))
            {
                6
            } else if suffix.as_bytes().get(..3).is_some_and(|p| {
                p[0].is_ascii_alphabetic() && p[1] == b':' && matches!(p[2], b'/' | b'\\')
            }) {
                3
            } else if suffix.starts_with("\\\\") {
                2
            } else if suffix.starts_with('/') && !suffix.starts_with("//") {
                1
            } else {
                continue;
            };
            let next = &suffix[prefix..];
            if let Some(end) = next.find(['"', '\'', '\r', '\n', '\0']) {
                if end > 0 && matches!(next.as_bytes()[end], b'"' | b'\'') {
                    return true;
                }
            }
        }
    }
    false
}

pub fn ascend_counts(aep: &str, target: &str, folder: bool) -> Option<Counts> {
    let a: Vec<_> = aep.split(['/', '\\']).filter(|p| !p.is_empty()).collect();
    let b: Vec<_> = target
        .split(['/', '\\'])
        .filter(|p| !p.is_empty())
        .collect();
    let drive =
        |s: &&str| s.len() == 2 && s.as_bytes()[0].is_ascii_alphabetic() && s.ends_with(':');
    let fold = a.first().is_some_and(drive) || b.first().is_some_and(drive);
    let common = a
        .iter()
        .take(a.len().saturating_sub(1))
        .zip(&b)
        .take_while(|(a, b)| {
            if fold {
                a.to_lowercase() == b.to_lowercase()
            } else {
                a == b
            }
        })
        .count();
    (common > 0).then(|| Counts {
        ascendcount_base: a.len() - common,
        ascendcount_target: b.len() - common + usize::from(folder),
    })
}

pub struct Rewrite {
    pub bytes: Vec<u8>,
    pub linked: Vec<String>,
    pub warnings: Vec<String>,
}

pub fn rewrite_aep(
    bytes: &[u8],
    target: &str,
    mut resolve: impl FnMut(&str, &Footage) -> Option<String>,
) -> Result<Rewrite, String> {
    let archive = Archive::new(bytes)?;
    let mut sizes = BTreeMap::new();
    let mut edits = Vec::new();
    let mut linked = Vec::new();
    let project = read_panel(&archive, &mut |mut alias, node, ancestors, entry| {
        let Some(path) = resolve(&entry.fullpath, entry).filter(|s| !s.is_empty()) else {
            return;
        };
        let counts = ascend_counts(target, &path, entry.is_folder_target);
        let before = stringify(&alias);
        push_unique(&mut linked, path.clone());
        alias["fullpath"] = json!(path);
        if let Some(counts) = counts {
            if alias.get("ascendcount_base").is_some() {
                alias["ascendcount_base"] = json!(counts.ascendcount_base);
            }
            if alias.get("ascendcount_target").is_some() {
                alias["ascendcount_target"] = json!(counts.ascendcount_target);
            }
        }
        let json = stringify(&alias);
        if before == json {
            return;
        }
        let terminators = bytes[node.start..node.end]
            .iter()
            .rev()
            .take_while(|b| **b == 0)
            .count();
        let size = json.len() + terminators;
        let mut data = Vec::with_capacity(8 + size + (size & 1));
        data.extend_from_slice(b"alas");
        data.extend_from_slice(&(size as u32).to_be_bytes());
        data.extend_from_slice(json.as_bytes());
        data.resize(8 + size + (size & 1), 0);
        let delta = data.len() as i64 - (node.next - node.offset) as i64;
        for parent in ancestors {
            *sizes
                .entry(parent.offset)
                .or_insert((parent.end - parent.offset - 8) as i64) += delta;
        }
        edits.push((node.offset, node.next, data));
    })?;
    for (at, size) in sizes {
        let size = u32::try_from(size).map_err(|_| "AEP chunk exceeds the RIFX size limit")?;
        edits.push((at + 4, at + 8, size.to_be_bytes().to_vec()));
    }
    edits.sort_by_key(|edit| edit.0);
    let mut output = Vec::with_capacity(bytes.len());
    let mut cursor = 0;
    for (at, end, data) in edits {
        output.extend_from_slice(&bytes[cursor..at]);
        output.extend(data);
        cursor = end;
    }
    output.extend_from_slice(&bytes[cursor..]);
    Ok(Rewrite {
        bytes: output,
        linked,
        warnings: project.warnings,
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifiedFootage {
    pub fullpath: String,
    pub is_folder_target: bool,
}

pub fn verify_aep_structure(bytes: &[u8]) -> Result<(Vec<VerifiedFootage>, Vec<String>), String> {
    let archive = Archive::new(bytes)?;
    let trailer = String::from_utf8_lossy(&bytes[archive.root.end..]);
    if archive.root.next != archive.root.end || (!trailer.is_empty() && !valid_xmp(&trailer)) {
        return Err("AEP RIFX root size or XMP trailer is inconsistent".into());
    }
    let mut warnings = read_panel(&archive, &mut |_, _, _, _| {})?.warnings;
    warnings.retain(|warning| !warning.starts_with("No LIST:Fold"));
    let mut footage = Vec::new();
    archive.walk(|node, parent, _| {
        if node.id != *b"alas" || parent != Some(*b"Als2") {
            return;
        }
        match serde_json::from_str::<Value>(&archive.text(node)) {
            Ok(alias) => {
                if let Some(fullpath) = alias["fullpath"].as_str().filter(|s| !s.is_empty()) {
                    footage.push(VerifiedFootage {
                        fullpath: fullpath.into(),
                        is_folder_target: alias["target_is_folder"] == true,
                    });
                } else {
                    push_unique(
                        &mut warnings,
                        format!("Invalid footage alias at {} (Missing fullpath)", node.start),
                    );
                }
            }
            Err(error) => push_unique(
                &mut warnings,
                format!("Invalid footage alias at {} ({error})", node.start),
            ),
        }
    });
    Ok((footage, warnings))
}

fn valid_xmp(xmp: &str) -> bool {
    let Some((begin, rest)) = xmp.split_once("?>") else {
        return false;
    };
    let Some(begin) = begin.strip_prefix("<?xpacket") else {
        return false;
    };
    if !begin.starts_with(crate::js::space)
        || !trim(begin).starts_with("begin=")
        || begin.contains('?')
        || !trim(rest).starts_with('<')
    {
        return false;
    }
    let Some((_, end)) = rest.rsplit_once("<?xpacket") else {
        return false;
    };
    let end = trim(end);
    for suffix in ["end=\"r\"", "end=\"w\"", "end='r'", "end='w'"] {
        if let Some(rest) = end.strip_prefix(suffix) {
            if trim(rest) == "?>" {
                return true;
            }
        }
    }
    false
}
