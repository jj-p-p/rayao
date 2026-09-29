//! Minimal FLAC metadata reader, written in-house (no audio decoding).
//!
//! Reads the `fLaC` marker and the metadata blocks that precede the audio:
//! STREAMINFO (sample rate, channels, bit depth, total samples), VORBIS_COMMENT
//! (the tags) and PICTURE (cover art). It never touches the audio frames, so
//! opening a 40 MB file costs a few kilobytes of I/O. Corrupt or truncated
//! input yields an error, never a panic.

use std::collections::BTreeMap;
use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::Path;

const BLOCK_STREAMINFO: u8 = 0;
const BLOCK_VORBIS_COMMENT: u8 = 4;
const BLOCK_PICTURE: u8 = 6;
/// Cover art larger than this is ignored (a corrupt length field would otherwise
/// make us allocate gigabytes).
const MAX_PICTURE_BYTES: u32 = 32 * 1024 * 1024;
const MAX_COMMENT_BYTES: u32 = 16 * 1024 * 1024;
const PICTURE_TYPE_FRONT_COVER: u32 = 3;

#[derive(Debug, Clone, PartialEq)]
pub struct StreamInfo {
    pub sample_rate: u32,
    pub channels: u8,
    pub bits_per_sample: u8,
    pub total_samples: u64,
}

impl StreamInfo {
    pub fn duration_seconds(&self) -> f64 {
        if self.sample_rate == 0 {
            return 0.0;
        }
        self.total_samples as f64 / self.sample_rate as f64
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Picture {
    pub picture_type: u32,
    pub mime: String,
    pub data: Vec<u8>,
}

/// Everything Rayao needs from a FLAC file's metadata.
#[derive(Debug, Clone, Default)]
pub struct FlacMeta {
    pub stream_info: Option<StreamInfo>,
    /// Vorbis comments, keys upper-cased, values in file order (duplicates kept).
    pub tags: BTreeMap<String, Vec<String>>,
    pub pictures: Vec<Picture>,
}

impl FlacMeta {
    /// First value of a tag, if any (keys are case-insensitive).
    pub fn tag(&self, key: &str) -> Option<&str> {
        self.tags
            .get(&key.to_ascii_uppercase())
            .and_then(|v| v.first())
            .map(|s| s.as_str())
            .filter(|s| !s.trim().is_empty())
    }

    /// The front cover if present, otherwise the first picture.
    pub fn cover(&self) -> Option<&Picture> {
        self.pictures
            .iter()
            .find(|p| p.picture_type == PICTURE_TYPE_FRONT_COVER)
            .or_else(|| self.pictures.first())
    }
}

#[derive(Debug)]
pub enum FlacError {
    Io(io::Error),
    NotFlac,
    Corrupt(&'static str),
}

impl std::fmt::Display for FlacError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            FlacError::Io(e) => write!(f, "no se pudo leer el archivo: {e}"),
            FlacError::NotFlac => write!(f, "no es un archivo FLAC"),
            FlacError::Corrupt(what) => write!(f, "archivo FLAC dañado o truncado ({what})"),
        }
    }
}

impl From<io::Error> for FlacError {
    fn from(e: io::Error) -> Self {
        FlacError::Io(e)
    }
}

pub fn read_file(path: &Path) -> Result<FlacMeta, FlacError> {
    let mut file = File::open(path)?;
    read(&mut file)
}

/// Parses the metadata blocks from any seekable reader positioned at the start.
pub fn read<R: Read + Seek>(reader: &mut R) -> Result<FlacMeta, FlacError> {
    let mut marker = [0u8; 4];
    reader
        .read_exact(&mut marker)
        .map_err(|_| FlacError::NotFlac)?;
    if &marker != b"fLaC" {
        return Err(FlacError::NotFlac);
    }
    let mut meta = FlacMeta::default();
    loop {
        let mut header = [0u8; 4];
        reader
            .read_exact(&mut header)
            .map_err(|_| FlacError::Corrupt("cabecera de bloque"))?;
        let last = header[0] & 0x80 != 0;
        let block_type = header[0] & 0x7f;
        let length = u32::from_be_bytes([0, header[1], header[2], header[3]]);
        match block_type {
            BLOCK_STREAMINFO => {
                if length < 34 {
                    return Err(FlacError::Corrupt("STREAMINFO corto"));
                }
                let mut buf = vec![0u8; length as usize];
                reader
                    .read_exact(&mut buf)
                    .map_err(|_| FlacError::Corrupt("STREAMINFO truncado"))?;
                meta.stream_info = Some(parse_streaminfo(&buf));
            }
            BLOCK_VORBIS_COMMENT if length <= MAX_COMMENT_BYTES => {
                let mut buf = vec![0u8; length as usize];
                reader
                    .read_exact(&mut buf)
                    .map_err(|_| FlacError::Corrupt("VORBIS_COMMENT truncado"))?;
                parse_vorbis_comment(&buf, &mut meta.tags)?;
            }
            BLOCK_PICTURE if length <= MAX_PICTURE_BYTES => {
                let mut buf = vec![0u8; length as usize];
                reader
                    .read_exact(&mut buf)
                    .map_err(|_| FlacError::Corrupt("PICTURE truncado"))?;
                if let Some(p) = parse_picture(&buf) {
                    meta.pictures.push(p);
                }
            }
            _ => {
                reader
                    .seek(SeekFrom::Current(length as i64))
                    .map_err(|_| FlacError::Corrupt("bloque truncado"))?;
            }
        }
        if last {
            break;
        }
    }
    if meta.stream_info.is_none() {
        return Err(FlacError::Corrupt("sin STREAMINFO"));
    }
    Ok(meta)
}

fn parse_streaminfo(b: &[u8]) -> StreamInfo {
    // Bytes 10..18 pack: sample rate (20 bits), channels-1 (3), bps-1 (5), total samples (36).
    let sample_rate = (u32::from(b[10]) << 12) | (u32::from(b[11]) << 4) | (u32::from(b[12]) >> 4);
    let channels = ((b[12] >> 1) & 0x07) + 1;
    let bits_per_sample = (((b[12] & 0x01) << 4) | (b[13] >> 4)) + 1;
    let total_samples = (u64::from(b[13] & 0x0f) << 32)
        | (u64::from(b[14]) << 24)
        | (u64::from(b[15]) << 16)
        | (u64::from(b[16]) << 8)
        | u64::from(b[17]);
    StreamInfo {
        sample_rate,
        channels,
        bits_per_sample,
        total_samples,
    }
}

fn read_u32_le(b: &[u8], pos: &mut usize) -> Option<u32> {
    let end = pos.checked_add(4)?;
    let v = b.get(*pos..end)?;
    *pos = end;
    Some(u32::from_le_bytes([v[0], v[1], v[2], v[3]]))
}

fn read_u32_be(b: &[u8], pos: &mut usize) -> Option<u32> {
    let end = pos.checked_add(4)?;
    let v = b.get(*pos..end)?;
    *pos = end;
    Some(u32::from_be_bytes([v[0], v[1], v[2], v[3]]))
}

fn take<'a>(b: &'a [u8], pos: &mut usize, len: usize) -> Option<&'a [u8]> {
    let end = pos.checked_add(len)?;
    let v = b.get(*pos..end)?;
    *pos = end;
    Some(v)
}

fn parse_vorbis_comment(
    b: &[u8],
    tags: &mut BTreeMap<String, Vec<String>>,
) -> Result<(), FlacError> {
    let mut pos = 0usize;
    let vendor_len = read_u32_le(b, &mut pos).ok_or(FlacError::Corrupt("vendor"))? as usize;
    take(b, &mut pos, vendor_len).ok_or(FlacError::Corrupt("vendor"))?;
    let count = read_u32_le(b, &mut pos).ok_or(FlacError::Corrupt("cantidad de comentarios"))?;
    for _ in 0..count {
        let len = read_u32_le(b, &mut pos).ok_or(FlacError::Corrupt("largo de comentario"))? as usize;
        let raw = take(b, &mut pos, len).ok_or(FlacError::Corrupt("comentario truncado"))?;
        let text = String::from_utf8_lossy(raw);
        if let Some((key, value)) = text.split_once('=') {
            tags.entry(key.trim().to_ascii_uppercase())
                .or_default()
                .push(value.to_string());
        }
    }
    Ok(())
}

fn parse_picture(b: &[u8]) -> Option<Picture> {
    let mut pos = 0usize;
    let picture_type = read_u32_be(b, &mut pos)?;
    let mime_len = read_u32_be(b, &mut pos)? as usize;
    let mime = String::from_utf8_lossy(take(b, &mut pos, mime_len)?).to_string();
    let desc_len = read_u32_be(b, &mut pos)? as usize;
    take(b, &mut pos, desc_len)?;
    // width, height, depth, colors
    for _ in 0..4 {
        read_u32_be(b, &mut pos)?;
    }
    let data_len = read_u32_be(b, &mut pos)? as usize;
    let data = take(b, &mut pos, data_len)?.to_vec();
    Some(Picture {
        picture_type,
        mime,
        data,
    })
}

/// True when the text carries LRC timestamps like `[01:23.45]` or `[01:23]`.
pub fn looks_synced(text: &str) -> bool {
    let bytes = text.as_bytes();
    let mut i = 0;
    while i + 6 <= bytes.len() {
        if bytes[i] == b'['
            && bytes[i + 1].is_ascii_digit()
            && bytes[i + 2].is_ascii_digit()
            && bytes[i + 3] == b':'
            && bytes[i + 4].is_ascii_digit()
            && bytes[i + 5].is_ascii_digit()
        {
            let rest = &bytes[i + 6..];
            if rest.first() == Some(&b']') {
                return true;
            }
            if rest.first() == Some(&b'.') && rest.get(1).map_or(false, |c| c.is_ascii_digit()) {
                return true;
            }
        }
        i += 1;
    }
    false
}

#[cfg(test)]
pub(crate) mod test_support {
    //! Builders for synthetic FLAC files used by the tests of this crate.

    pub fn streaminfo(sample_rate: u32, channels: u8, bps: u8, total_samples: u64) -> Vec<u8> {
        let mut b = vec![0u8; 34];
        b[10] = (sample_rate >> 12) as u8;
        b[11] = (sample_rate >> 4) as u8;
        b[12] = (((sample_rate & 0x0f) as u8) << 4) | ((channels - 1) << 1) | ((bps - 1) >> 4);
        b[13] = (((bps - 1) & 0x0f) << 4) | ((total_samples >> 32) as u8 & 0x0f);
        b[14] = (total_samples >> 24) as u8;
        b[15] = (total_samples >> 16) as u8;
        b[16] = (total_samples >> 8) as u8;
        b[17] = total_samples as u8;
        b
    }

    pub fn vorbis_comment(pairs: &[(&str, &str)]) -> Vec<u8> {
        let vendor = b"rayao-test";
        let mut b = Vec::new();
        b.extend_from_slice(&(vendor.len() as u32).to_le_bytes());
        b.extend_from_slice(vendor);
        b.extend_from_slice(&(pairs.len() as u32).to_le_bytes());
        for (k, v) in pairs {
            let s = format!("{k}={v}");
            b.extend_from_slice(&(s.len() as u32).to_le_bytes());
            b.extend_from_slice(s.as_bytes());
        }
        b
    }

    pub fn picture(picture_type: u32, mime: &str, data: &[u8]) -> Vec<u8> {
        let mut b = Vec::new();
        b.extend_from_slice(&picture_type.to_be_bytes());
        b.extend_from_slice(&(mime.len() as u32).to_be_bytes());
        b.extend_from_slice(mime.as_bytes());
        b.extend_from_slice(&0u32.to_be_bytes()); // description
        for _ in 0..4 {
            b.extend_from_slice(&0u32.to_be_bytes());
        }
        b.extend_from_slice(&(data.len() as u32).to_be_bytes());
        b.extend_from_slice(data);
        b
    }

    pub fn block(block_type: u8, last: bool, payload: &[u8]) -> Vec<u8> {
        let len = payload.len() as u32;
        let mut b = vec![
            block_type | if last { 0x80 } else { 0 },
            (len >> 16) as u8,
            (len >> 8) as u8,
            len as u8,
        ];
        b.extend_from_slice(payload);
        b
    }

    /// A complete FLAC prefix: marker + blocks (last flagged) + a few fake audio bytes.
    pub fn file(blocks: &[(u8, Vec<u8>)]) -> Vec<u8> {
        let mut out = b"fLaC".to_vec();
        for (i, (t, payload)) in blocks.iter().enumerate() {
            out.extend(block(*t, i + 1 == blocks.len(), payload));
        }
        out.extend_from_slice(&[0xff, 0xf8, 0x69, 0x08]);
        out
    }
}

#[cfg(test)]
mod tests {
    use super::test_support::*;
    use super::*;
    use std::io::Cursor;

    fn simple() -> Vec<u8> {
        file(&[
            (BLOCK_STREAMINFO, streaminfo(44100, 2, 16, 44100 * 189 + 22050)),
            (
                BLOCK_VORBIS_COMMENT,
                vorbis_comment(&[
                    ("TITLE", "Cemetry Gates"),
                    ("artist", "The Smiths"),
                    ("ALBUM", "The Queen Is Dead"),
                    ("TRACKNUMBER", "05"),
                    ("GENRE", "Indie"),
                    ("GENRE", "Rock"),
                ]),
            ),
            (BLOCK_PICTURE, picture(4, "image/png", b"back")),
            (BLOCK_PICTURE, picture(3, "image/jpeg", b"front")),
        ])
    }

    #[test]
    fn reads_streaminfo_and_duration() {
        let meta = read(&mut Cursor::new(simple())).unwrap();
        let si = meta.stream_info.unwrap();
        assert_eq!(si.sample_rate, 44100);
        assert_eq!(si.channels, 2);
        assert_eq!(si.bits_per_sample, 16);
        assert!((si.duration_seconds() - 189.5).abs() < 1e-9);
    }

    #[test]
    fn reads_tags_case_insensitively_and_keeps_duplicates() {
        let meta = read(&mut Cursor::new(simple())).unwrap();
        assert_eq!(meta.tag("title"), Some("Cemetry Gates"));
        assert_eq!(meta.tag("ARTIST"), Some("The Smiths"));
        assert_eq!(meta.tags["GENRE"], vec!["Indie", "Rock"]);
        assert_eq!(meta.tag("MISSING"), None);
    }

    #[test]
    fn prefers_front_cover_over_other_pictures() {
        let meta = read(&mut Cursor::new(simple())).unwrap();
        let cover = meta.cover().unwrap();
        assert_eq!(cover.picture_type, 3);
        assert_eq!(cover.mime, "image/jpeg");
        assert_eq!(cover.data, b"front");
    }

    #[test]
    fn falls_back_to_first_picture_without_front_cover() {
        let data = file(&[
            (BLOCK_STREAMINFO, streaminfo(48000, 2, 24, 48000)),
            (BLOCK_PICTURE, picture(4, "image/png", b"back")),
        ]);
        let meta = read(&mut Cursor::new(data)).unwrap();
        assert_eq!(meta.cover().unwrap().data, b"back");
        let si = meta.stream_info.unwrap();
        assert_eq!((si.sample_rate, si.bits_per_sample), (48000, 24));
    }

    #[test]
    fn stops_at_the_last_block_and_skips_unknown_blocks() {
        // PADDING (1) and APPLICATION (2) must be skipped, and parsing must stop at
        // the block flagged last even though audio bytes follow.
        let data = file(&[
            (BLOCK_STREAMINFO, streaminfo(44100, 2, 16, 10)),
            (1, vec![0u8; 64]),
            (2, vec![1u8; 8]),
            (BLOCK_VORBIS_COMMENT, vorbis_comment(&[("TITLE", "x")])),
        ]);
        let meta = read(&mut Cursor::new(data)).unwrap();
        assert_eq!(meta.tag("TITLE"), Some("x"));
    }

    #[test]
    fn rejects_non_flac_and_truncated_input() {
        assert!(matches!(read(&mut Cursor::new(b"RIFF....".to_vec())), Err(FlacError::NotFlac)));
        assert!(matches!(read(&mut Cursor::new(b"fL".to_vec())), Err(FlacError::NotFlac)));
        let mut truncated = simple();
        truncated.truncate(60);
        assert!(matches!(read(&mut Cursor::new(truncated)), Err(FlacError::Corrupt(_))));
        // A comment block whose declared length exceeds the data.
        let mut bad = b"fLaC".to_vec();
        bad.extend(block(BLOCK_STREAMINFO, false, &streaminfo(44100, 2, 16, 1)));
        bad.extend([0x84, 0x00, 0x10, 0x00]); // last, VORBIS_COMMENT, 4096 bytes announced
        bad.extend([0u8; 16]);
        assert!(matches!(read(&mut Cursor::new(bad)), Err(FlacError::Corrupt(_))));
        // No STREAMINFO at all.
        let none = file(&[(BLOCK_VORBIS_COMMENT, vorbis_comment(&[("TITLE", "x")]))]);
        assert!(matches!(read(&mut Cursor::new(none)), Err(FlacError::Corrupt("sin STREAMINFO"))));
    }

    #[test]
    fn corrupt_comment_counts_do_not_panic() {
        let mut payload = vorbis_comment(&[("TITLE", "x")]);
        // Claim a million comments with no data behind them. Layout: vendor
        // length (4) + vendor "rayao-test" (10) + count (4) + entries.
        let n = 4 + "rayao-test".len();
        payload[n..n + 4].copy_from_slice(&1_000_000u32.to_le_bytes());
        let data = file(&[(BLOCK_STREAMINFO, streaminfo(44100, 2, 16, 1)), (BLOCK_VORBIS_COMMENT, payload)]);
        assert!(matches!(read(&mut Cursor::new(data)), Err(FlacError::Corrupt(_))));
    }

    #[test]
    fn synced_lyrics_are_detected_by_lrc_timestamps() {
        assert!(looks_synced("[00:12.34]Hello\n[00:15.00]World"));
        assert!(looks_synced("intro\n[01:02]line"));
        assert!(!looks_synced("Hello [verse 1] world"));
        assert!(!looks_synced("[12:3x] nope"));
        assert!(!looks_synced(""));
    }

    #[test]
    #[ignore = "needs a real ripped FLAC on this machine"]
    fn reads_a_real_file_from_the_test_rip() {
        let path = Path::new(
            r"C:\Users\kakas\Music\The Smiths\1986 - The Queen Is Dead (disc 2 of 2)\05. Cemetry Gates (demo).flac",
        );
        if !path.exists() {
            return;
        }
        let meta = read_file(path).unwrap();
        assert_eq!(meta.tag("TITLE"), Some("Cemetry Gates (demo)"));
        assert!(meta.cover().is_some());
        assert!(meta.stream_info.unwrap().duration_seconds() > 200.0);
    }
}
