//! macOS CEF bundle 路径。只依赖 std，其他平台也能运行目录布局回归。
use std::path::{Path, PathBuf};

pub(crate) const HELPER_NAMES: [&str; 4] = [
    "ZError Helper",
    "ZError Helper (GPU)",
    "ZError Helper (Plugin)",
    "ZError Helper (Renderer)",
];

pub(crate) fn enclosing_app(exe: &Path) -> Option<&Path> {
    let macos = exe.parent()?;
    let app = macos.parent()?.parent()?;
    (macos.ends_with("Contents/MacOS") && app.extension()? == "app").then_some(app)
}

// Helper 的框架在主应用的 Contents/Frameworks，与 Helper 的 .app 同级。
// 开发脚本还会在 target/Frameworks 中生成相同的 Helper。
fn frameworks_beside_helper(exe: &Path) -> Option<&Path> {
    let app = enclosing_app(exe)?;
    let dir = app.parent()?;
    let name = app.file_stem()?.to_str()?;
    (dir.ends_with("Frameworks") && HELPER_NAMES.contains(&name)).then_some(dir)
}

fn bundled_frameworks(exe: Option<&Path>, arg0: Option<&Path>) -> Option<PathBuf> {
    if let Some(dir) = exe.and_then(frameworks_beside_helper) {
        return Some(dir.to_path_buf());
    }
    if let Some(app) = exe.and_then(enclosing_app) {
        return Some(app.join("Contents/Frameworks"));
    }
    // 开发时 Helper 可能是指向裸二进制的符号链接，current_exe 会解开链接。
    arg0.and_then(frameworks_beside_helper)
        .map(Path::to_path_buf)
}

fn framework_binary(frameworks: &Path) -> PathBuf {
    frameworks.join("Chromium Embedded Framework.framework/Chromium Embedded Framework")
}

pub(crate) fn resolve_framework_binary(
    exe: Option<&Path>,
    arg0: Option<&Path>,
    sdk_dir: impl FnOnce() -> Option<PathBuf>,
) -> Result<PathBuf, String> {
    if let Some(dir) = bundled_frameworks(exe, arg0) {
        let bin = framework_binary(&dir);
        if !bin.is_file() {
            return Err(format!(
                "应用内缺少 Chromium Embedded Framework：{}",
                bin.display()
            ));
        }
        return Ok(bin);
    }

    // 只为开发用裸程序查找 SDK，安装包不能依赖构建机或用户缓存。
    let parent = exe.and_then(Path::parent);
    [
        parent.map(|p| p.join("ZError.app/Contents/Frameworks")),
        parent.and_then(Path::parent).map(|p| p.join("Frameworks")),
    ]
    .into_iter()
    .flatten()
    .chain(std::iter::once_with(sdk_dir).flatten())
    .map(|dir| framework_binary(&dir))
    .find(|bin| bin.is_file())
    .ok_or_else(|| "没有找到 Chromium Embedded Framework。先运行 scripts/setup-cef-macos.sh".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn main_and_all_helpers_share_the_installed_frameworks() {
        let app = Path::new("/Applications/已安装 ZError.app");
        let dir = app.join("Contents/Frameworks");
        let main = app.join("Contents/MacOS/zerror");
        assert_eq!(
            bundled_frameworks(Some(&main), None).as_deref(),
            Some(dir.as_path())
        );
        for name in HELPER_NAMES {
            let exe = dir.join(format!("{name}.app/Contents/MacOS/{name}"));
            assert_eq!(
                bundled_frameworks(Some(&exe), None).as_deref(),
                Some(dir.as_path()),
                "{name}"
            );
            assert_eq!(
                bundled_frameworks(None, Some(&exe)).as_deref(),
                Some(dir.as_path()),
                "{name}"
            );
        }
    }

    #[test]
    fn symlinked_dev_helper_uses_argv_but_a_packaged_executable_takes_priority() {
        let exe = Path::new("target/debug/zerror");
        let argv = Path::new("target/Frameworks/ZError Helper (Renderer).app/Contents/MacOS/ZError Helper (Renderer)");
        assert_eq!(bundled_frameworks(Some(exe), None), None);
        assert_eq!(
            bundled_frameworks(Some(exe), Some(argv)).as_deref(),
            Some(Path::new("target/Frameworks"))
        );
        let main = Path::new("ZError.app/Contents/MacOS/zerror");
        assert_eq!(
            bundled_frameworks(Some(main), Some(argv)).as_deref(),
            Some(Path::new("ZError.app/Contents/Frameworks"))
        );
    }

    #[test]
    fn helper_text_elsewhere_in_path_does_not_select_a_parent_directory() {
        for path in [
            "/tmp/ZError Helper.app/target/debug/zerror",
            "/tmp/Frameworks/Other Helper.app/Contents/MacOS/Other Helper",
            "/tmp/Frameworks/ZError Helper.app/Contents/Resources/ZError Helper",
            "/tmp/NotFrameworks/ZError Helper.app/Contents/MacOS/ZError Helper",
        ] {
            assert_eq!(frameworks_beside_helper(Path::new(path)), None, "{path}");
        }
    }

    #[test]
    fn renderer_requires_bundled_framework_even_when_sdk_is_available() {
        let tmp = tempfile::tempdir().unwrap();
        let sdk = tmp.path().join("sdk");
        let dir = tmp.path().join("ZError.app/Contents/Frameworks");
        let exe = dir.join("ZError Helper (Renderer).app/Contents/MacOS/ZError Helper (Renderer)");
        let dev = tmp.path().join("target/debug/zerror");
        let create = |path: &Path| {
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, b"test").unwrap();
        };
        create(&framework_binary(&sdk));
        assert_eq!(
            resolve_framework_binary(Some(&dev), None, || Some(sdk.clone())).unwrap(),
            framework_binary(&sdk)
        );
        let no_sdk = || panic!("安装包不能查找开发 SDK");
        assert!(resolve_framework_binary(Some(&exe), None, no_sdk).is_err());
        create(&framework_binary(&dir));
        assert_eq!(
            resolve_framework_binary(Some(&exe), None, no_sdk).unwrap(),
            framework_binary(&dir)
        );
    }
}
