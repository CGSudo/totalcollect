use crate::{hash, js, paths};
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap, HashSet};

const FIELDS: [&str; 3] = ["ActualMediaFilePath", "FilePath", "RelativePath"];
const STILL: &str = "avif bmp dpx exr gif heic jpg jpeg png tga tif tiff webp psd ai";
const AUDIO: &str = "aac aif aiff aifc flac m4a mp3 ogg opus wav wma";
const GRAPHICS_MEDIA: &str = "aep aepx ai avif bmp dpx exr gif jpg jpeg m4a mov mp3 mp4 mxf png psd svg tif tiff wav webm webp";

pub fn extension_in(path: &str, extensions: &str) -> bool {
    path.rsplit_once('.').is_some_and(|(_, ext)| {
        extensions
            .split(' ')
            .any(|candidate| ext.eq_ignore_ascii_case(candidate))
    })
}

fn cache_path(tag: &str) -> bool {
    ["ConformedAudioPath", "PeakFilePath", "PreviewFilePath"]
        .iter()
        .any(|p| tag.eq_ignore_ascii_case(p))
}

fn tag_ends(tag: &str, endings: &[&str]) -> bool {
    let tag = tag.to_ascii_lowercase();
    endings.iter().any(|suffix| tag.ends_with(suffix))
}

fn decode(text: &str) -> Result<String, String> {
    let mut out = String::with_capacity(text.len());
    let mut cursor = 0;
    while let Some(next) = text[cursor..].find('&') {
        let start = cursor + next;
        out.push_str(&text[cursor..start]);
        cursor = start + 1;
        let tail = &text[cursor..];
        let entity_end = tail.find([';', '&', '<', ' ', '\n', '\t', '\r']);
        let Some(end) = entity_end.filter(|&end| tail.as_bytes()[end] == b';') else {
            out.push('&');
            continue;
        };
        let entity = &tail[..end];
        let char = match entity {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            _ => {
                if let Some(number) = entity.strip_prefix('#') {
                    let (radix, digits) = match number.strip_prefix(['x', 'X']) {
                        Some(digits) => (16, digits),
                        None => (10, number),
                    };
                    if !digits.is_empty() && digits.chars().all(|digit| digit.is_digit(radix)) {
                        let code = u32::from_str_radix(digits, radix)
                            .map_err(|_| "Invalid XML character reference")?;
                        Some(char::from_u32(code).ok_or("Invalid XML character reference")?)
                    } else {
                        None
                    }
                } else {
                    None
                }
            }
        };
        if let Some(char) = char {
            out.push(char);
            cursor += end + 1;
        } else {
            out.push('&');
        }
    }
    out.push_str(&text[cursor..]);
    Ok(out)
}

fn encode(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

pub fn decode_relative_path(path: &str) -> String {
    path.replace("&amp;", "&")
}

pub fn file_path(path: &str) -> String {
    let Some(tail) = path
        .get(..5)
        .filter(|s| s.eq_ignore_ascii_case("file:"))
        .map(|_| &path[5..])
    else {
        return path.into();
    };
    let mut bytes = tail.bytes();
    let mut decoded = Vec::with_capacity(tail.len());
    while let Some(byte) = bytes.next() {
        if byte != b'%' {
            decoded.push(byte);
        } else {
            let n = bytes.next().and_then(|b| (b as char).to_digit(16));
            let m = bytes.next().and_then(|b| (b as char).to_digit(16));
            match (n, m) {
                (Some(n), Some(m)) => decoded.push((n * 16 + m) as u8),
                _ => return path.into(),
            }
        }
    }
    let Ok(decoded) = String::from_utf8(decoded) else {
        return path.into();
    };
    let stripped = decoded.trim_start_matches('/');
    let slash_count = decoded.len() - stripped.len();
    if (1..=3).contains(&slash_count)
        && stripped
            .as_bytes()
            .get(..3)
            .is_some_and(|p| p[0].is_ascii_alphabetic() && p[1..] == *b":/")
    {
        return stripped.into();
    }
    if let Some(tail) = decoded.strip_prefix("///") {
        return format!("/{tail}");
    }
    decoded
}

pub fn media_path_key(path: &str, owner: &str) -> String {
    paths::path_key(
        &file_path(path).replace('\\', "/"),
        &paths::parent_path(owner),
    )
}

fn absolute_media(path: &str) -> bool {
    paths::windows(path)
        || path.starts_with(['\\', '/'])
        || path
            .get(..5)
            .is_some_and(|s| s.eq_ignore_ascii_case("file:"))
}

fn name_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b"_:-.".contains(&b)
}

type Ref = Option<usize>;
type Attributes = Vec<(String, String)>;

#[derive(Default)]
struct Node {
    tag: String,
    attrs: Attributes,
    children: Vec<usize>,
    text: String,
    offset: usize,
    start: usize,
    end: Ref,
    after: usize,
}

struct Xml {
    nodes: Vec<Node>,
    project: usize,
    root: Ref,
    ids: HashMap<String, usize>,
    uids: HashMap<String, usize>,
}

impl Xml {
    fn read(xml: &str) -> Result<Self, String> {
        let mut nodes = vec![Node::default()];
        let mut stack = vec![0];
        let mut at = 0;
        let bytes = xml.as_bytes();
        while at < bytes.len() {
            let parent = *stack.last().unwrap();
            if bytes[at] != b'<' {
                let end = xml[at..].find('<').map_or(xml.len(), |end| at + end);
                if parent != 0 {
                    nodes[parent].text.push_str(&decode(&xml[at..end])?);
                }
                at = end;
                continue;
            }
            let suffix = &xml[at..];
            let invalid = || {
                format!(
                    "Unsupported Premiere XML at offset {}",
                    xml[..at].encode_utf16().count()
                )
            };
            let special = [("<!--", "-->"), ("<?", "?>"), ("<![CDATA[", "]]>")];
            if let Some((prefix, close)) = special
                .iter()
                .find(|(prefix, _)| suffix.starts_with(prefix))
            {
                let body = at + prefix.len();
                let end = body + xml[body..].find(close).ok_or_else(invalid)?;
                if *prefix == "<![CDATA[" {
                    nodes[parent].text.push_str(&xml[body..end]);
                }
                at = end + close.len();
                continue;
            }
            let closing = suffix.starts_with("</");
            let start = at + 1 + usize::from(closing);
            let len = bytes[start..].iter().take_while(|&&b| name_byte(b)).count();
            if len == 0 {
                return Err(invalid());
            }
            let mut end = start + len;
            let mut quote = None;
            while end < bytes.len() {
                let b = bytes[end];
                match quote {
                    Some(mark) if b == mark => quote = None,
                    None if matches!(b, b'"' | b'\'') => quote = Some(b),
                    None if b == b'>' => break,
                    None if b == b'<' => return Err(invalid()),
                    _ => {}
                }
                end += 1;
            }
            if end == bytes.len() {
                return Err(invalid());
            }
            if closing {
                if parent == 0 || nodes[parent].tag != js::trim(&xml[start..end]) {
                    return Err(format!(
                        "Mismatched Premiere XML close tag {}",
                        &xml[at..=end]
                    ));
                }
                nodes[parent].end = Some(at);
                nodes[parent].after = end + 1;
                stack.pop();
            } else {
                let tag = xml[start..start + len].into();
                let attrs = read_attributes(&xml[start + len..end])?;
                let index = nodes.len();
                nodes.push(Node {
                    tag,
                    attrs,
                    offset: at,
                    start: end + 1,
                    after: end + 1,
                    ..Default::default()
                });
                nodes[parent].children.push(index);
                if bytes[end - 1] != b'/' {
                    stack.push(index);
                }
            }
            at = end + 1;
        }
        if stack.len() != 1
            || nodes[0].children.len() != 1
            || nodes[nodes[0].children[0]].tag != "PremiereData"
        {
            return Err("Expected a complete PremiereData XML document".into());
        }
        let project = nodes[0].children[0];
        let mut dom = Self {
            nodes,
            project,
            root: None,
            ids: HashMap::new(),
            uids: HashMap::new(),
        };
        for &node in &dom.nodes[project].children {
            if let Some(id) = dom.attr(Some(node), "ObjectID").filter(|s| !s.is_empty()) {
                dom.ids.insert(id.into(), node);
            }
            if let Some(id) = dom.attr(Some(node), "ObjectUID").filter(|s| !s.is_empty()) {
                dom.uids.insert(id.into(), node);
            }
        }
        let metadata = dom.resolve(dom.child(Some(project), "Project"));
        dom.root = dom
            .resolve(dom.child(metadata, "RootProjectItem"))
            .or_else(|| dom.child(Some(project), "RootProjectItem"));
        Ok(dom)
    }

    fn tag(&self, node: Ref) -> &str {
        node.map_or("", |i| self.nodes[i].tag.as_str())
    }
    fn get(&self, node: Ref) -> &[usize] {
        node.map_or(&[], |i| self.nodes[i].children.as_slice())
    }
    fn child(&self, node: Ref, tag: &str) -> Ref {
        self.get(node)
            .iter()
            .copied()
            .find(|i| self.nodes[*i].tag == tag)
    }
    fn children(&self, node: Ref, tag: &str) -> &[usize] {
        self.get(self.child(node, tag))
    }
    fn attr(&self, node: Ref, name: &str) -> Option<&str> {
        self.nodes[node?]
            .attrs
            .iter()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.as_str())
    }
    fn text(&self, node: Ref) -> &str {
        node.map_or("", |i| js::trim(&self.nodes[i].text))
    }
    fn value(&self, node: Ref, tag: &str) -> Option<&str> {
        self.child(node, tag).map(|i| self.text(Some(i)))
    }
    fn flag(&self, node: Ref, tag: &str) -> bool {
        self.value(node, tag)
            .is_some_and(|s| s == "1" || s.eq_ignore_ascii_case("true"))
    }
    fn id(&self, node: Ref) -> Option<&str> {
        self.attr(node, "ObjectUID")
            .or_else(|| self.attr(node, "ObjectID"))
    }
    fn reference(&self, node: Ref) -> Option<&str> {
        self.attr(node, "ObjectURef")
            .or_else(|| self.attr(node, "ObjectRef"))
    }
    fn resolve(&self, node: Ref) -> Ref {
        if let Some(id) = self.attr(node, "ObjectURef").filter(|s| !s.is_empty()) {
            self.uids.get(id).copied()
        } else if let Some(id) = self.attr(node, "ObjectRef").filter(|s| !s.is_empty()) {
            self.ids.get(id).copied()
        } else {
            node
        }
    }
    fn linked(&self, node: Ref, tag: &str) -> Ref {
        self.resolve(self.child(node, tag))
    }
    fn container(&self, node: Ref) -> Ref {
        self.linked(node, "ProjectItemContainer")
    }
    fn properties(&self, node: Ref) -> Ref {
        self.child(self.child(node, "Node"), "Properties")
    }
    fn multicam(&self, node: Ref) -> bool {
        self.flag(self.properties(node), "Source.Monitor.Multicam.Enabled")
    }
    fn clip_source(&self, node: Ref) -> Ref {
        // A remixed music clip wraps an AudioClip, and plays a hidden sequence that holds the cut-up music.
        let inner = self.child(node, "AudioClip").or(node);
        self.linked(self.child(inner, "Clip").or(inner), "Source")
    }
    fn sequence_source(&self, node: Ref) -> Ref {
        self.linked(self.child(node, "SequenceSource").or(node), "Sequence")
    }
    fn media_source(&self, node: Ref) -> Ref {
        self.linked(self.child(node, "MediaSource").or(node), "Media")
    }
    fn breadth(&self, node: usize) -> Vec<usize> {
        let mut nodes = vec![node];
        let mut i = 0;
        while i < nodes.len() {
            nodes.extend_from_slice(self.get(Some(nodes[i])));
            i += 1;
        }
        nodes
    }
    fn media(&self, node: Ref) -> Media {
        let mut fields = Map::new();
        let mut selected = None;
        let mut relative = None;
        for field in FIELDS {
            let entries: Vec<_> = self
                .get(node)
                .iter()
                .filter(|&&i| self.nodes[i].tag == field)
                .map(|&i| self.text(Some(i)))
                .collect();
            for entry in &entries {
                let path = if field == "RelativePath" {
                    decode_relative_path(entry)
                } else {
                    (*entry).into()
                };
                if path.is_empty() || js::digits(&path) {
                    continue;
                }
                if absolute_media(&path) {
                    if selected.is_none() {
                        selected = Some(path);
                    }
                } else if relative.is_none() {
                    relative = Some(path);
                }
            }
            if !entries.is_empty() {
                fields.insert(field.into(), json!(entries));
            }
        }
        Media {
            media_path: selected.or(relative),
            path_fields: fields,
        }
    }
}

fn read_attributes(mut text: &str) -> Result<Attributes, String> {
    let mut attrs: Attributes = Vec::new();
    while let Some(start) = text.bytes().position(name_byte) {
        let len = text[start..].bytes().take_while(|&b| name_byte(b)).count();
        let name = &text[start..start + len];
        text = &text[start + len..];
        let tail = text.trim_start_matches(js::space);
        let Some(rest) = tail.strip_prefix('=') else {
            continue;
        };
        let rest = rest.trim_start_matches(js::space);
        let Some(quote) = rest.chars().next().filter(|&c| c == '\'' || c == '"') else {
            continue;
        };
        let Some(end) = rest[1..].find(quote) else {
            continue;
        };
        let value = decode(&rest[1..end + 1])?;
        if let Some((_, existing)) = attrs.iter_mut().find(|(key, _)| key == name) {
            *existing = value;
        } else {
            attrs.push((name.into(), value));
        }
        text = &rest[end + 2..];
    }
    attrs.sort_by_key(|(key, _)| js::index(key).unwrap_or(u32::MAX));
    Ok(attrs)
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Media {
    pub media_path: Option<String>,
    pub path_fields: Map<String, Value>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub id: Option<String>,
    pub name: String,
    pub bin_path: Vec<String>,
    pub kind: &'static str,
    pub media_path: Option<String>,
    pub is_sequence: bool,
    pub path_fields: Map<String, Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sequence_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    is_image_sequence: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    is_offline: Option<bool>,
    #[serde(rename = "isAEComp", skip_serializing_if = "Option::is_none")]
    is_ae_comp: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    aep_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    comp_name: Option<Option<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    proxy_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    proxy_path_fields: Option<Map<String, Value>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    additional_media: Vec<Media>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Extras {
    fonts: Vec<Value>,
    luts: Vec<Value>,
    mogrt: Vec<Value>,
    graphics_media: Vec<Value>,
    previews: Vec<Value>,
    scratch: Vec<Value>,
    unresolved: Vec<Value>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Sequence {
    pub id: String,
    pub name: String,
    pub main: bool,
    nested_in: Vec<String>,
    uses: Vec<Value>,
    tracks: Vec<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    multicam: Option<bool>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    bins: Value,
    pub items: Vec<Item>,
    timeline_items: Vec<Item>,
    pub sequences: Vec<Sequence>,
    extras: Extras,
    path_field_counts: Map<String, Value>,
    unassigned_media: Vec<Value>,
    warnings: Vec<String>,
}

fn object_with(primary: Value, rest: &Value, final_fields: Value) -> Value {
    let mut object = match primary {
        Value::Object(map) => map,
        _ => Map::new(),
    };
    if let Some(rest) = rest.as_object() {
        object.extend(rest.clone());
    }
    if let Value::Object(last) = final_fields {
        object.extend(last);
    }
    Value::Object(object)
}

struct Parse<'a> {
    xml: &'a Xml,
    extras: Extras,
    claimed: HashSet<usize>,
    recognized: HashSet<usize>,
    binary: HashMap<&'a str, &'a str>,
    items: Vec<Item>,
    by_master: HashMap<usize, Vec<usize>>,
    by_media: HashMap<usize, Vec<usize>>,
    by_sequence: HashMap<usize, Vec<usize>>,
    graph: Vec<Sequence>,
    graph_indices: HashMap<usize, usize>,
    sequence_ids: HashMap<String, usize>,
    warnings: Vec<String>,
}

impl Parse<'_> {
    fn describe(
        &mut self,
        id: Option<String>,
        name: String,
        bin_path: Vec<String>,
        master: Ref,
        clips: &[usize],
        sequence: Ref,
        node: Ref,
    ) -> (Item, Vec<usize>) {
        let xml = self.xml;
        let sources: Vec<_> = clips
            .iter()
            .filter_map(|&clip| xml.clip_source(Some(clip)))
            .collect();
        let mut media = Vec::new();
        for &source in &sources {
            if let Some(i) = xml.media_source(Some(source)) {
                if !media.contains(&i) {
                    media.push(i);
                }
            }
        }
        let mut proxies = Vec::new();
        for &source in &sources {
            let content = xml.child(
                xml.child(Some(source), "MediaSource").or(Some(source)),
                "Content",
            );
            if let Some(i) = xml.linked(content, "ProxyMedia") {
                if !proxies.contains(&i) {
                    proxies.push(i);
                }
            }
        }
        for &i in &media {
            if xml.flag(Some(i), "IsProxy") && !proxies.contains(&i) {
                proxies.push(i);
            }
        }
        self.claimed.extend(media.iter().chain(&proxies).copied());
        let primary: Vec<_> = media.into_iter().filter(|i| !proxies.contains(i)).collect();
        let described: Vec<_> = primary.iter().map(|&i| xml.media(Some(i))).collect();
        let source_index = described
            .iter()
            .position(|entry| entry.media_path.is_some())
            .unwrap_or(0);
        let source = primary.get(source_index).copied();
        let description = described.get(source_index).cloned().unwrap_or_default();
        let path = description.media_path.as_deref().unwrap_or_default();
        let title = xml.value(source, "Title").unwrap_or(&name);
        let is_sequence = sequence.is_some() || xml.tag(node) == "SequenceProjectItem";
        let merged = xml.flag(xml.properties(sequence), "BE.Sequence.IsMergedClip");
        let multicam = xml.multicam(master) || xml.multicam(sequence);
        if multicam {
            if let Some(i) = sequence.and_then(|i| self.graph_indices.get(&i)) {
                self.graph[*i].multicam = Some(true);
            }
        }
        let is_ae = extension_in(path, "aep aepx");
        let still = extension_in(path, STILL);
        let image_sequence = xml.flag(source, "IsImageSequence")
            || xml.flag(source, "ImageSequence")
            || (still
                && !xml.flag(source, "Infinite")
                && [title, &name, path].into_iter().any(js::sequence_range));
        let offline = primary.iter().any(|&i| {
            xml.child(Some(i), "OfflineReason").is_some() || xml.flag(Some(i), "IsOffline")
        });
        let kind = if xml.flag(master, "IsAdjustmentLayer")
            || clips.iter().any(|&i| xml.flag(Some(i), "AdjustmentLayer"))
        {
            "adjustment-layer"
        } else if extension_in(path, "mogrt aegraphic") {
            "mogrt"
        } else if merged {
            "merged"
        } else if multicam {
            "multicam"
        } else if is_sequence {
            "sequence-main"
        } else if is_ae {
            "ae-comp"
        } else if image_sequence || still {
            "still"
        } else if !path.is_empty()
            && xml.child(source, "VideoStream").is_none()
            && (xml.child(source, "AudioStream").is_some() || extension_in(path, AUDIO))
        {
            "audio"
        } else if !path.is_empty() && !extension_in(path, "cube look") {
            "video"
        } else {
            "other"
        };
        let comp_name = is_ae.then(|| {
            xml.value(source, "CompName")
                .map(str::to_owned)
                .or_else(|| {
                    let suffix =
                        format!("/{}", path.rsplit(['/', '\\']).next().unwrap_or_default());
                    if title.to_lowercase().ends_with(&suffix.to_lowercase()) {
                        title
                            .get(..title.len().saturating_sub(suffix.len()))
                            .map(str::to_owned)
                    } else {
                        None
                    }
                })
        });
        let proxy = proxies
            .into_iter()
            .map(|i| xml.media(Some(i)))
            .find(|entry| entry.media_path.is_some());
        if extension_in(path, "mogrt") {
            self.extras
                .mogrt
                .push(json!({"path":path, "itemId":id, "evidence":"Media/FilePath"}));
        }
        if extension_in(path, "cube look") {
            self.extras
                .luts
                .push(json!({"path":path, "itemId":id, "evidence":"Media/FilePath"}));
        }
        let additional_media = described
            .into_iter()
            .enumerate()
            .filter_map(|(i, entry)| {
                (i != source_index
                    && entry.media_path.is_some()
                    && entry.media_path != description.media_path)
                    .then_some(entry)
            })
            .collect();
        let result = Item {
            id,
            name,
            bin_path,
            kind,
            is_sequence,
            sequence_id: xml.id(sequence).map(str::to_owned),
            is_image_sequence: image_sequence.then_some(true),
            is_offline: offline.then_some(true),
            is_ae_comp: is_ae.then_some(true),
            aep_path: is_ae.then(|| path.to_owned()),
            comp_name,
            proxy_path: proxy.as_ref().and_then(|p| p.media_path.clone()),
            proxy_path_fields: proxy.map(|p| p.path_fields),
            additional_media,
            media_path: description.media_path,
            path_fields: description.path_fields,
        };
        (result, primary)
    }

    fn visit(
        &mut self,
        node: usize,
        bin_path: &[String],
        ancestors: &mut HashSet<usize>,
    ) -> Option<Value> {
        let xml = self.xml;
        let item = xml.child(Some(node), "ProjectItem");
        let name = xml
            .value(item, "Name")
            .or_else(|| xml.value(Some(node), "Name"))
            .unwrap_or_default();
        let id = xml
            .id(Some(node))
            .or_else(|| xml.value(xml.child(item, "Node"), "ID"))
            .map(str::to_owned);
        if matches!(xml.tag(Some(node)), "BinProjectItem" | "RootProjectItem") {
            let mut children = Vec::new();
            if ancestors.insert(node) {
                let mut path = bin_path.to_vec();
                if Some(node) != xml.root {
                    path.push(name.into());
                }
                for &entry in xml.children(xml.container(Some(node)), "Items") {
                    if let Some(target) = xml.resolve(Some(entry)) {
                        if let Some(child) = self.visit(target, &path, ancestors) {
                            children.push(child);
                        }
                    } else {
                        self.warnings.push(format!(
                            "Unresolved project item {}",
                            xml.reference(Some(entry)).unwrap_or("undefined")
                        ));
                    }
                }
                ancestors.remove(&node);
            } else {
                self.warnings.push(format!(
                    "Cyclic bin reference {}",
                    id.as_deref().unwrap_or("null")
                ));
            }
            return Some(json!({"id":id,"name":name,"children":children}));
        }
        let master = xml.linked(Some(node), "MasterClip");
        let clips: Vec<_> = xml
            .children(master, "Clips")
            .iter()
            .filter_map(|&i| xml.resolve(Some(i)))
            .collect();
        let seq = xml.linked(Some(node), "Sequence").or_else(|| {
            clips
                .iter()
                .find_map(|&clip| xml.sequence_source(xml.clip_source(Some(clip))))
        });
        let (mut item, primary) = self.describe(
            id.clone(),
            name.into(),
            bin_path.to_vec(),
            master,
            &clips,
            seq,
            Some(node),
        );
        let i = self.items.len();
        if let Some(master) = master {
            self.by_master.entry(master).or_default().push(i);
        }
        if let Some(seq) = seq {
            self.by_sequence.entry(seq).or_default().push(i);
        }
        for media in primary {
            self.by_media.entry(media).or_default().push(i);
        }
        if let Some(kind) =
            self.scan_extras(master, &json!({"itemId":id}), item.media_path.as_deref())
        {
            apply_graphic(&mut item, kind);
        }
        self.items.push(item);
        None
    }
}

fn apply_graphic(item: &mut Item, kind: &'static str) {
    if item.kind != "adjustment-layer" && (kind == "mogrt" || item.kind == "other") {
        item.kind = kind;
    }
}

fn includes_any(s: &str, needles: &[&str]) -> bool {
    needles.iter().any(|needle| s.contains(needle))
}

fn font_field(key: &str) -> Option<&'static str> {
    let key = key.to_ascii_lowercase();
    match key.as_str() {
        "mfontname" => Some("postScriptName"),
        "fontname" => Some("name"),
        _ => {
            let name = key.strip_prefix('m').unwrap_or(&key);
            if matches!(name, "fontfamily" | "fontfamilyname") {
                return Some("family");
            }
            if matches!(name, "fontstyle" | "fontstylename") {
                return Some("style");
            }
            let name = name.strip_prefix("font").unwrap_or(name);
            matches!(name, "postscriptname" | "postscriptfontname").then_some("postScriptName")
        }
    }
}

fn json_payload(raw: &str, encoded: bool) -> Option<Value> {
    if !encoded {
        return serde_json::from_str(raw).ok();
    }
    let bytes = js::base64(raw)?;
    for header in [8, 4, 0] {
        if bytes.get(header) == Some(&b'{') {
            let text = if bytes.get(header + 1) == Some(&0) {
                js::utf16le(&bytes[header..])
            } else {
                String::from_utf8_lossy(&bytes[header..]).into_owned()
            };
            return serde_json::from_str(text.trim_end_matches('\0')).ok();
        }
    }
    None
}

fn lut_paths(s: &str) -> Vec<&str> {
    let lower = s.to_ascii_lowercase();
    let mut paths = Vec::new();
    let mut cursor = 0;
    while cursor < s.len() {
        let mut start = None;
        for (relative, byte) in lower.as_bytes()[cursor..].iter().copied().enumerate() {
            let at = cursor + relative;
            let rest = &lower.as_bytes()[at..];
            let drive = byte.is_ascii_alphabetic()
                && rest.get(1) == Some(&b':')
                && rest.get(2).is_some_and(|b| matches!(b, b'/' | b'\\'));
            let unc = rest.starts_with(b"\\\\");
            if drive || unc || byte == b'/' {
                start = Some((
                    at,
                    at + if drive {
                        3
                    } else if unc {
                        2
                    } else {
                        1
                    },
                ));
                break;
            }
        }
        let Some((at, body)) = start else { break };
        let end = body
            + lower.as_bytes()[body..]
                .iter()
                .position(|b| *b <= 31 || *b == 127 || b"\"<>|,".contains(b))
                .unwrap_or(lower.len() - body);
        let found = lower[body..end].match_indices('.').find_map(|(offset, _)| {
            let i = body + offset;
            let candidate = &lower[i..end];
            (candidate.starts_with(".cube") || candidate.starts_with(".look"))
                .then_some(i + 5)
                .filter(|&j| {
                    !lower
                        .as_bytes()
                        .get(j)
                        .is_some_and(|b| b.is_ascii_alphanumeric() || *b == b'_')
                })
        });
        if let Some(end) = found {
            paths.push(&s[at..end]);
            cursor = end;
        } else {
            cursor = end.max(body);
        }
    }
    paths
}

struct Scan<'a> {
    owner: &'a Value,
    template: bool,
    template_path: bool,
    graphic: bool,
}

impl Scan<'_> {
    fn record(
        &mut self,
        extras: &mut Extras,
        path: &str,
        evidence: &str,
        graphics: bool,
        lumetri: bool,
        role: Option<&str>,
    ) {
        let mut value = object_with(
            json!({"path":path}),
            self.owner,
            json!({"evidence":evidence}),
        );
        if extension_in(path, "mogrt") {
            self.template = true;
            self.template_path = true;
            extras.mogrt.push(value);
        } else if lumetri && extension_in(path, "cube look") {
            if let Some(role) = role {
                value["role"] = json!(role);
            }
            extras.luts.push(value);
        } else if graphics && extension_in(path, GRAPHICS_MEDIA) {
            extras.graphics_media.push(value);
        }
    }

    fn font(&self, extras: &mut Extras, font: Map<String, Value>, evidence: &str) {
        if ["name", "family", "postScriptName"].iter().any(|&key| {
            font.get(key)
                .and_then(Value::as_str)
                .is_some_and(|s| !s.is_empty())
        }) {
            extras.fonts.push(object_with(
                Value::Object(font),
                self.owner,
                json!({"evidence":evidence}),
            ));
        }
    }

    fn payload(
        &mut self,
        extras: &mut Extras,
        data: &Value,
        evidence: &str,
        graphics: bool,
        lumetri: bool,
        role: Option<&str>,
    ) {
        let mut pending = vec![data];
        while let Some(entry) = pending.pop() {
            if let Some(path) = entry.as_str() {
                self.record(extras, path, evidence, graphics, lumetri, role);
            }
            if let Some(array) = entry.as_array() {
                pending.extend(array);
            }
            let Some(object) = entry.as_object() else {
                continue;
            };
            let mut font = Map::new();
            let mut runs = Vec::<(&Value, Map<String, Value>)>::new();
            let mut keys: Vec<_> = object.keys().collect();
            keys.sort_by_key(|key| js::index(key).unwrap_or(u32::MAX));
            for key in keys {
                let entry = &object[key];
                if let (Some(field), Some(name)) = (font_field(key), entry.as_str()) {
                    font.insert(field.into(), json!(name));
                } else if let (Some(field), Some(params)) =
                    (font_field(key), entry["mParamValues"].as_array())
                {
                    for pair in params {
                        if let Some(name) = pair[1].as_str() {
                            let id = &pair[0];
                            let index =
                                runs.iter()
                                    .position(|(run, _)| *run == id)
                                    .unwrap_or_else(|| {
                                        runs.push((id, Map::new()));
                                        runs.len() - 1
                                    });
                            runs[index].1.insert(field.into(), json!(name));
                        }
                    }
                } else if entry.is_object()
                    || entry.is_array()
                    || includes_any(
                        &key.to_ascii_lowercase(),
                        &["path", "file", "media", "lut", "look"],
                    )
                {
                    pending.push(entry);
                }
            }
            for (key, field) in [
                ("fontEditValue", "postScriptName"),
                ("fontFamilyEditValue", "family"),
                ("fontStyleEditValue", "style"),
            ] {
                if let Some(value) = entry[key].as_str() {
                    font.insert(field.into(), json!(value));
                }
            }
            self.font(extras, font, evidence);
            for (_, font) in runs {
                self.font(extras, font, evidence);
            }
        }
    }
}

impl Parse<'_> {
    fn scan_extras(
        &mut self,
        node: Ref,
        owner: &Value,
        media: Option<&str>,
    ) -> Option<&'static str> {
        let xml = self.xml;
        let root = node?;
        let mut seen = HashSet::new();
        let mut pending = vec![(root, String::new(), false, false, None)];
        let mut scan = Scan {
            owner,
            template: false,
            template_path: false,
            graphic: false,
        };
        while let Some((i, trail, parent_graphics, parent_lumetri, parent_role)) = pending.pop() {
            if !seen.insert(i) {
                continue;
            }
            let current = Some(i);
            let tag = xml.tag(current);
            let lower = tag.to_ascii_lowercase();
            let match_name = xml.value(current, "MatchName").unwrap_or_default();
            let template = includes_any(
                &lower,
                &[
                    "mogrt",
                    "motiongraphicstemplate",
                    "aegraphic",
                    "blueprintvideocomponentchain",
                    "mgtclip",
                    "mgtmedia",
                    "mgtproperties",
                ],
            ) || match_name == "AE.ADBE Capsule";
            let graphics = parent_graphics
                || template
                || includes_any(
                    &lower,
                    &["essentialgraphics", "graphicsmedia", "graphicandtype"],
                )
                || match_name.eq_ignore_ascii_case("AE.ADBE Text")
                || match_name.eq_ignore_ascii_case("AE.ADBE Shape");
            let lumetri = parent_lumetri
                || lower.contains("lumetri")
                || match_name.to_ascii_lowercase().contains("lumetri");
            let label = format!("{tag} {}", xml.value(current, "Name").unwrap_or_default())
                .to_ascii_lowercase();
            let with_suffix = |prefix, suffix| {
                label.match_indices(prefix).any(|(at, part)| {
                    label[at + part.len()..]
                        .trim_start_matches(|c| js::space(c) || c == '.' || c == '_')
                        .starts_with(suffix)
                })
            };
            let role = if with_suffix("input", "lut") {
                Some("input")
            } else if with_suffix("creative", "look") {
                Some("creative")
            } else {
                parent_role
            };
            let evidence = if trail.is_empty() {
                tag.into()
            } else {
                format!("{trail}/{tag}")
            };
            scan.template |= template;
            scan.graphic |= graphics;
            let raw = xml.text(current);
            let raw = if raw.is_empty() {
                js::trim(
                    xml.attr(current, "BinaryHash")
                        .and_then(|hash| self.binary.get(hash).copied())
                        .unwrap_or_default(),
                )
            } else {
                raw
            };
            let encoding = xml.attr(current, "Encoding");
            if !raw.is_empty() && xml.get(current).is_empty() {
                if tag_ends(tag, &["path", "filename", "look", "lut", "value"]) || template {
                    scan.record(&mut self.extras, raw, &evidence, graphics, lumetri, role);
                }
                if lumetri && includes_any(tag, &["Keyframe", "Value", "PrivateData"]) {
                    if encoding == Some("base64") {
                        if let Some(bytes) = js::base64(raw) {
                            for text in [
                                String::from_utf8_lossy(&bytes).into_owned(),
                                js::utf16le(&bytes),
                                js::utf16le(bytes.get(1..).unwrap_or_default()),
                            ] {
                                for path in lut_paths(&text) {
                                    scan.record(
                                        &mut self.extras,
                                        path,
                                        &evidence,
                                        false,
                                        true,
                                        role,
                                    );
                                }
                            }
                        }
                    } else {
                        for path in lut_paths(raw) {
                            scan.record(&mut self.extras, path, &evidence, false, true, role);
                        }
                    }
                }
                if raw.starts_with(['{', '['])
                    || (encoding == Some("base64")
                        && includes_any(&lower, &["keyframe", "text", "privatedata", "value"]))
                {
                    if let Some(payload) = json_payload(
                        raw,
                        encoding.is_some_and(|s| s.eq_ignore_ascii_case("base64")),
                    ) {
                        scan.payload(
                            &mut self.extras,
                            &payload,
                            &evidence,
                            graphics,
                            lumetri,
                            role,
                        );
                    }
                }
                if tag == "FormattedTextData" && encoding == Some("base64") {
                    let Some(bytes) = js::base64(raw) else {
                        continue;
                    };
                    for offset in (8..bytes.len().saturating_sub(4)).step_by(4) {
                        let len = u32::from_le_bytes(bytes[offset..offset + 4].try_into().unwrap())
                            as usize;
                        if !(4..=127).contains(&len) || bytes.get(offset + 4 + len) != Some(&0) {
                            continue;
                        }
                        let name = &bytes[offset + 4..offset + 4 + len];
                        if name[0].is_ascii_alphabetic()
                            && name
                                .iter()
                                .position(|b| *b == b'-')
                                .is_some_and(|i| i + 1 < name.len())
                            && name
                                .iter()
                                .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(b))
                        {
                            self.extras.fonts.push(object_with(
                                json!({"postScriptName":String::from_utf8_lossy(name)}),
                                owner,
                                json!({"evidence":evidence}),
                            ));
                        }
                    }
                }
            }
            let font = xml
                .get(current)
                .iter()
                .filter_map(|&i| {
                    let name = xml.text(Some(i));
                    font_field(xml.tag(Some(i)))
                        .filter(|_| !name.is_empty())
                        .map(|field| (field.into(), json!(name)))
                })
                .collect();
            scan.font(&mut self.extras, font, &evidence);
            for &entry in xml.get(current) {
                let node = Some(entry);
                let tag = xml.tag(node);
                if tag.contains("Transition") {
                    continue;
                }
                if xml.reference(node).is_none()
                    || matches!(
                        tag,
                        "Component" | "Components" | "Param" | "BlockVectorItem"
                    )
                    || includes_any(
                        tag,
                        &[
                            "Mogrt",
                            "GraphicsMedia",
                            "MotionGraphicsTemplate",
                            "EssentialGraphics",
                            "BlueprintVideoComponentChain",
                        ],
                    )
                    || (graphics && matches!(tag, "Media" | "Source" | "ReplacementMedia"))
                {
                    if let Some(target) = xml.resolve(node) {
                        pending.push((target, evidence.clone(), graphics, lumetri, role));
                    }
                }
            }
            self.recognized.insert(i);
        }
        if scan.template
            && !scan.template_path
            && !media.is_some_and(|path| extension_in(path, "mogrt"))
        {
            self.extras.unresolved.push(object_with(json!({"kind":"mogrt"}), owner,
                json!({"evidence":xml.tag(node),"reason":"Template marker with no source .mogrt path"})));
        }
        if scan.template {
            Some("mogrt")
        } else if scan.graphic {
            Some("graphics")
        } else {
            None
        }
    }

    fn audio_muted(&self, track: Ref) -> bool {
        let xml = self.xml;
        let chain = xml.linked(xml.child(track, "ComponentOwner"), "Components");
        for &entry in xml.children(xml.child(chain, "ComponentChain"), "Components") {
            let component = xml.child(
                xml.child(xml.resolve(Some(entry)), "AudioComponent"),
                "Component",
            );
            for &param_ref in xml.children(component, "Params") {
                let param = xml.resolve(Some(param_ref));
                if xml.value(param, "Name") != Some("Mute") {
                    continue;
                }
                let enabled = xml
                    .value(param, "StartKeyframe")
                    .and_then(|s| s.split(',').nth(1))
                    .or_else(|| xml.value(param, "CurrentValue"));
                if enabled.is_some_and(|s| s == "1" || s.eq_ignore_ascii_case("true")) {
                    return true;
                }
            }
        }
        false
    }

    fn sequence(&mut self, i: usize, node: usize) {
        let xml = self.xml;
        let sequence = Some(node);
        let sequence_id = self.graph[i].id.clone();
        if self.graph[i].name.is_empty() {
            if let Some(&j) = self
                .by_sequence
                .get(&node)
                .and_then(|entries| entries.first())
            {
                self.graph[i].name = self.items[j].name.clone();
            }
        }
        let sequence_owner = json!({"sequenceId":sequence_id});
        self.scan_extras(xml.child(sequence, "ComponentOwner"), &sequence_owner, None);
        for &group_ref in xml.children(sequence, "TrackGroups") {
            let group = xml.resolve(xml.child(Some(group_ref), "Second").or(Some(group_ref)));
            let track_type = match xml.tag(group) {
                "VideoTrackGroup" => "video",
                "AudioTrackGroup" => "audio",
                "DataTrackGroup" => "data",
                _ => {
                    if group.is_none() {
                        self.warnings
                            .push(format!("Unresolved track group in sequence {sequence_id}"));
                    }
                    continue;
                }
            };
            self.scan_extras(xml.child(group, "ComponentOwner"), &sequence_owner, None);
            for (index, &track_ref) in xml
                .children(xml.child(group, "TrackGroup").or(group), "Tracks")
                .iter()
                .enumerate()
            {
                let track = xml.resolve(Some(track_ref));
                let container = xml.child(track, "DataClipTrack").or(track);
                let clip_track = xml.child(container, "ClipTrack").or(container);
                let state = xml.child(clip_track, "Track").or(clip_track);
                let track_index = xml
                    .attr(Some(track_ref), "Index")
                    .or_else(|| xml.value(state, "Index"))
                    .map(|s| {
                        if js::trim(s).is_empty() {
                            0.0
                        } else {
                            js::trim(s).parse().unwrap_or(f64::NAN)
                        }
                    })
                    .unwrap_or(index as f64);
                let audio_track = xml.child(track, "AudioTrack");
                let muted = xml.flag(state, "IsMuted")
                    || xml.flag(audio_track, "IsMuted")
                    || xml.flag(audio_track, "MutedBySolo")
                    || self.audio_muted(audio_track);
                let locked = xml.flag(state, "IsLocked");
                if track.is_none() {
                    self.warnings
                        .push(format!("Unresolved track in sequence {sequence_id}"));
                }
                let owner = json!({"sequenceId":sequence_id,"trackType":track_type,"trackIndex":track_index});
                let mut track_value = json!({"trackType":track_type,"trackIndex":track_index,"muted":muted,"locked":locked});
                if let Some(id) = xml.id(track) {
                    track_value = object_with(json!({"id":id}), &track_value, Value::Null);
                }
                self.graph[i].tracks.push(track_value);
                self.scan_extras(xml.child(track, "ComponentOwner"), &owner, None);
                self.scan_extras(xml.child(audio_track, "ComponentOwner"), &owner, None);
                for (position, &item_ref) in xml
                    .children(xml.child(clip_track, "ClipItems"), "TrackItems")
                    .iter()
                    .enumerate()
                {
                    let Some(track_item) = xml.resolve(Some(item_ref)) else {
                        self.warnings
                            .push(format!("Unresolved track item in sequence {sequence_id}"));
                        continue;
                    };
                    if xml.tag(Some(track_item)).contains("Transition") {
                        continue;
                    }
                    let clip_item = xml
                        .child(
                            xml.child(Some(track_item), "DataClipTrackItem")
                                .or(Some(track_item)),
                            "ClipTrackItem",
                        )
                        .or(Some(track_item));
                    let sub = xml.linked(clip_item, "SubClip");
                    let clip = xml.linked(sub, "Clip");
                    let master = xml.linked(sub, "MasterClip");
                    let source = xml.clip_source(clip);
                    let media = xml.media_source(source);
                    let found = master
                        .and_then(|k| self.by_master.get(&k))
                        .or_else(|| media.and_then(|k| self.by_media.get(&k)));
                    let nested = xml.sequence_source(source).or_else(|| {
                        let item = &self.items[*found?.first()?];
                        self.sequence_ids.get(item.sequence_id.as_ref()?).copied()
                    });
                    let nested_index = nested
                        .and_then(|node| self.graph_indices.get(&node))
                        .copied();
                    let mut matches = found
                        .or_else(|| nested.and_then(|k| self.by_sequence.get(&k)))
                        .cloned()
                        .unwrap_or_default();
                    if let Some(j) = nested_index.filter(|&j| j != i) {
                        if !self.graph[j].nested_in.contains(&sequence_id) {
                            self.graph[j].main = false;
                            self.graph[j].nested_in.push(sequence_id.clone());
                        }
                    }
                    let track_item_id =
                        xml.id(Some(track_item))
                            .map(str::to_owned)
                            .unwrap_or_else(|| {
                                format!("{sequence_id}:{track_type}:{track_index}:{position}")
                            });
                    let reference = object_with(
                        owner.clone(),
                        &Value::Null,
                        json!({"trackItemId":track_item_id}),
                    );
                    let graphics = self.scan_extras(Some(track_item), &reference, None);
                    if matches.is_empty() || media.is_some_and(|id| !self.claimed.contains(&id)) {
                        let name = xml
                            .value(sub, "Name")
                            .or_else(|| xml.value(master, "Name"))
                            .unwrap_or_default();
                        let (item, _) = self.describe(
                            Some(format!("timeline:{track_item_id}")),
                            name.into(),
                            Vec::new(),
                            master,
                            clip.as_slice(),
                            nested,
                            None,
                        );
                        matches = vec![self.items.len()];
                        self.items.push(item);
                        if sub.is_none() && graphics.is_none() {
                            self.warnings
                                .push(format!("Track item without a SubClip: {track_item_id}"));
                        }
                    }
                    for &j in &matches {
                        if xml.flag(clip, "AdjustmentLayer") {
                            self.items[j].kind = "adjustment-layer";
                        } else if let Some(kind) = graphics {
                            apply_graphic(&mut self.items[j], kind);
                        }
                    }
                    let track_state = xml.child(clip_item, "TrackItem");
                    let disabled = [clip_item, track_state].into_iter().any(|node| {
                        ["IsMuted", "Disabled", "IsDisabled"]
                            .iter()
                            .any(|tag| xml.flag(node, tag))
                            || xml
                                .value(node, "Enabled")
                                .or_else(|| xml.value(node, "IsEnabled"))
                                .is_some_and(|s| s == "0" || s.eq_ignore_ascii_case("false"))
                    });
                    let mut usage = json!({"itemId":self.items[matches[0]].id,"trackType":track_type,
                        "trackIndex":track_index,"trackItemId":track_item_id,"muted":muted,"locked":locked,"disabled":disabled});
                    if let Some(id) = xml.id(master) {
                        usage["masterClipId"] = json!(id);
                    }
                    if let Some(id) = xml.id(media) {
                        usage["mediaId"] = json!(id);
                    }
                    if let Some(j) = nested_index {
                        usage["sequenceId"] = json!(self.graph[j].id);
                        let selected = xml
                            .value(clip_item, "MulticamAngle")
                            .or_else(|| xml.value(clip, "MulticamAngle"));
                        if self.graph[j].multicam == Some(true) && track_type == "video" {
                            if let Some(angle) = selected
                                .filter(|s| js::digits(s))
                                .and_then(|s| s.parse::<u64>().ok())
                            {
                                usage["angle"] = json!(angle);
                            }
                        }
                    }
                    self.graph[i].uses.push(usage);
                }
            }
        }
    }
}

fn parse_project(xml: &Xml) -> Result<Project, String> {
    let root = xml.root.ok_or("Premiere project has no RootProjectItem")?;
    let objects = xml.breadth(xml.project);
    let binary = objects
        .iter()
        .filter_map(|&i| {
            let text = &xml.nodes[i].text;
            xml.attr(Some(i), "BinaryHash")
                .filter(|s| !s.is_empty() && !js::trim(text).is_empty())
                .map(|hash| (hash, text.as_str()))
        })
        .collect();
    let seq_nodes: Vec<_> = xml
        .get(Some(xml.project))
        .iter()
        .copied()
        .filter(|&i| {
            xml.tag(Some(i)) == "Sequence" && xml.id(Some(i)).is_some_and(|id| !id.is_empty())
        })
        .collect();
    let graph: Vec<_> = seq_nodes
        .iter()
        .map(|&i| Sequence {
            id: xml.id(Some(i)).unwrap().into(),
            name: xml.value(Some(i), "Name").unwrap_or_default().into(),
            main: true,
            nested_in: Vec::new(),
            uses: Vec::new(),
            tracks: Vec::new(),
            multicam: xml.multicam(Some(i)).then_some(true),
        })
        .collect();
    let mut parse = Parse {
        xml,
        extras: Extras::default(),
        claimed: HashSet::new(),
        recognized: HashSet::new(),
        binary,
        items: Vec::new(),
        by_master: HashMap::new(),
        by_media: HashMap::new(),
        by_sequence: HashMap::new(),
        graph_indices: seq_nodes
            .iter()
            .enumerate()
            .map(|(i, &node)| (node, i))
            .collect(),
        sequence_ids: graph
            .iter()
            .zip(&seq_nodes)
            .map(|(seq, &node)| (seq.id.clone(), node))
            .collect(),
        graph,
        warnings: Vec::new(),
    };
    let bins = parse
        .visit(root, &[], &mut HashSet::new())
        .unwrap_or(Value::Null);
    let panel_len = parse.items.len();
    for (i, node) in seq_nodes.into_iter().enumerate() {
        parse.sequence(i, node);
    }
    for item in &mut parse.items {
        if item.kind == "sequence-main"
            && item
                .sequence_id
                .as_ref()
                .and_then(|id| parse.sequence_ids.get(id))
                .and_then(|i| parse.graph_indices.get(i))
                .is_some_and(|&i| !parse.graph[i].main)
        {
            item.kind = "sequence-nested";
        }
    }
    let known_templates: HashSet<String> = parse
        .extras
        .mogrt
        .iter()
        .filter_map(|v| v["path"].as_str().map(str::to_owned))
        .collect();
    for i in objects.into_iter().skip(1) {
        let node = Some(i);
        let path = xml.text(node);
        let tag = xml.tag(node);
        if tag
            .strip_prefix("AudioPreviewLocation")
            .or_else(|| tag.strip_prefix("VideoPreviewLocation"))
            .is_some_and(|suffix| suffix.is_empty() || js::digits(suffix))
            && !path.is_empty()
            && !path.eq_ignore_ascii_case("SameAsProject")
            && !path.eq_ignore_ascii_case("MyDocuments")
        {
            parse
                .extras
                .scratch
                .push(json!({"path":path,"evidence":tag}));
        }
        if (cache_path(tag) || FIELDS.contains(&tag)) && extension_in(path, "cfa pek prv") {
            let path = if tag == "RelativePath" {
                decode_relative_path(path)
            } else {
                path.into()
            };
            parse
                .extras
                .previews
                .push(json!({"path":path,"evidence":tag}));
        }
        if !parse.recognized.contains(&i)
            && (includes_any(
                &tag.to_ascii_lowercase(),
                &["mogrt", "motiongraphicstemplate"],
            ) || (extension_in(path, "mogrt") && !known_templates.contains(path))
                || xml
                    .value(node, "MatchName")
                    .unwrap_or(tag)
                    .to_ascii_lowercase()
                    .contains("lumetri"))
        {
            parse.scan_extras(node, &json!({}), None);
        }
    }
    let media: Vec<_> = xml
        .get(Some(xml.project))
        .iter()
        .copied()
        .filter(|&i| {
            xml.tag(Some(i)) == "Media" && xml.id(Some(i)).is_some_and(|id| !id.is_empty())
        })
        .collect();
    let path_field_counts = FIELDS
        .into_iter()
        .map(|field| {
            (
                field.into(),
                json!(media
                    .iter()
                    .filter(|&&i| xml.child(Some(i), field).is_some())
                    .count()),
            )
        })
        .collect();
    let unassigned_media = media
        .into_iter()
        .filter(|i| !parse.claimed.contains(i))
        .filter_map(|i| {
            let node = Some(i);
            let media = xml.media(node);
            media.media_path.as_ref()?;
            let mut value = json!({"id":xml.id(node)});
            if let Some(name) = xml.value(node, "Title") {
                value["name"] = json!(name);
            }
            Some(object_with(value, &json!(media), Value::Null))
        })
        .collect();
    let timeline_items = parse.items.split_off(panel_len);
    Ok(Project {
        bins,
        items: parse.items,
        timeline_items,
        sequences: parse.graph,
        extras: parse.extras,
        path_field_counts,
        unassigned_media,
        warnings: parse.warnings,
    })
}

pub fn parse_prproj(xml: &str) -> Result<Project, String> {
    parse_project(&Xml::read(xml)?)
}

pub fn premiere_media_paths(xml: &str) -> Result<Vec<String>, String> {
    let xml = Xml::read(xml)?;
    let mut paths = Vec::new();
    for i in xml.breadth(xml.project) {
        let path = xml.text(Some(i));
        let tag = xml.tag(Some(i));
        if path.is_empty() || js::digits(path) || extension_in(path, "cfa pek prv") {
            continue;
        }
        if FIELDS.contains(&tag)
            || (extension_in(path, "aep aepx") && tag_ends(tag, &["path", "filename"]))
        {
            paths.push(if tag == "RelativePath" {
                decode_relative_path(path)
            } else {
                path.into()
            });
        }
    }
    Ok(paths)
}

pub const TYPE_BIN_ORDER: [&str; 10] = [
    "Main Sequences",
    "Nested Sequences",
    "Other Sequences",
    "Video",
    "Music",
    "Images",
    "Adjustment Layers",
    "Graphics",
    "After Effects",
    "Others",
];

type Patch = (usize, usize, String);

struct Panel {
    root: usize,
    bins: Vec<usize>,
    containers: Vec<usize>,
    references: Vec<usize>,
}

fn panel_layout(xml: &Xml) -> Result<Panel, String> {
    let root = xml.root.ok_or("Premiere project has no RootProjectItem")?;
    let bins: Vec<_> = xml
        .get(Some(xml.project))
        .iter()
        .copied()
        .filter(|&i| xml.tag(Some(i)) == "BinProjectItem")
        .collect();
    let mut containers = Vec::new();
    for node in std::iter::once(root).chain(bins.iter().copied()) {
        if let Some(container) = xml.container(Some(node)) {
            if !containers.contains(&container) {
                containers.push(container);
            }
        }
    }
    let references = containers
        .iter()
        .flat_map(|&i| xml.children(Some(i), "Items"))
        .copied()
        .filter(|&i| xml.tag(xml.resolve(Some(i))) != "BinProjectItem")
        .collect();
    Ok(Panel {
        root,
        bins,
        containers,
        references,
    })
}

fn reference_counts<'a>(
    xml: &'a Xml,
    entries: &[usize],
) -> HashMap<(Option<&'a str>, Option<&'a str>), usize> {
    let mut counts = HashMap::new();
    for &i in entries {
        let node = Some(i);
        *counts
            .entry((xml.attr(node, "ObjectURef"), xml.attr(node, "ObjectRef")))
            .or_default() += 1;
    }
    counts
}

fn xml_attrs(attrs: &[(String, String)]) -> String {
    attrs
        .iter()
        .map(|(k, v)| format!(" {k}=\"{}\"", encode(v).replace('"', "&quot;")))
        .collect()
}

fn item_list(rows: impl IntoIterator<Item = Attributes>, newline: &str) -> String {
    let mut lines = vec![String::from("<Items Version=\"1\">")];
    for (index, attrs) in rows.into_iter().enumerate() {
        let mut row = vec![("Index".into(), index.to_string())];
        row.extend(attrs.into_iter().filter(|(k, _)| k != "Index"));
        row.sort_by_key(|(k, _)| js::index(k).unwrap_or(u32::MAX));
        lines.push(format!("\t\t\t\t<Item{}/>", xml_attrs(&row)));
    }
    lines.push("\t\t\t</Items>".into());
    lines.join(newline)
}

fn prune(
    xml: &Xml,
    bin: Ref,
    wanted: &HashSet<&str>,
    seen: &mut HashSet<Ref>,
    lists: &mut Vec<(usize, Vec<usize>)>,
    dropped: &mut HashSet<usize>,
) -> bool {
    seen.insert(bin);
    let items = xml.child(xml.container(bin), "Items");
    let mut rows = Vec::new();
    for &entry in xml.get(items) {
        let target = xml.resolve(Some(entry));
        let keep = if target.is_none() {
            true
        } else if xml.tag(target) != "BinProjectItem" {
            xml.id(target).is_some_and(|id| wanted.contains(id))
        } else {
            seen.contains(&target) || prune(xml, target, wanted, seen, lists, dropped)
        };
        if keep {
            rows.push(entry);
        } else {
            dropped.insert(entry);
        }
    }
    let any = !rows.is_empty();
    if let Some(items) = items.filter(|_| rows.len() < xml.get(items).len()) {
        lists.push((items, rows));
    }
    any
}

/// Takes the panel items that are not in keep out of the project, with emptied bins and every object only they used.
/// Premiere saves only what the project reaches, so this leaves the file Premiere would write after deleting them.
pub fn clean_prproj(source: &str, keep: &[Value]) -> Result<String, String> {
    let xml = Xml::read(source)?;
    let newline = if source.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    let wanted: HashSet<_> = keep.iter().filter_map(Value::as_str).collect();
    let mut lists = Vec::new();
    let mut dropped = HashSet::new();
    prune(
        &xml,
        xml.root,
        &wanted,
        &mut HashSet::new(),
        &mut lists,
        &mut dropped,
    );

    let top = xml.get(Some(xml.project));
    let named = |node, name| xml.attr(Some(node), name).is_some_and(|s| !s.is_empty());
    let mut pending: Vec<_> = top
        .iter()
        .copied()
        .filter(|&i| !named(i, "ObjectID") && !named(i, "ObjectUID"))
        .collect();
    let mut kept: HashSet<_> = pending.iter().copied().collect();
    let mut reached = HashSet::new();
    while let Some(node) = pending.pop() {
        reached.insert(node);
        if dropped.contains(&node) {
            continue;
        }
        if named(node, "ObjectRef") || named(node, "ObjectURef") {
            if let Some(target) = xml
                .resolve(Some(node))
                .filter(|&target| kept.insert(target))
            {
                pending.push(target);
            }
        }
        pending.extend(xml.get(Some(node)));
    }

    let mut patches: Vec<Patch> = Vec::new();
    for (items, rows) in lists {
        if reached.contains(&items) {
            let rows = rows.iter().map(|&i| xml.nodes[i].attrs.clone());
            let node = &xml.nodes[items];
            patches.push((node.offset, node.after, item_list(rows, newline)));
        }
    }
    for (index, &i) in top.iter().enumerate() {
        if !kept.contains(&i) {
            let before = index
                .checked_sub(1)
                .map(|index| xml.nodes[top[index]].after);
            let node = &xml.nodes[i];
            patches.push((before.unwrap_or(node.offset), node.after, String::new()));
        }
    }
    // Premiere writes shared binary data once and repeats only its hash. Data that left with an unused item moves to the next user.
    let mut removed = HashMap::new();
    let mut present = HashSet::new();
    let mut waiting = Vec::new();
    let mut stack: Vec<_> = top.iter().rev().map(|&i| (i, !kept.contains(&i))).collect();
    while let Some((i, away)) = stack.pop() {
        if let Some(hash) = xml.attr(Some(i), "BinaryHash").filter(|s| !s.is_empty()) {
            if !xml.text(Some(i)).is_empty() {
                if away {
                    removed.insert(hash, i);
                } else {
                    present.insert(hash);
                }
            } else if !away {
                waiting.push((hash, i));
            }
        }
        stack.extend(xml.get(Some(i)).iter().rev().map(|&i| (i, away)));
    }
    for (hash, i) in waiting {
        let Some(&holder) = removed.get(hash) else {
            continue;
        };
        if !present.insert(hash) {
            continue;
        }
        let (node, holder) = (&xml.nodes[i], &xml.nodes[holder]);
        let open = &source[node.offset..node.start];
        let open = open.strip_suffix('>').unwrap_or(open);
        let open = open.strip_suffix('/').unwrap_or(open).trim_end();
        let data = &source[holder.start..holder.end.unwrap_or(holder.start)];
        patches.push((
            node.offset,
            node.after,
            format!("{open}>{data}</{}>", node.tag),
        ));
    }
    patched(source, patches)
}

fn patched(source: &str, mut patches: Vec<Patch>) -> Result<String, String> {
    patches.sort_by_key(|patch| patch.0);
    let mut output = String::with_capacity(source.len());
    let mut cursor = 0;
    for (start, end, text) in patches {
        if start < cursor {
            return Err("Overlapping Premiere XML rewrite spans".into());
        }
        output.push_str(&source[cursor..start]);
        output.push_str(&text);
        cursor = end;
    }
    output.push_str(&source[cursor..]);
    Ok(output)
}

fn bin_name(xml: &Xml, bin: Ref) -> Option<&str> {
    xml.value(xml.child(bin, "ProjectItem"), "Name")
}

struct TargetBin {
    name: String,
    uid: String,
    entries: Vec<usize>,
    bins: Vec<TargetBin>,
}

#[derive(PartialEq)]
struct BinTree {
    items: usize,
    bins: Vec<(Option<String>, BinTree)>,
}

impl TargetBin {
    fn layout(&self) -> BinTree {
        BinTree {
            items: self.entries.len(),
            bins: self
                .bins
                .iter()
                .map(|bin| (Some(bin.name.clone()), bin.layout()))
                .collect(),
        }
    }
}

fn bin_tree(xml: &Xml, bin: Ref) -> BinTree {
    let entries = xml.children(xml.container(bin), "Items");
    let bins: Vec<_> = entries
        .iter()
        .filter_map(|&entry| xml.resolve(Some(entry)))
        .filter(|&entry| xml.tag(Some(entry)) == "BinProjectItem")
        .map(|entry| {
            (
                bin_name(xml, Some(entry)).map(str::to_owned),
                bin_tree(xml, Some(entry)),
            )
        })
        .collect();
    BinTree {
        items: entries.len() - bins.len(),
        bins,
    }
}

fn matches_bins(xml: &Xml, items: &[usize], targets: &[TargetBin]) -> bool {
    items.len() == targets.len()
        && items.iter().zip(targets).all(|(&entry, target)| {
            let bin = xml.resolve(Some(entry));
            let current = xml.children(xml.container(bin), "Items");
            xml.attr(bin, "ObjectUID") == Some(target.uid.as_str())
                && current.len() == target.bins.len() + target.entries.len()
                && matches_bins(xml, &current[..target.bins.len()], &target.bins)
                && current[target.bins.len()..] == target.entries
        })
}

fn bin_rows(bins: &[TargetBin]) -> impl Iterator<Item = Attributes> + '_ {
    bins.iter()
        .map(|bin| vec![("ObjectURef".into(), bin.uid.clone())])
}

fn rebin_patches(
    xml: &Xml,
    panel: &Panel,
    patches: &mut Vec<Patch>,
    newline: &str,
    chosen_sequences: Option<&[Value]>,
) -> Result<(Rebin, HashSet<usize>), String> {
    let project = parse_project(xml)?;
    let main: HashSet<_> = project
        .sequences
        .iter()
        .filter(|seq| seq.main)
        .map(|seq| &seq.id)
        .collect();
    let chosen =
        chosen_sequences.map(|ids| ids.iter().filter_map(Value::as_str).collect::<HashSet<_>>());
    let assignments: HashMap<_, _> = project
        .items
        .iter()
        .map(|item| {
            let sequence = item.sequence_id.as_ref();
            (
                item.id.as_deref(),
                crate::planner::type_bin_path(
                    item.kind,
                    sequence.is_some_and(|id| main.contains(id)),
                    chosen
                        .as_ref()
                        .map(|ids| sequence.is_some_and(|id| ids.contains(id.as_str()))),
                    item.media_path.as_deref().unwrap_or_default(),
                ),
            )
        })
        .collect();
    let mut groups = HashMap::<&str, (Vec<usize>, BTreeMap<&str, Vec<usize>>)>::new();
    for &entry in &panel.references {
        if !xml.reference(Some(entry)).is_some_and(|s| !s.is_empty()) {
            return Err("Premiere panel item has no object reference".into());
        }
        let id = xml.id(xml.resolve(Some(entry)));
        let path = assignments.get(&id);
        let name = path
            .and_then(|bin| bin.first())
            .map_or("Others", String::as_str);
        let (entries, formats) = groups.entry(name).or_default();
        if let Some(format) = path.and_then(|bin| bin.get(1)) {
            formats.entry(format.as_str()).or_default().push(entry);
        } else {
            entries.push(entry);
        }
    }
    let occupied: HashMap<_, _> = xml
        .get(Some(xml.project))
        .iter()
        .filter_map(|&i| {
            xml.attr(Some(i), "ObjectUID")
                .filter(|s| !s.is_empty())
                .map(|uid| (uid.to_lowercase(), i))
        })
        .collect();
    let target = |name: &str, path: &str, entries, bins| {
        let mut salt = 0u64;
        loop {
            let hash = hash::hex(
                js::stringify(&json!([
                    "TotalCollect type bin",
                    xml.id(Some(panel.root)),
                    path,
                    salt
                ]))
                .as_bytes(),
            );
            let variant = 8 | (u8::from_str_radix(&hash[16..17], 16).unwrap_or_default() & 3);
            let uid = format!(
                "{}-{}-8{}-{variant:x}{}-{}",
                &hash[..8],
                &hash[8..12],
                &hash[13..16],
                &hash[17..20],
                &hash[20..32]
            );
            if occupied.get(&uid).is_some_and(|&i| {
                xml.tag(Some(i)) != "BinProjectItem" || bin_name(xml, Some(i)) != Some(name)
            }) {
                salt += 1;
                continue;
            }
            return TargetBin {
                name: name.into(),
                uid,
                entries,
                bins,
            };
        }
    };
    let mut counts = Map::new();
    let mut targets = Vec::new();
    for name in TYPE_BIN_ORDER {
        let Some((entries, formats)) = groups.remove(name) else {
            continue;
        };
        if !entries.is_empty() {
            counts.insert(name.into(), json!(entries.len()));
        }
        let bins = formats
            .into_iter()
            .map(|(format, entries)| {
                let path = format!("{name}/{format}");
                counts.insert(path.clone(), json!(entries.len()));
                target(format, &path, entries, Vec::new())
            })
            .collect();
        targets.push(target(name, name, entries, bins));
    }
    let all_targets = targets
        .iter()
        .enumerate()
        .flat_map(|(index, bin)| std::iter::once((index, bin)).chain(bin.bins.iter().enumerate()));
    let bin_count = all_targets.clone().count();
    let layout = BinTree {
        items: 0,
        bins: targets
            .iter()
            .map(|bin| (Some(bin.name.clone()), bin.layout()))
            .collect(),
    };
    let root_container = xml.container(Some(panel.root));
    let root_items = xml.children(root_container, "Items");
    let mut replaced = HashSet::new();
    if panel.bins.len() == bin_count && matches_bins(xml, root_items, &targets) {
        return Ok((
            Rebin {
                counts,
                removed_bins: 0,
                layout,
                bin_count,
            },
            replaced,
        ));
    }
    let replace = |replaced: &mut HashSet<_>, patches: &mut Vec<_>, i: usize, text| {
        replaced.insert(i);
        patches.push((xml.nodes[i].offset, xml.nodes[i].after, text));
    };
    for &i in &panel.bins {
        replace(&mut replaced, patches, i, String::new());
    }
    for &i in &panel.containers {
        if Some(i) != root_container && xml.get(Some(xml.project)).contains(&i) {
            replace(&mut replaced, patches, i, String::new());
        }
    }
    let items = item_list(bin_rows(&targets), newline);
    if let Some(old) = xml.child(root_container, "Items") {
        replace(&mut replaced, patches, old, items);
    } else if !targets.is_empty() {
        if let Some(i) = root_container {
            if let Some(end) = xml.nodes[i].end {
                patches.push((end, end, format!("\t{items}{newline}\t\t")));
            } else {
                let mut attrs = xml.nodes[i].attrs.clone();
                if let Some(pos) = attrs.iter().position(|(key, _)| key == "Version") {
                    let version = attrs.remove(pos);
                    attrs.insert(0, version);
                } else {
                    attrs.insert(0, ("Version".into(), "1".into()));
                }
                let text = format!("<ProjectItemContainer{}>{newline}\t\t\t{items}{newline}\t\t</ProjectItemContainer>", xml_attrs(&attrs));
                replace(&mut replaced, patches, i, text);
            }
        } else if let Some(end) = xml.nodes[panel.root].end.filter(|_| {
            xml.child(Some(panel.root), "ProjectItemContainer")
                .is_none()
        }) {
            patches.push((end, end, format!("\t<ProjectItemContainer Version=\"1\">{newline}\t\t\t{items}{newline}\t\t</ProjectItemContainer>{newline}\t")));
        } else {
            return Err("Premiere root ProjectItemContainer could not be updated".into());
        }
    }
    let mut bins = String::new();
    for (index, bin) in all_targets {
        let TargetBin {
            name,
            uid,
            entries,
            bins: inner,
        } = bin;
        bins.push_str(&[
            format!("\t<BinProjectItem ObjectUID=\"{uid}\" ClassID=\"dbfd6653-24da-480e-a35e-ba45e9504e4b\" Version=\"1\">"),
            "\t\t<ProjectItem Version=\"1\">".into(),
            "\t\t\t<Node Version=\"1\">".into(),
            "\t\t\t\t<Properties Version=\"1\">".into(),
            format!("\t\t\t\t\t<project.icon.view.grid.order>{index}</project.icon.view.grid.order>"),
            "\t\t\t\t\t<Column.PropertyText.Label>BE.Prefs.LabelColors.7</Column.PropertyText.Label>".into(),
            "\t\t\t\t</Properties>".into(),
            "\t\t\t</Node>".into(),
            format!("\t\t\t<Name>{name}</Name>"),
            "\t\t</ProjectItem>".into(),
            "\t\t<ProjectItemContainer Version=\"1\">".into(),
            format!("\t\t\t{}", item_list(bin_rows(inner).chain(entries.iter().map(|&i| xml.nodes[i].attrs.clone())), newline)),
            "\t\t</ProjectItemContainer>".into(),
            "\t</BinProjectItem>".into(),
            "".into(),
        ].join(newline));
    }
    let end = xml.nodes[xml.project]
        .end
        .ok_or("Expected a complete PremiereData XML document")?;
    patches.push((end, end, bins));
    Ok((
        Rebin {
            counts,
            removed_bins: panel.bins.len(),
            layout,
            bin_count,
        },
        replaced,
    ))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Rebin {
    pub counts: Map<String, Value>,
    pub removed_bins: usize,
    #[serde(skip)]
    layout: BinTree,
    #[serde(skip)]
    bin_count: usize,
}

pub struct Rewrite {
    pub xml: String,
    pub linked: Vec<String>,
    pub rebin: Option<Rebin>,
}

fn lookup_path(
    xml: &Xml,
    node: usize,
    resolve: &mut impl FnMut(&str) -> Option<String>,
) -> Option<String> {
    let raw = xml.text(Some(node));
    let path = if xml.tag(Some(node)) == "RelativePath" {
        decode_relative_path(raw)
    } else {
        raw.into()
    };
    if path.is_empty() || js::digits(&path) {
        None
    } else {
        resolve(&path).filter(|path| !path.is_empty())
    }
}

pub fn rewrite_prproj(
    source: &str,
    target: &str,
    rebin_by_type: bool,
    resolve: impl FnMut(&str) -> Option<String>,
) -> Result<Rewrite, String> {
    rewrite_prproj_with_sequences(source, target, rebin_by_type, None, resolve)
}

pub fn rewrite_prproj_with_sequences(
    source: &str,
    target: &str,
    rebin_by_type: bool,
    chosen_sequences: Option<&[Value]>,
    mut resolve: impl FnMut(&str) -> Option<String>,
) -> Result<Rewrite, String> {
    let xml = Xml::read(source)?;
    let target_dir = paths::parent_path(target);
    let native = |path: &str| {
        if paths::windows(&target_dir) {
            path.replace('/', "\\")
        } else {
            path.into()
        }
    };
    let mut patches = Vec::new();
    let mut rebin = None;
    let mut panel = None;
    let mut replaced = HashSet::new();
    if rebin_by_type {
        let layout = panel_layout(&xml)?;
        let (result, skipped) = rebin_patches(
            &xml,
            &layout,
            &mut patches,
            if source.contains("\r\n") {
                "\r\n"
            } else {
                "\n"
            },
            chosen_sequences,
        )?;
        rebin = Some(result);
        panel = Some(layout);
        replaced = skipped;
    }
    let mut linked = Vec::new();
    let mut pending = vec![(xml.project, None::<String>)];
    while let Some((i, media_target)) = pending.pop() {
        if replaced.contains(&i) {
            continue;
        }
        let entry = &xml.nodes[i];
        let node = Some(i);
        let tag = entry.tag.as_str();
        if !entry.children.is_empty() {
            let mut dest = None;
            if tag == "Media" {
                // Resolve every alias in field order before selecting the first usable one.
                for field in FIELDS {
                    for &child in entry
                        .children
                        .iter()
                        .filter(|&&i| xml.tag(Some(i)) == field)
                    {
                        let candidate = lookup_path(&xml, child, &mut resolve);
                        if dest.is_none() {
                            dest = candidate;
                        }
                    }
                }
            }
            pending.extend(entry.children.iter().map(|&i| (i, dest.clone())));
            continue;
        }
        let Some(end) = entry.end else { continue };
        if xml.text(node).is_empty() {
            continue;
        }
        let is_media = FIELDS.contains(&tag);
        let cache = cache_path(tag) || (is_media && extension_in(xml.text(node), "cfa pek prv"));
        let is_path = is_media
            || cache
            || tag_ends(tag, &["path", "filename", "look", "lut"])
            || extension_in(js::trim(xml.text(node)), "cube look");
        let replacement = media_target.filter(|_| is_media && !cache).or_else(|| {
            if is_path {
                lookup_path(&xml, i, &mut resolve)
            } else {
                None
            }
        });
        let new_text = if let Some(replacement) = replacement {
            let full = paths::absolute(&replacement, "/").path();
            if !linked.contains(&replacement) {
                linked.push(replacement);
            }
            let prefix = format!("{}/", target_dir.strip_suffix('/').unwrap_or(&target_dir));
            let key = paths::path_key(&full, "/");
            let prefix_key = paths::path_key(&target_dir, "/");
            let prefix_key = format!("{}/", prefix_key.strip_suffix('/').unwrap_or(&prefix_key));
            let value = if tag == "RelativePath" {
                if key.starts_with(&prefix_key) {
                    let units = prefix.encode_utf16().count();
                    let cut = full
                        .char_indices()
                        .scan(0, |n, (i, c)| {
                            let before = *n;
                            *n += c.len_utf16();
                            Some((i, before))
                        })
                        .find(|&(_, n)| n >= units)
                        .map(|(i, _)| i)
                        .unwrap_or(full.len());
                    format!("./{}", &full[cut..])
                } else {
                    full
                }
            } else {
                full
            };
            let value = native(&value);
            let value = if tag == "RelativePath" {
                value.replace('&', "&amp;")
            } else {
                value
            };
            Some(encode(&value))
        } else if cache {
            Some(String::new())
        } else if tag == "project.settings.lastknowngoodprojectpath" {
            Some(encode(&native(target)))
        } else if tag == "project.settings.lastknownparentdirectorypathaboveprojectpath" {
            Some(encode(&native(&paths::parent_path(&target_dir))))
        } else {
            None
        };
        if let Some(text) = new_text {
            patches.push((entry.start, end, text));
        }
    }
    let rewritten = patched(source, patches)?;
    if let (Some(rebin), Some(before)) = (&rebin, panel) {
        let after = Xml::read(&rewritten)?;
        let layout = panel_layout(&after)?;
        if layout.bins.len() != rebin.bin_count
            || bin_tree(&after, Some(layout.root)) != rebin.layout
        {
            return Err("Re-binned Premiere project has an unexpected bin layout".into());
        }
        if reference_counts(&xml, &before.references)
            != reference_counts(&after, &layout.references)
        {
            return Err("Re-binning changed the Premiere Project panel item references".into());
        }
    }
    Ok(Rewrite {
        xml: rewritten,
        linked,
        rebin,
    })
}
