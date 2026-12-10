//! Playlist files (.m3u / .m3u8) for the player.
//!
//! The UI builds and parses the text; this side only touches the disk, with
//! two rules: never overwrite without an explicit confirmation, and never read
//! an unreasonably large file.

use std::path::Path;

pub const MAX_PLAYLIST_BYTES: u64 = 4 * 1024 * 1024;

#[derive(Debug, PartialEq)]
pub enum PlaylistError {
    NotPlaylist,
    Exists,
    TooLarge(u64),
    Io(String),
}

impl std::fmt::Display for PlaylistError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            PlaylistError::NotPlaylist => write!(f, "Solo se admiten listas .m3u o .m3u8."),
            PlaylistError::Exists => {
                write!(f, "Ya existe una lista con ese nombre y no se sobrescribe.")
            }
            PlaylistError::TooLarge(n) => write!(
                f,
                "La lista es demasiado grande ({} bytes; máximo {}).",
                n, MAX_PLAYLIST_BYTES
            ),
            PlaylistError::Io(e) => write!(f, "{}", e),
        }
    }
}

pub fn is_playlist_path(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .as_deref(),
        Some("m3u") | Some("m3u8")
    )
}

/// Writes `text` to `path`. An existing file is only replaced when `overwrite`
/// is true, which the UI sends only after the user confirmed it.
pub fn write_playlist(path: &Path, text: &str, overwrite: bool) -> Result<(), PlaylistError> {
    if !is_playlist_path(path) {
        return Err(PlaylistError::NotPlaylist);
    }
    if path.exists() && !overwrite {
        return Err(PlaylistError::Exists);
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| PlaylistError::Io(e.to_string()))?;
    }
    // UTF-8 with BOM: Windows players and Explorer detect the encoding from it.
    let mut bytes = Vec::with_capacity(text.len() + 3);
    bytes.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
    bytes.extend_from_slice(text.as_bytes());
    std::fs::write(path, bytes).map_err(|e| PlaylistError::Io(e.to_string()))
}

pub fn read_playlist(path: &Path) -> Result<String, PlaylistError> {
    if !is_playlist_path(path) {
        return Err(PlaylistError::NotPlaylist);
    }
    let meta = std::fs::metadata(path).map_err(|e| PlaylistError::Io(e.to_string()))?;
    if meta.len() > MAX_PLAYLIST_BYTES {
        return Err(PlaylistError::TooLarge(meta.len()));
    }
    let bytes = std::fs::read(path).map_err(|e| PlaylistError::Io(e.to_string()))?;
    Ok(decode_playlist(&bytes))
}

/// UTF-8 (with or without BOM) or, failing that, Windows-1252, which is what
/// older Winamp and Explorer wrote for `.m3u`.
pub fn decode_playlist(bytes: &[u8]) -> String {
    let body = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    match std::str::from_utf8(body) {
        Ok(s) => s.to_string(),
        Err(_) => body.iter().map(|&b| cp1252_char(b)).collect(),
    }
}

fn cp1252_char(b: u8) -> char {
    // The 0x80..0x9F range differs from Latin-1; the rest maps one to one.
    const HIGH: [char; 32] = [
        '€', '\u{81}', '‚', 'ƒ', '„', '…', '†', '‡', 'ˆ', '‰', 'Š', '‹', 'Œ', '\u{8D}', 'Ž',
        '\u{8F}', '\u{90}', '‘', '’', '“', '”', '•', '–', '—', '˜', '™', 'š', '›', 'œ', '\u{9D}',
        'ž', 'Ÿ',
    ];
    if (0x80..=0x9F).contains(&b) {
        HIGH[(b - 0x80) as usize]
    } else {
        b as char
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// One folder per test: the tests run in parallel and each removes its own.
    fn temp_dir(label: &str) -> std::path::PathBuf {
        let dir =
            std::env::temp_dir().join(format!("rayao-playlists-{}-{}", std::process::id(), label));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn only_m3u_extensions_are_playlists() {
        assert!(is_playlist_path(Path::new("a.m3u")));
        assert!(is_playlist_path(Path::new("b.M3U8")));
        assert!(!is_playlist_path(Path::new("c.txt")));
        assert!(!is_playlist_path(Path::new("d")));
    }

    #[test]
    fn write_refuses_to_overwrite_unless_confirmed() {
        let dir = temp_dir("overwrite");
        let p = dir.join("lista.m3u8");
        write_playlist(&p, "#EXTM3U\n", false).unwrap();
        assert_eq!(
            write_playlist(&p, "otra\n", false),
            Err(PlaylistError::Exists)
        );
        assert_eq!(
            read_playlist(&p).unwrap(),
            "#EXTM3U\n",
            "the first content survives"
        );
        write_playlist(&p, "otra\n", true).unwrap();
        assert_eq!(read_playlist(&p).unwrap(), "otra\n");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn write_rejects_other_extensions_and_adds_a_bom() {
        let dir = temp_dir("bom");
        assert_eq!(
            write_playlist(&dir.join("x.txt"), "a", false),
            Err(PlaylistError::NotPlaylist)
        );
        let p = dir.join("l.m3u8");
        write_playlist(&p, "#EXTM3U\nC:\\a\\ñ.flac\n", false).unwrap();
        let raw = std::fs::read(&p).unwrap();
        assert_eq!(&raw[..3], &[0xEF, 0xBB, 0xBF]);
        assert_eq!(
            read_playlist(&p).unwrap(),
            "#EXTM3U\nC:\\a\\ñ.flac\n",
            "the BOM is stripped on read"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn read_enforces_the_size_limit() {
        let dir = temp_dir("limit");
        let p = dir.join("grande.m3u");
        std::fs::write(&p, vec![b'a'; (MAX_PLAYLIST_BYTES + 1) as usize]).unwrap();
        assert!(matches!(read_playlist(&p), Err(PlaylistError::TooLarge(_))));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn decode_falls_back_to_cp1252() {
        assert_eq!(decode_playlist(b"caf\xE9"), "café");
        assert_eq!(decode_playlist(b"\xEF\xBB\xBFcaf\xC3\xA9"), "café");
        assert_eq!(decode_playlist(b"\x93ok\x94"), "“ok”");
    }
}
