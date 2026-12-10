//! Which folders the webview may ask the shell to expose or write into. A folder
//! chosen as library root becomes readable through the asset protocol and editable
//! through the album commands, and the rip output folder is where the engine writes,
//! so a drive root, the user profile or a system folder must never qualify.

use crate::album::{comparable, is_within};
use std::path::{Component, Path, PathBuf};

/// The folders that are off limits, resolved once from the environment.
pub struct Protected {
    /// The user profile root (`C:\Users\name`); it and every ancestor are refused.
    pub profile: Option<PathBuf>,
    /// Windows, Program Files and ProgramData: they and everything below are refused.
    pub system_dirs: Vec<PathBuf>,
}

impl Protected {
    pub fn from_env() -> Protected {
        let mut system_dirs = Vec::new();
        for var in [
            "SystemRoot",
            "windir",
            "ProgramFiles",
            "ProgramFiles(x86)",
            "ProgramW6432",
            "ProgramData",
        ] {
            if let Some(v) = std::env::var_os(var) {
                system_dirs.push(PathBuf::from(v));
            }
        }
        Protected {
            profile: dirs::home_dir(),
            system_dirs,
        }
    }
}

/// Refuses folders the webview must not be able to pick. The existence of the folder
/// is not checked (an output folder may not exist yet).
pub fn check_user_folder_with(path: &Path, protected: &Protected) -> Result<(), String> {
    let refuse = |why: &str| Err(format!("No se puede usar esa carpeta: {why}."));
    if path.components().any(|c| matches!(c, Component::ParentDir)) {
        return refuse("la ruta contiene «..»");
    }
    let Some(parts) = comparable(path) else {
        return refuse("la ruta debe ser absoluta");
    };
    if parts.len() <= 1 {
        return refuse("es una unidad completa; elige una carpeta dentro de ella");
    }
    if let Some(profile) = &protected.profile {
        if is_within(profile, path) {
            return refuse("es tu carpeta de usuario o contiene tu carpeta de usuario");
        }
    }
    for dir in &protected.system_dirs {
        if is_within(path, dir) || is_within(dir, path) {
            return refuse("es una carpeta del sistema");
        }
    }
    Ok(())
}

/// `check_user_folder_with` against the real environment, also following links: a
/// junction inside an allowed place that leads to a protected one is refused.
pub fn check_user_folder(path: &Path) -> Result<(), String> {
    let protected = Protected::from_env();
    check_user_folder_with(path, &protected)?;
    if let Ok(real) = path.canonicalize() {
        check_user_folder_with(&real, &protected)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn protected() -> Protected {
        Protected {
            profile: Some(PathBuf::from(r"C:\Users\ana")),
            system_dirs: vec![
                PathBuf::from(r"C:\Windows"),
                PathBuf::from(r"C:\Program Files"),
                PathBuf::from(r"C:\Program Files (x86)"),
                PathBuf::from(r"C:\ProgramData"),
            ],
        }
    }

    fn refused(p: &str) -> bool {
        check_user_folder_with(Path::new(p), &protected()).is_err()
    }

    #[test]
    fn drive_roots_are_refused() {
        for p in [
            r"C:\",
            "C:",
            r"C:/",
            r"D:\",
            r"\\?\C:\",
            r"\\server\share",
            r"\\server\share\",
        ] {
            assert!(refused(p), "{p} was accepted");
        }
    }

    #[test]
    fn the_profile_root_and_its_ancestors_are_refused() {
        for p in [
            r"C:\Users\ana",
            r"c:\users\ANA\",
            r"C:\Users",
            r"C:/Users/ana/",
        ] {
            assert!(refused(p), "{p} was accepted");
        }
    }

    #[test]
    fn system_folders_and_everything_below_are_refused() {
        for p in [
            r"C:\Windows",
            r"C:\Windows\System32",
            r"c:\WINDOWS\\Temp",
            r"C:\Program Files",
            r"C:\Program Files\Some App\data",
            r"C:\Program Files (x86)",
            r"C:\ProgramData\Microsoft",
        ] {
            assert!(refused(p), "{p} was accepted");
        }
    }

    #[test]
    fn relative_and_traversing_paths_are_refused() {
        for p in [
            "",
            "Music",
            r"..\Music",
            r"C:Music",
            r"C:\Users\ana\Music\..\..",
            r"C:\Music\..\Windows",
        ] {
            assert!(refused(p), "{p:?} was accepted");
        }
    }

    #[test]
    fn ordinary_folders_are_accepted() {
        for p in [
            r"C:\Users\ana\Music",
            r"C:\Users\ana\Music\Rips\",
            r"D:\Music",
            r"E:\Rips\2026",
            r"C:\Windows2",
            r"C:\Users\ana2",
            r"\\nas\media\music",
        ] {
            assert!(
                check_user_folder_with(Path::new(p), &protected()).is_ok(),
                "{p} was refused"
            );
        }
    }

    #[test]
    fn the_real_environment_protects_the_real_profile_and_windows() {
        assert!(check_user_folder(Path::new(r"C:\")).is_err());
        if let Some(home) = dirs::home_dir() {
            assert!(check_user_folder(&home).is_err());
            assert!(check_user_folder(&home.join("Music")).is_ok());
        }
        if let Some(root) = std::env::var_os("SystemRoot") {
            assert!(check_user_folder(Path::new(&root)).is_err());
        }
    }

    #[test]
    fn a_link_into_a_protected_folder_is_refused() {
        // A junction under a temp folder pointing at the Windows directory.
        let Some(windir) = std::env::var_os("SystemRoot") else {
            return;
        };
        let base = std::env::temp_dir().join(format!("rayao-paths-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();
        let link = base.join("looks-harmless");
        let made = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&link)
            .arg(&windir)
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
        assert!(made, "the test needs to create a junction");
        assert!(check_user_folder(&link).is_err());
        let _ = std::fs::remove_dir(&link);
        let _ = std::fs::remove_dir_all(&base);
    }
}
