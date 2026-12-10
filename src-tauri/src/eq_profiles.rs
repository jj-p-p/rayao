//! Per-album equalizer profiles (ADR-0009, stage 1): a JSON file in the app's
//! local data with the profile of each album, the user's named presets and an
//! optional global profile. The file is written atomically (temp file + rename)
//! so a crash mid-write never leaves a half profile list behind.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::io::Write;
use std::path::{Path, PathBuf};

pub const BAND_COUNT: usize = 10;
pub const MIN_DB: f64 = -12.0;
pub const MAX_DB: f64 = 12.0;
/// APO / Peace configuration files are tiny; anything larger is not one.
pub const MAX_IMPORT_BYTES: u64 = 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EqProfile {
    pub name: String,
    pub preamp: f64,
    pub bands: Vec<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EqProfiles {
    #[serde(default)]
    pub by_album: BTreeMap<String, EqProfile>,
    #[serde(default)]
    pub presets: BTreeMap<String, EqProfile>,
    #[serde(default)]
    pub global: Option<EqProfile>,
}

fn clamp_db(x: f64) -> f64 {
    if !x.is_finite() {
        return 0.0;
    }
    (x.clamp(MIN_DB, MAX_DB) * 10.0).round() / 10.0
}

impl EqProfile {
    /// Ten finite bands within range, finite preamp, non-empty name.
    pub fn normalized(mut self, fallback_name: &str) -> EqProfile {
        self.bands.resize(BAND_COUNT, 0.0);
        for b in self.bands.iter_mut() {
            *b = clamp_db(*b);
        }
        self.preamp = clamp_db(self.preamp);
        if self.name.trim().is_empty() {
            self.name = fallback_name.to_string();
        }
        if let Some(s) = &self.source {
            if !matches!(s.as_str(), "manual" | "peace" | "apo") {
                self.source = None;
            }
        }
        self
    }
}

impl EqProfiles {
    pub fn normalized(self) -> EqProfiles {
        let by_album = self
            .by_album
            .into_iter()
            .filter(|(k, _)| !k.trim().is_empty())
            .map(|(k, v)| (k, v.normalized("Álbum")))
            .collect();
        let presets = self
            .presets
            .into_iter()
            .filter(|(k, _)| !k.trim().is_empty())
            .map(|(k, v)| {
                let name = k.clone();
                (k, EqProfile { name, ..v }.normalized("Preset"))
            })
            .collect();
        let global = self.global.map(|g| g.normalized("Global"));
        EqProfiles {
            by_album,
            presets,
            global,
        }
    }
}

/// Missing file = empty profiles; a corrupt file is an error the caller reports.
pub fn load(path: &Path) -> Result<EqProfiles, String> {
    match std::fs::read_to_string(path) {
        Ok(text) => serde_json::from_str::<EqProfiles>(&text)
            .map(EqProfiles::normalized)
            .map_err(|e| format!("eq-profiles.json ilegible: {e}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(EqProfiles::default()),
        Err(e) => Err(e.to_string()),
    }
}

/// Writes to `<path>.tmp` and renames over the target: readers never see a torn file.
pub fn save(path: &Path, profiles: &EqProfiles) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let text = serde_json::to_string_pretty(profiles).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.tmp");
    {
        let mut f = std::fs::File::create(&tmp).map_err(|e| e.to_string())?;
        f.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
        f.sync_all().map_err(|e| e.to_string())?;
    }
    if path.exists() {
        std::fs::remove_file(path).map_err(|e| e.to_string())?;
    }
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}

/// Where an export goes: the path the user chose in the save dialog, with `.txt`
/// added when the name has no extension. The bool says the name was changed, in which
/// case the dialog never asked about replacing that file.
pub fn apo_target(chosen: &Path) -> Result<(PathBuf, bool), String> {
    match chosen.extension().and_then(|e| e.to_str()) {
        None => {
            let mut name = chosen.as_os_str().to_os_string();
            name.push(".txt");
            Ok((PathBuf::from(name), true))
        }
        Some(e) if e.eq_ignore_ascii_case("txt") => Ok((chosen.to_path_buf(), false)),
        Some(_) => Err("La configuración de Equalizer APO debe guardarse como .txt.".into()),
    }
}

/// Writes an exported APO config. An existing file is replaced only with
/// `overwrite`, which the caller sets only when the native save dialog already asked
/// the user about that very file.
pub fn export_apo(path: &Path, text: &str, overwrite: bool) -> Result<(), String> {
    if !overwrite && path.exists() {
        return Err(format!("Ya existe {}; elige otro nombre.", path.display()));
    }
    if let Some(dir) = path.parent() {
        if !dir.as_os_str().is_empty() && !dir.exists() {
            return Err(format!("La carpeta no existe: {}", dir.display()));
        }
    }
    if overwrite {
        save_text(path, text)
    } else {
        // create_new: even a file that appears after the check is never replaced.
        let mut f = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(path)
            .map_err(|e| e.to_string())?;
        f.write_all(text.as_bytes()).map_err(|e| e.to_string())
    }
}

/// Atomic replace of `path` with `text` (temp file in the same folder, then rename).
fn save_text(path: &Path, text: &str) -> Result<(), String> {
    let mut tmp = path.as_os_str().to_os_string();
    tmp.push(".rayao-tmp");
    let tmp = PathBuf::from(tmp);
    std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        e.to_string()
    })
}

/// Reads a `.txt` APO / Peace file (bounded) for the importer.
pub fn read_import(path: &Path) -> Result<String, String> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase());
    if ext.as_deref() != Some("txt") {
        return Err("Solo se importan archivos .txt de Equalizer APO o Peace.".into());
    }
    let meta = std::fs::metadata(path).map_err(|e| e.to_string())?;
    if meta.len() > MAX_IMPORT_BYTES {
        return Err("El archivo es demasiado grande para ser una configuración de APO.".into());
    }
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    Ok(String::from_utf8_lossy(&bytes).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp_dir(tag: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("rayao-eq-{}-{}", tag, std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn profile(v: f64) -> EqProfile {
        EqProfile {
            name: "p".into(),
            preamp: v,
            bands: vec![v; BAND_COUNT],
            source: None,
        }
    }

    #[test]
    fn normalized_clamps_pads_and_names() {
        let p = EqProfile {
            name: "  ".into(),
            preamp: 40.0,
            bands: vec![f64::NAN, -30.0, 3.14321],
            source: Some("weird".into()),
        }
        .normalized("Fallback");
        assert_eq!(p.name, "Fallback");
        assert_eq!(p.preamp, MAX_DB);
        assert_eq!(p.bands.len(), BAND_COUNT);
        assert_eq!(p.bands[0], 0.0, "NaN becomes 0");
        assert_eq!(p.bands[1], MIN_DB);
        assert_eq!(p.bands[2], 3.1, "rounded to a tenth");
        assert_eq!(p.bands[9], 0.0, "padded");
        assert_eq!(p.source, None, "unknown source dropped");
    }

    #[test]
    fn save_then_load_round_trips_and_leaves_no_temp_file() {
        let d = tmp_dir("rt");
        let path = d.join("eq-profiles.json");
        let mut profiles = EqProfiles::default();
        profiles.by_album.insert("abc".into(), profile(3.0));
        profiles.presets.insert("Mío".into(), profile(-2.0));
        profiles.global = Some(profile(1.0));
        save(&path, &profiles).unwrap();
        assert!(!path.with_extension("json.tmp").exists());
        let back = load(&path).unwrap();
        assert_eq!(back, profiles.clone().normalized());
        // second save overwrites atomically
        profiles.global = None;
        save(&path, &profiles).unwrap();
        assert_eq!(load(&path).unwrap().global, None);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn load_missing_is_empty_and_corrupt_is_an_error() {
        let d = tmp_dir("load");
        assert_eq!(load(&d.join("nope.json")).unwrap(), EqProfiles::default());
        let bad = d.join("bad.json");
        std::fs::write(&bad, "{not json").unwrap();
        assert!(load(&bad).is_err());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn load_normalizes_and_drops_empty_keys() {
        let d = tmp_dir("norm");
        let p = d.join("eq-profiles.json");
        std::fs::write(&p, r#"{"byAlbum":{"":{"name":"x","preamp":0,"bands":[]},"a":{"name":"","preamp":99,"bands":[1,2]}},"presets":{"Rock":{"name":"ignored","preamp":0,"bands":[]}}}"#).unwrap();
        let loaded = load(&p).unwrap();
        assert_eq!(loaded.by_album.len(), 1);
        let a = &loaded.by_album["a"];
        assert_eq!(a.preamp, MAX_DB);
        assert_eq!(a.bands.len(), BAND_COUNT);
        assert_eq!(a.name, "Álbum");
        assert_eq!(
            loaded.presets["Rock"].name, "Rock",
            "preset name follows its key"
        );
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn export_refuses_to_overwrite_and_needs_an_existing_folder() {
        let d = tmp_dir("export");
        let f = d.join("config.txt");
        export_apo(&f, "Preamp: -1 dB\n", false).unwrap();
        assert_eq!(std::fs::read_to_string(&f).unwrap(), "Preamp: -1 dB\n");
        let err = export_apo(&f, "x", false).unwrap_err();
        assert!(err.contains("Ya existe"));
        assert_eq!(std::fs::read_to_string(&f).unwrap(), "Preamp: -1 dB\n");
        assert!(export_apo(&d.join("missing").join("config.txt"), "x", true).is_err());
        // Replacing is possible only when the dialog confirmed it.
        export_apo(&f, "Preamp: -2 dB\n", true).unwrap();
        assert_eq!(std::fs::read_to_string(&f).unwrap(), "Preamp: -2 dB\n");
        assert!(!d.join("config.txt.rayao-tmp").exists());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn export_target_is_a_txt_file() {
        let (p, changed) = apo_target(Path::new(r"C:\x\config")).unwrap();
        assert_eq!(p, PathBuf::from(r"C:\x\config.txt"));
        assert!(
            changed,
            "an added extension means the dialog did not vet that name"
        );
        let (p, changed) = apo_target(Path::new(r"C:\x\Config.TXT")).unwrap();
        assert_eq!(p, PathBuf::from(r"C:\x\Config.TXT"));
        assert!(!changed);
        for bad in [r"C:\x\run.bat", r"C:\x\a.exe", r"C:\x\a.lnk"] {
            assert!(apo_target(Path::new(bad)).is_err(), "{bad}");
        }
    }

    #[test]
    fn read_import_checks_extension_and_size() {
        let d = tmp_dir("import");
        let ok = d.join("config.txt");
        std::fs::write(&ok, "Filter 1: ON PK Fc 1000 Hz Gain -3 dB Q 1.41").unwrap();
        assert!(read_import(&ok).unwrap().contains("PK"));
        let wrong = d.join("config.json");
        std::fs::write(&wrong, "x").unwrap();
        assert!(read_import(&wrong).is_err());
        let big = d.join("big.txt");
        std::fs::write(&big, vec![b'x'; (MAX_IMPORT_BYTES + 1) as usize]).unwrap();
        assert!(read_import(&big).is_err());
        let _ = std::fs::remove_dir_all(&d);
    }
}
