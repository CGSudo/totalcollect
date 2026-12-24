//! Automatic updates: at sign-in Windows runs the installed copy of Setup with --update. It looks at the latest GitHub
//! release, and installs a newer one once the Adobe apps are closed. No service stays running when nothing is new.
use serde_json::Value;

const RELEASES: &str = "https://github.com/CGSudo/totalcollect/releases/download/";
pub const LATEST: &str = "https://api.github.com/repos/CGSudo/totalcollect/releases/latest";

#[derive(Debug, PartialEq)]
pub struct Offer {
    pub version: String,
    pub url: String,
    pub sha256: String,
}

fn parts(version: &str) -> Option<[u32; 3]> {
    let list: Vec<u32> = version.split('.').map(|part| part.parse().ok()).collect::<Option<_>>()?;
    list.try_into().ok()
}

/// The newer Setup in GitHub's answer. Anything odd about it means no update.
pub fn offer(answer: &str, current: &str) -> Option<Offer> {
    let release: Value = serde_json::from_str(answer).ok()?;
    let version = release["tag_name"].as_str()?.strip_prefix('v')?;
    if parts(version)? <= parts(current)? {
        return None;
    }
    let name = format!("TotalCollect-{version}-Setup.exe");
    let asset = release["assets"].as_array()?.iter().find(|asset| asset["name"] == name.as_str())?;
    let url = asset["browser_download_url"].as_str()?;
    let sha256 = asset["digest"].as_str()?.strip_prefix("sha256:")?;
    let valid = url == format!("{RELEASES}v{version}/{name}") && sha256.len() == 64 && sha256.bytes().all(|b| b.is_ascii_hexdigit());
    valid.then(|| Offer { version: version.into(), url: url.into(), sha256: sha256.to_lowercase() })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn answer(version: &str, url: &str, digest: &str) -> String {
        serde_json::json!({"tag_name": format!("v{version}"), "assets": [{"name": "source.zip"},
            {"name": format!("TotalCollect-{version}-Setup.exe"), "browser_download_url": url, "digest": digest}]}).to_string()
    }

    #[test]
    fn only_a_newer_checked_setup_from_our_releases_is_offered() {
        let digest = format!("sha256:{}", "Ab".repeat(32));
        let url = format!("{RELEASES}v0.10.0/TotalCollect-0.10.0-Setup.exe");
        let good = answer("0.10.0", &url, &digest);
        assert_eq!(offer(&good, "0.9.9").unwrap().sha256, "ab".repeat(32));
        assert_eq!(offer(&good, "0.10.0"), None);
        assert_eq!(offer(&good, "1.0.0"), None);
        assert_eq!(offer(&answer("0.10.0", "https://example.com/TotalCollect-0.10.0-Setup.exe", &digest), "0.9.9"), None);
        assert_eq!(offer(&answer("0.10.0", &url, "sha256:12"), "0.9.9"), None);
        assert_eq!(offer(&answer("0.10.0-beta", &url, &digest), "0.9.9"), None);
        assert_eq!(offer("{\"message\":\"Not Found\"}", "0.9.9"), None);
    }
}
