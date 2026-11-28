use std::env;
use std::path::PathBuf;
use std::process::Command;

fn main() {
    println!("cargo:rerun-if-changed=app.rc");
    println!("cargo:rerun-if-changed=../installer/assets/discordp2p.ico");

    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        let out_dir = PathBuf::from(env::var("OUT_DIR").unwrap());
        let res_obj = out_dir.join("app.res.o");
        let status = Command::new("windres")
            .args(["app.rc", "-O", "coff", "-o"])
            .arg(&res_obj)
            .status()
            .expect("failed to execute windres");
        assert!(status.success(), "windres failed");
        println!("cargo:rustc-link-arg={}", res_obj.display());
    }
}
