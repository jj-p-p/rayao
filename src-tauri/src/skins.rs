//! Installed Winamp skins: `<app local data>/skins/` holds the `.wsz` archives and a
//! `skins.json` manifest (name, origin, md5, date). The store never deletes: removing
//! a skin moves it to `skins/.papelera/`, and emptying the bin is a separate, explicit
//! action. Downloads happen in the webview (the museum CDN allows CORS); the shell only
//! validates and stores bytes.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Component, Path, PathBuf};

pub const MAX_SKIN_BYTES: u64 = 20 * 1024 * 1024;
pub const TRASH_DIR: &str = ".papelera";
const MANIFEST: &str = "skins.json";
const MAX_NAME_CHARS: usize = 80;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SkinInfo {
    /// Display name (the museum's filename without extension, or the imported file's stem).
    pub name: String,
    /// File name inside the skins folder (unique).
    pub file: String,
    pub size_bytes: u64,
    /// ISO-8601 UTC timestamp of installation.
    pub added_at: String,
    /// Museum md5 when the skin came from the museum.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub md5: Option<String>,
    /// "museum" or "import".
    pub source: String,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Manifest {
    #[serde(default)]
    skins: BTreeMap<String, SkinInfo>,
}

#[derive(Debug, thiserror::Error)]
pub enum SkinError {
    #[error("{0}")]
    Invalid(String),
    #[error("io: {0}")]
    Io(#[from] std::io::Error),
    #[error("manifest: {0}")]
    Json(#[from] serde_json::Error),
}

pub type Result<T> = std::result::Result<T, SkinError>;

/// A file name that is safe on Windows and keeps the skin recognizable: only
/// letters, digits, space, dot, dash and underscore; no leading dots; bounded
/// length; always `.wsz`. Empty input becomes "skin.wsz".
pub fn sanitize_file_name(name: &str) -> String {
    let stem = name
        .trim()
        .trim_end_matches(".wsz")
        .trim_end_matches(".WSZ")
        .trim_end_matches(".zip")
        .trim_end_matches(".ZIP");
    let mut out = String::new();
    let mut last_space = false;
    let mut prev_alnum = false;
    for c in stem.chars() {
        let keep =
            c.is_alphanumeric() || (c == '.' && prev_alnum) || c == '-' || c == '_' || c == ' ';
        let c = if keep { c } else { ' ' };
        prev_alnum = c.is_alphanumeric();
        if c == ' ' {
            if !last_space && !out.is_empty() {
                out.push(' ');
            }
            last_space = true;
        } else {
            out.push(c);
            last_space = false;
        }
        if out.chars().count() >= MAX_NAME_CHARS {
            break;
        }
    }
    // Windows drops trailing dots and spaces when it opens a file, so they must not
    // survive: `CON. ` would otherwise reach the device named CON.
    let out = out
        .trim()
        .trim_start_matches('.')
        .trim_end_matches(['.', ' '])
        .trim()
        .to_string();
    let out = if out.is_empty() {
        "skin".to_string()
    } else {
        avoid_device_name(out)
    };
    format!("{out}.wsz")
}

/// Whether Windows treats `name` (the part before the first dot, ignoring trailing
/// spaces) as a legacy DOS device: CON, PRN, AUX, NUL, COM1-9, LPT1-9 (also the
/// superscript digits), in any case and with any extension.
pub fn is_reserved_device_name(name: &str) -> bool {
    let base = name.split('.').next().unwrap_or("").trim_end_matches(' ');
    let upper = base.to_uppercase();
    if matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL") {
        return true;
    }
    let digits = |prefix: &str| {
        upper.strip_prefix(prefix).is_some_and(|d| {
            matches!(
                d,
                "1" | "2"
                    | "3"
                    | "4"
                    | "5"
                    | "6"
                    | "7"
                    | "8"
                    | "9"
                    | "\u{b9}"
                    | "\u{b2}"
                    | "\u{b3}"
            )
        })
    };
    digits("COM") || digits("LPT")
}

/// Appends `_` to the device-name part so the file is an ordinary one: `CON` becomes
/// `CON_`, `nul.txt` becomes `nul_.txt`.
fn avoid_device_name(name: String) -> String {
    if !is_reserved_device_name(&name) {
        return name;
    }
    match name.split_once('.') {
        Some((base, rest)) => format!("{}_.{rest}", base.trim_end_matches(' ')),
        None => format!("{}_", name.trim_end_matches(' ')),
    }
}

/// A skin is a ZIP archive: local file header `PK\x03\x04` or, for an archive that
/// is only a central directory, `PK\x05\x06`.
pub fn looks_like_zip(bytes: &[u8]) -> bool {
    bytes.starts_with(b"PK\x03\x04") || bytes.starts_with(b"PK\x05\x06")
}

/// Decodes the percent-encoding the UI applies to header values (names may carry
/// characters that are not valid in HTTP headers). Invalid sequences are kept as-is.
pub fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = &input[i + 1..i + 3];
            if let Ok(v) = u8::from_str_radix(hex, 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// `name.wsz`, `name (2).wsz`, `name (3).wsz`... whichever does not exist yet.
pub fn unique_file(dir: &Path, file: &str) -> String {
    if !dir.join(file).exists() {
        return file.to_string();
    }
    let stem = file.trim_end_matches(".wsz");
    for n in 2..1000 {
        let candidate = format!("{stem} ({n}).wsz");
        if !dir.join(&candidate).exists() {
            return candidate;
        }
    }
    format!("{stem} ({}).wsz", now_iso().replace([':', '.'], "-"))
}

fn now_iso() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    // Civil date from days since epoch (Howard Hinnant's algorithm), no crates.
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z",
        rem / 3600,
        (rem % 3600) / 60,
        rem % 60
    )
}

pub struct SkinStore {
    dir: PathBuf,
}

impl SkinStore {
    pub fn new(dir: PathBuf) -> Self {
        SkinStore { dir }
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    fn trash_dir(&self) -> PathBuf {
        self.dir.join(TRASH_DIR)
    }

    fn manifest_path(&self) -> PathBuf {
        self.dir.join(MANIFEST)
    }

    fn load_manifest(&self) -> Manifest {
        match std::fs::read_to_string(self.manifest_path()) {
            Ok(text) => match serde_json::from_str(&text) {
                Ok(m) => m,
                Err(e) => {
                    eprintln!("skins.json ilegible, se reconstruye desde los archivos: {e}");
                    Manifest::default()
                }
            },
            Err(_) => Manifest::default(),
        }
    }

    fn save_manifest(&self, m: &Manifest) -> Result<()> {
        std::fs::create_dir_all(&self.dir)?;
        std::fs::write(self.manifest_path(), serde_json::to_string_pretty(m)?)?;
        Ok(())
    }

    /// Installed skins whose file still exists, newest first.
    pub fn list(&self) -> Vec<SkinInfo> {
        let m = self.load_manifest();
        let mut out: Vec<SkinInfo> = m
            .skins
            .into_values()
            .filter(|s| self.dir.join(&s.file).exists())
            .collect();
        out.sort_by(|a, b| b.added_at.cmp(&a.added_at).then(a.name.cmp(&b.name)));
        out
    }

    /// Skins in the bin (files only; their manifest entries were kept under the trash key).
    pub fn list_trash(&self) -> Vec<SkinInfo> {
        let m = self.load_manifest();
        let trash = self.trash_dir();
        let mut out: Vec<SkinInfo> = m
            .skins
            .into_values()
            .filter(|s| trash.join(&s.file).exists() && !self.dir.join(&s.file).exists())
            .collect();
        out.sort_by(|a, b| a.name.cmp(&b.name));
        out
    }

    /// Validates and stores bytes received from the UI (museum download). When `md5`
    /// is given (the museum names every skin by the MD5 of its bytes) the bytes must
    /// hash to it, so a corrupt or swapped download is never stored.
    pub fn save_bytes(&self, name: &str, md5: Option<&str>, bytes: &[u8]) -> Result<SkinInfo> {
        validate_bytes(bytes)?;
        if let Some(expected) = md5 {
            if !is_md5(expected) {
                return Err(SkinError::Invalid(
                    "La huella de la skin no es válida.".into(),
                ));
            }
            if !crate::md5::md5_hex(bytes).eq_ignore_ascii_case(expected) {
                return Err(SkinError::Invalid(
                    "La descarga no coincide con la huella de la skin; no se guardó.".into(),
                ));
            }
        }
        std::fs::create_dir_all(&self.dir)?;
        let wanted = match md5 {
            Some(h) if is_md5(h) => format!("{}.wsz", h.to_ascii_lowercase()),
            _ => sanitize_file_name(name),
        };
        let file = unique_file(&self.dir, &wanted);
        std::fs::write(self.dir.join(&file), bytes)?;
        let info = SkinInfo {
            name: display_name(name, &file),
            file: file.clone(),
            size_bytes: bytes.len() as u64,
            added_at: now_iso(),
            md5: md5.filter(|h| is_md5(h)).map(|h| h.to_ascii_lowercase()),
            source: if md5.is_some() {
                "museum".into()
            } else {
                "import".into()
            },
        };
        let mut m = self.load_manifest();
        m.skins.insert(file, info.clone());
        self.save_manifest(&m)?;
        Ok(info)
    }

    /// Copies a local `.wsz`/`.zip` into the store with the same validations.
    pub fn import(&self, path: &Path) -> Result<SkinInfo> {
        let ext = path
            .extension()
            .map(|e| e.to_string_lossy().to_ascii_lowercase())
            .unwrap_or_default();
        if ext != "wsz" && ext != "zip" {
            return Err(SkinError::Invalid(
                "Solo se aceptan skins .wsz o .zip.".into(),
            ));
        }
        let size = std::fs::metadata(path)?.len();
        if size > MAX_SKIN_BYTES {
            return Err(SkinError::Invalid(
                "La skin supera el máximo de 20 MB.".into(),
            ));
        }
        let bytes = std::fs::read(path)?;
        let stem = path
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| "skin".into());
        self.save_bytes(&stem, None, &bytes)
    }

    pub fn read(&self, file: &str) -> Result<Vec<u8>> {
        let path = self.safe_path(&self.dir, file)?;
        let size = std::fs::metadata(&path)?.len();
        if size > MAX_SKIN_BYTES {
            return Err(SkinError::Invalid(
                "La skin supera el máximo de 20 MB.".into(),
            ));
        }
        let bytes = std::fs::read(path)?;
        // Skins installed by an older version were not inspected on the way in.
        validate_bytes(&bytes)?;
        Ok(bytes)
    }

    /// Moves a skin to the bin. Never deletes.
    pub fn trash(&self, file: &str) -> Result<()> {
        let from = self.safe_path(&self.dir, file)?;
        let trash = self.trash_dir();
        std::fs::create_dir_all(&trash)?;
        let target = trash.join(unique_file(&trash, file));
        std::fs::rename(&from, &target)?;
        if target.file_name().map(|n| n.to_string_lossy()) != Some(file.into()) {
            // Keep the manifest key in sync with the actual file name in the bin.
            let mut m = self.load_manifest();
            if let Some(mut info) = m.skins.remove(file) {
                info.file = target.file_name().unwrap().to_string_lossy().into_owned();
                m.skins.insert(info.file.clone(), info);
                self.save_manifest(&m)?;
            }
        }
        Ok(())
    }

    /// Brings a skin back from the bin.
    pub fn restore(&self, file: &str) -> Result<SkinInfo> {
        let from = self.safe_path(&self.trash_dir(), file)?;
        let target_name = unique_file(&self.dir, file);
        std::fs::rename(&from, self.dir.join(&target_name))?;
        let mut m = self.load_manifest();
        let mut info = m.skins.remove(file).unwrap_or_else(|| SkinInfo {
            name: display_name("", file),
            file: file.to_string(),
            size_bytes: 0,
            added_at: now_iso(),
            md5: None,
            source: "import".into(),
        });
        info.file = target_name.clone();
        info.size_bytes = std::fs::metadata(self.dir.join(&target_name))
            .map(|m| m.len())
            .unwrap_or(info.size_bytes);
        m.skins.insert(target_name, info.clone());
        self.save_manifest(&m)?;
        Ok(info)
    }

    /// Deletes everything in the bin: the only destructive operation, and explicit.
    pub fn empty_trash(&self) -> Result<usize> {
        let trash = self.trash_dir();
        let mut n = 0;
        if trash.exists() {
            for entry in std::fs::read_dir(&trash)? {
                let entry = entry?;
                if entry.path().is_file() {
                    std::fs::remove_file(entry.path())?;
                    n += 1;
                }
            }
        }
        let mut m = self.load_manifest();
        m.skins.retain(|f, _| self.dir.join(f).exists());
        self.save_manifest(&m)?;
        Ok(n)
    }

    /// Only plain file names inside the given folder: a single normal path component,
    /// so no separators, traversal, drive prefixes (`C:x.wsz` makes `join` leave the
    /// base), alternate data streams or device names.
    fn safe_path(&self, base: &Path, file: &str) -> Result<PathBuf> {
        let invalid = || SkinError::Invalid("Nombre de skin no válido.".into());
        let mut parts = Path::new(file).components();
        let single_normal = matches!(
            (parts.next(), parts.next()),
            (Some(Component::Normal(n)), None) if n == std::ffi::OsStr::new(file)
        );
        if !single_normal
            || file.contains([':', '/', '\\'])
            || file.contains("..")
            || is_reserved_device_name(file)
        {
            return Err(invalid());
        }
        let path = base.join(file);
        if path.parent() != Some(base) {
            return Err(invalid());
        }
        if !path.is_file() {
            return Err(SkinError::Invalid(format!("No existe la skin {file}.")));
        }
        Ok(path)
    }
}

fn validate_bytes(bytes: &[u8]) -> Result<()> {
    if bytes.is_empty() {
        return Err(SkinError::Invalid("La skin está vacía.".into()));
    }
    if bytes.len() as u64 > MAX_SKIN_BYTES {
        return Err(SkinError::Invalid(
            "La skin supera el máximo de 20 MB.".into(),
        ));
    }
    if !looks_like_zip(bytes) {
        return Err(SkinError::Invalid(
            "El archivo no es una skin de Winamp (no es un ZIP).".into(),
        ));
    }
    crate::zipcheck::validate(bytes).map_err(SkinError::Invalid)
}

fn is_md5(s: &str) -> bool {
    s.len() == 32 && s.chars().all(|c| c.is_ascii_hexdigit())
}

fn display_name(name: &str, file: &str) -> String {
    let n = name
        .trim()
        .trim_end_matches(".wsz")
        .trim_end_matches(".zip")
        .trim();
    if n.is_empty() {
        file.trim_end_matches(".wsz").to_string()
    } else {
        n.chars().take(MAX_NAME_CHARS).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Tests run in parallel: every store gets its own folder (pid + counter), otherwise
    // two tests would write the same skins.json at once.
    static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

    fn temp_store() -> SkinStore {
        let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let dir = std::env::temp_dir().join(format!("rayao-skins-{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        SkinStore::new(dir)
    }

    fn zip() -> Vec<u8> {
        crate::zipcheck::fixtures::small_skin()
    }

    #[test]
    fn sanitize_keeps_readable_names_and_strips_danger() {
        assert_eq!(
            sanitize_file_name("Metallica Black.wsz"),
            "Metallica Black.wsz"
        );
        assert_eq!(sanitize_file_name("..\\..\\evil/skin"), "evil skin.wsz");
        assert_eq!(
            sanitize_file_name("  weird:name*?<>|\"  "),
            "weird name.wsz"
        );
        assert_eq!(sanitize_file_name(""), "skin.wsz");
        assert_eq!(sanitize_file_name("...."), "skin.wsz");
        assert_eq!(sanitize_file_name("Año Nuevo.ZIP"), "Año Nuevo.wsz");
        let long = "a".repeat(500);
        assert!(sanitize_file_name(&long).chars().count() <= MAX_NAME_CHARS + 4);
    }

    #[test]
    fn zip_signature_is_required() {
        assert!(looks_like_zip(b"PK\x03\x04rest"));
        assert!(looks_like_zip(b"PK\x05\x06"));
        assert!(!looks_like_zip(b"PK\x07\x08"));
        assert!(!looks_like_zip(b"<html>"));
        assert!(!looks_like_zip(b""));
    }

    #[test]
    fn percent_decode_handles_utf8_and_leaves_bad_sequences() {
        assert_eq!(percent_decode("A%C3%B1o%20Nuevo"), "Año Nuevo");
        assert_eq!(percent_decode("plain"), "plain");
        assert_eq!(percent_decode("bad%zz%2"), "bad%zz%2");
        assert_eq!(percent_decode("%"), "%");
    }

    #[test]
    fn save_validates_and_never_overwrites() {
        let store = temp_store();
        let a = store.save_bytes("Cool Skin", None, &zip()).unwrap();
        let b = store.save_bytes("Cool Skin", None, &zip()).unwrap();
        assert_eq!(a.file, "Cool Skin.wsz");
        assert_eq!(b.file, "Cool Skin (2).wsz");
        assert_eq!(store.list().len(), 2);
        assert!(matches!(
            store.save_bytes("x", None, b"not a zip"),
            Err(SkinError::Invalid(_))
        ));
        assert!(matches!(
            store.save_bytes("x", None, b""),
            Err(SkinError::Invalid(_))
        ));
        let hash = crate::md5::md5_hex(&zip());
        let m = store
            .save_bytes("From Museum", Some(&hash.to_ascii_uppercase()), &zip())
            .unwrap();
        assert_eq!(m.file, format!("{hash}.wsz"));
        assert_eq!(m.source, "museum");
        assert_eq!(m.name, "From Museum");
        assert_eq!(m.md5.as_deref(), Some(hash.as_str()));
    }

    #[test]
    fn a_download_that_does_not_match_its_md5_is_not_stored() {
        let store = temp_store();
        let wrong = "0123456789abcdef0123456789abcdef";
        let err = store.save_bytes("Museum", Some(wrong), &zip()).unwrap_err();
        assert!(err.to_string().contains("no coincide"), "{err}");
        // A malformed hash is refused too instead of being treated as "no hash".
        let err = store.save_bytes("Odd", Some("nothex"), &zip()).unwrap_err();
        assert!(err.to_string().contains("huella"), "{err}");
        assert!(store.list().is_empty());
        let stored: Vec<_> = std::fs::read_dir(store.dir())
            .map(|d| d.flatten().map(|e| e.file_name()).collect())
            .unwrap_or_default();
        assert!(stored.is_empty(), "nothing may be written: {stored:?}");
    }

    #[test]
    fn a_zip_bomb_is_neither_stored_nor_readable() {
        use crate::zipcheck::fixtures::{build, deflated_zeros};
        let store = temp_store();
        let bomb = build(&[deflated_zeros("big.bmp", 1 + 258 * 284_000)]);
        assert!(bomb.len() < 1024 * 1024);
        assert!(store.save_bytes("Bomb", None, &bomb).is_err());
        assert!(store.list().is_empty());
        // One that is already in the store (installed by an older version) is not served.
        std::fs::create_dir_all(store.dir()).unwrap();
        std::fs::write(store.dir().join("old.wsz"), &bomb).unwrap();
        assert!(store.read("old.wsz").is_err());
        // The import path goes through the same validation.
        let src = store.dir().join("src.zip");
        std::fs::write(&src, &bomb).unwrap();
        assert!(store.import(&src).is_err());
    }

    #[test]
    fn import_checks_extension_and_size() {
        let store = temp_store();
        let dir = store.dir().join("src");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("song.flac"), zip()).unwrap();
        assert!(matches!(
            store.import(&dir.join("song.flac")),
            Err(SkinError::Invalid(_))
        ));
        std::fs::write(dir.join("Retro.zip"), zip()).unwrap();
        let info = store.import(&dir.join("Retro.zip")).unwrap();
        assert_eq!(info.file, "Retro.wsz");
        assert_eq!(info.source, "import");
        assert_eq!(store.read("Retro.wsz").unwrap(), zip());
    }

    #[test]
    fn trash_and_restore_keep_the_file() {
        let store = temp_store();
        let info = store.save_bytes("Gone", None, &zip()).unwrap();
        store.trash(&info.file).unwrap();
        assert!(store.list().is_empty());
        assert_eq!(store.list_trash().len(), 1);
        assert!(store.dir().join(TRASH_DIR).join("Gone.wsz").exists());
        assert!(matches!(store.read("Gone.wsz"), Err(SkinError::Invalid(_))));
        let back = store.restore("Gone.wsz").unwrap();
        assert_eq!(back.file, "Gone.wsz");
        assert_eq!(store.list().len(), 1);
        assert!(store.list_trash().is_empty());
        store.trash("Gone.wsz").unwrap();
        assert_eq!(store.empty_trash().unwrap(), 1);
        assert!(!store.dir().join(TRASH_DIR).join("Gone.wsz").exists());
    }

    #[test]
    fn a_drive_relative_name_is_refused_even_when_such_a_file_exists() {
        // `Path::join("C:x.wsz")` replaces the base on Windows, so the check must
        // reject the name itself, before any file system lookup.
        let store = temp_store();
        std::fs::create_dir_all(store.dir()).unwrap();
        std::fs::write(store.dir().join("ok.wsz"), zip()).unwrap();
        assert_eq!(store.read("ok.wsz").unwrap(), zip());
        let err = store.read("C:ok.wsz").unwrap_err();
        assert_eq!(err.to_string(), "Nombre de skin no válido.");
    }

    #[test]
    fn sanitize_suffixes_reserved_device_names() {
        assert_eq!(sanitize_file_name("CON"), "CON_.wsz");
        assert_eq!(sanitize_file_name("con.wsz"), "con_.wsz");
        assert_eq!(sanitize_file_name("nul.txt"), "nul_.txt.wsz");
        assert_eq!(sanitize_file_name("Prn"), "Prn_.wsz");
        assert_eq!(sanitize_file_name("AUX"), "AUX_.wsz");
        assert_eq!(sanitize_file_name("COM1"), "COM1_.wsz");
        assert_eq!(sanitize_file_name("lpt9.skin"), "lpt9_.skin.wsz");
        assert_eq!(sanitize_file_name("CON. "), "CON_.wsz");
        assert_eq!(sanitize_file_name("con ."), "con_.wsz");
        // Lookalikes that are fine stay untouched.
        assert_eq!(sanitize_file_name("COM0"), "COM0.wsz");
        assert_eq!(sanitize_file_name("Console"), "Console.wsz");
        assert_eq!(sanitize_file_name("COM10"), "COM10.wsz");
    }

    #[test]
    fn file_names_cannot_escape_the_store() {
        let store = temp_store();
        std::fs::create_dir_all(store.dir()).unwrap();
        // The rejection must come from the name check itself, not from "file not
        // found": a missing check would let "../x.wsz" reach the file system.
        for bad in [
            "../x.wsz",
            "..\\x.wsz",
            "a/b.wsz",
            "",
            "a\\..\\b",
            "C:x.wsz",
            "x.wsz:stream",
            "\\\\?\\C:\\x.wsz",
            ".",
            "CON",
        ] {
            for r in [store.read(bad).map(|_| ()), store.trash(bad)] {
                match r {
                    Err(SkinError::Invalid(msg)) => {
                        assert_eq!(msg, "Nombre de skin no válido.", "{bad}")
                    }
                    other => panic!("{bad}: {other:?}"),
                }
            }
        }
    }
}
