// Puts the page, the logo and the two payload files where main.rs can embed them, and adds the Windows icon,
// version details and manifest.
use std::{env, fs, path::Path};

fn main() {
    let out = env::var("OUT_DIR").unwrap();
    let release = env::var("PROFILE").unwrap() == "release";
    for name in ["panel.ccx", "TotalCollect.exe"] {
        let from = Path::new("build/payload").join(name);
        println!("cargo:rerun-if-changed={}", from.display());
        let bytes = fs::read(&from).unwrap_or_default();
        assert!(!release || !bytes.is_empty(), "{} is missing: run build.ps1", from.display());
        fs::write(Path::new(&out).join(name), bytes).unwrap();
    }

    let logo = "../brand/logo/svg/1-cradle-animate.svg";
    println!("cargo:rerun-if-changed={logo}");
    println!("cargo:rerun-if-changed=ui/setup.html");
    let page = fs::read_to_string("ui/setup.html").unwrap();
    assert_eq!(page.matches("<!--LOGO-->").count(), 1);
    fs::write(Path::new(&out).join("setup.html"), page.replace("<!--LOGO-->", &fs::read_to_string(logo).unwrap())).unwrap();

    #[cfg(windows)]
    {
        println!("cargo:rerun-if-changed=icon.ico");
        println!("cargo:rerun-if-changed=setup.manifest");
        winresource::WindowsResource::new()
            .set_icon("icon.ico")
            .set_manifest_file("setup.manifest")
            .set("ProductName", "TotalCollect")
            .set("FileDescription", "TotalCollect Setup")
            .set("CompanyName", "CG Sudo")
            .set("LegalCopyright", "Copyright (c) 2026 CG Sudo. All rights reserved.")
            .compile()
            .unwrap();
    }
}
