//! Adobe's list of installed UXP panels, `premierepro.json`. Premiere loads the first entry it finds for a panel.
use serde_json::Value;

pub const PLUGIN_ID: &str = "com.totalcollect.premiere";

fn parse(text: &str) -> Result<Value, String> {
    let list: Value = serde_json::from_str(text.trim_start_matches('\u{feff}')).map_err(|e| format!("premierepro.json: {e}"))?;
    if !list["plugins"].is_array() {
        return Err("Unexpected structure in premierepro.json.".into());
    }
    Ok(list)
}

fn ours(entry: &Value) -> bool {
    entry["pluginId"].as_str().is_some_and(|id| id.eq_ignore_ascii_case(PLUGIN_ID))
}

/// The list without TotalCollect, or None when there is nothing to take out.
pub fn without_ours(text: &str) -> Result<Option<String>, String> {
    let mut list = parse(text)?;
    let plugins = list["plugins"].as_array_mut().unwrap();
    let before = plugins.len();
    plugins.retain(|entry| !ours(entry));
    Ok((plugins.len() != before).then(|| list.to_string()))
}

/// The version of every TotalCollect entry, in the order Premiere reads them.
pub fn versions(text: &str) -> Result<Vec<String>, String> {
    Ok(parse(text)?["plugins"].as_array().unwrap().iter().filter(|entry| ours(entry))
        .map(|entry| entry["versionString"].as_str().unwrap_or("unknown").to_string()).collect())
}
