//! Minimal FLAC metadata reader and writer, written in-house (no audio decoding).
//!
//! The reader takes the `fLaC` marker and the metadata blocks that precede the
//! audio: STREAMINFO (sample rate, channels, bit depth, total samples),
//! VORBIS_COMMENT (the tags) and PICTURE (cover art). It never touches the audio
//! frames, so opening a 40 MB file costs a few kilobytes of I/O. Corrupt or
//! truncated input yields an error, never a panic.
//!
//! The writer (ADR-0012) rewrites a file through a temporary sibling, works on
//! the raw bytes of each block, verifies the result byte by byte and only then
//! renames it over the original. `probe_audio` measures where the audio really
//! ends by reading frame headers near the tail of the file.

use std::collections::BTreeMap;
use std::fs::{File, OpenOptions};
use std::io::{self, BufWriter, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

const BLOCK_STREAMINFO: u8 = 0;
const BLOCK_PADDING: u8 = 1;
const BLOCK_VORBIS_COMMENT: u8 = 4;
const BLOCK_PICTURE: u8 = 6;
/// The format reserves this block type as invalid; meeting it means the bytes
/// are not really metadata, so the writer refuses to touch the file.
const BLOCK_INVALID: u8 = 127;
/// A metadata block length is a 24-bit field, so a single block can never
/// exceed 16 MiB - 1. These limits bound what a library scan is willing to
/// hold in memory per file: a comment block past 4 MiB or a picture past
/// 12 MiB is skipped (the file still indexes, just without that block).
pub const MAX_COMMENT_BYTES: u32 = 4 * 1024 * 1024;
pub const MAX_PICTURE_BYTES: u32 = 12 * 1024 * 1024;
/// What the 24-bit length field of a block can express.
pub const MAX_BLOCK_BYTES: u32 = (1 << 24) - 1;
const PICTURE_TYPE_FRONT_COVER: u32 = 3;
/// Size of an ID3v2 header (and of its optional footer).
const ID3V2_HEADER_LEN: u64 = 10;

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
    /// The request itself is not acceptable (bad key, oversized block, bad image).
    Rejected(String),
    /// Writing the temporary file or replacing the original failed.
    Write(io::Error),
    /// The file stayed locked by another program through every retry.
    InUse,
    /// The rewritten file did not match what was expected; the original is untouched.
    Verify(&'static str),
}

impl std::fmt::Display for FlacError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            FlacError::Io(e) => write!(f, "no se pudo leer el archivo: {e}"),
            FlacError::NotFlac => write!(f, "no es un archivo FLAC"),
            FlacError::Corrupt(what) => write!(f, "archivo FLAC dañado o truncado ({what})"),
            FlacError::Rejected(why) => write!(f, "{why}"),
            FlacError::Write(e) => write!(f, "no se pudo escribir el archivo: {e}"),
            FlacError::InUse => write!(f, "el archivo está en uso por otro programa"),
            FlacError::Verify(what) => {
                write!(f, "la verificación falló ({what}); el original no se tocó")
            }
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
    read_with_limits(reader, MAX_COMMENT_BYTES, MAX_PICTURE_BYTES)
}

/// Like `read`, with explicit per-block size limits (tests exercise the
/// skipping path with small values).
pub fn read_with_limits<R: Read + Seek>(
    reader: &mut R,
    max_comment_bytes: u32,
    max_picture_bytes: u32,
) -> Result<FlacMeta, FlacError> {
    seek_past_marker(reader)?;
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
            BLOCK_VORBIS_COMMENT if length <= max_comment_bytes => {
                let mut buf = vec![0u8; length as usize];
                reader
                    .read_exact(&mut buf)
                    .map_err(|_| FlacError::Corrupt("VORBIS_COMMENT truncado"))?;
                parse_vorbis_comment(&buf, &mut meta.tags)?;
            }
            BLOCK_PICTURE if length <= max_picture_bytes => {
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

/// Leaves the reader right after the `fLaC` marker and returns the marker's
/// offset, which is non-zero when an ID3v2 tag precedes it.
fn seek_past_marker<R: Read + Seek>(reader: &mut R) -> Result<u64, FlacError> {
    let mut marker = [0u8; 4];
    reader
        .read_exact(&mut marker)
        .map_err(|_| FlacError::NotFlac)?;
    let mut offset = 0u64;
    if &marker[..3] == b"ID3" {
        // Some taggers prepend an ID3v2 tag to FLAC files; the reference decoder
        // skips it, so do we. Header: "ID3", version (2), flags (1), size (4,
        // syncsafe), plus a 10-byte footer when flag bit 4 is set.
        let mut rest = [0u8; 6];
        reader
            .read_exact(&mut rest)
            .map_err(|_| FlacError::NotFlac)?;
        let flags = rest[1];
        let size = syncsafe_u32(&rest[2..6]).ok_or(FlacError::NotFlac)?;
        let footer = if flags & 0x10 != 0 {
            ID3V2_HEADER_LEN
        } else {
            0
        };
        offset = ID3V2_HEADER_LEN + u64::from(size) + footer;
        reader
            .seek(SeekFrom::Current(u64::from(size) as i64 + footer as i64))
            .map_err(|_| FlacError::NotFlac)?;
        reader
            .read_exact(&mut marker)
            .map_err(|_| FlacError::NotFlac)?;
    }
    if &marker != b"fLaC" {
        return Err(FlacError::NotFlac);
    }
    Ok(offset)
}

/// ID3v2 sizes use 7 bits per byte (the high bit is always clear).
fn syncsafe_u32(b: &[u8]) -> Option<u32> {
    if b.len() != 4 || b.iter().any(|x| x & 0x80 != 0) {
        return None;
    }
    Some(
        (u32::from(b[0]) << 21)
            | (u32::from(b[1]) << 14)
            | (u32::from(b[2]) << 7)
            | u32::from(b[3]),
    )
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
        let len =
            read_u32_le(b, &mut pos).ok_or(FlacError::Corrupt("largo de comentario"))? as usize;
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
            if rest.first() == Some(&b'.') && rest.get(1).is_some_and(|c| c.is_ascii_digit()) {
                return true;
            }
        }
        i += 1;
    }
    false
}

// ------------------------------------------------------------ on-disk layout

/// A metadata block as it sits on disk. Nothing here depends on the reader's
/// size limits: a block the reader skips is still a block the writer preserves.
#[derive(Debug, Clone, Copy, PartialEq)]
struct RawBlock {
    block_type: u8,
    payload_offset: u64,
    length: u32,
}

#[derive(Debug, Clone, PartialEq)]
struct Layout {
    /// Offset of `fLaC`; whatever comes before it (an ID3v2 tag) is opaque.
    marker_offset: u64,
    blocks: Vec<RawBlock>,
    /// First byte after the metadata: the audio frames and anything trailing them.
    audio_offset: u64,
    file_len: u64,
}

impl Layout {
    fn audio_len(&self) -> u64 {
        self.file_len - self.audio_offset
    }
}

fn read_layout<R: Read + Seek>(reader: &mut R) -> Result<Layout, FlacError> {
    let file_len = reader.seek(SeekFrom::End(0))?;
    reader.seek(SeekFrom::Start(0))?;
    let marker_offset = seek_past_marker(reader)?;
    let mut pos = marker_offset + 4;
    let mut blocks = Vec::new();
    loop {
        reader.seek(SeekFrom::Start(pos))?;
        let mut header = [0u8; 4];
        reader
            .read_exact(&mut header)
            .map_err(|_| FlacError::Corrupt("cabecera de bloque"))?;
        let last = header[0] & 0x80 != 0;
        let block_type = header[0] & 0x7f;
        if block_type == BLOCK_INVALID {
            return Err(FlacError::Corrupt("tipo de bloque inválido"));
        }
        let length = u32::from_be_bytes([0, header[1], header[2], header[3]]);
        let payload_offset = pos + 4;
        pos = payload_offset + u64::from(length);
        if pos > file_len {
            return Err(FlacError::Corrupt("bloque truncado"));
        }
        blocks.push(RawBlock {
            block_type,
            payload_offset,
            length,
        });
        if last {
            break;
        }
    }
    if !blocks
        .iter()
        .any(|b| b.block_type == BLOCK_STREAMINFO && b.length >= 34)
    {
        return Err(FlacError::Corrupt("sin STREAMINFO"));
    }
    Ok(Layout {
        marker_offset,
        blocks,
        audio_offset: pos,
        file_len,
    })
}

fn read_payload<R: Read + Seek>(reader: &mut R, block: &RawBlock) -> Result<Vec<u8>, FlacError> {
    reader.seek(SeekFrom::Start(block.payload_offset))?;
    let mut buf = vec![0u8; block.length as usize];
    reader.read_exact(&mut buf)?;
    Ok(buf)
}

fn is_front_cover_block<R: Read + Seek>(
    reader: &mut R,
    block: &RawBlock,
) -> Result<bool, FlacError> {
    if block.block_type != BLOCK_PICTURE || block.length < 4 {
        return Ok(false);
    }
    reader.seek(SeekFrom::Start(block.payload_offset))?;
    let mut kind = [0u8; 4];
    reader.read_exact(&mut kind)?;
    Ok(u32::from_be_bytes(kind) == PICTURE_TYPE_FRONT_COVER)
}

// ------------------------------------------------------------ cover images

/// A validated cover: JPEG or PNG by signature, at most `MAX_PICTURE_BYTES`.
#[derive(Debug, Clone, PartialEq)]
pub struct CoverImage {
    mime: &'static str,
    data: Vec<u8>,
}

impl CoverImage {
    pub fn from_bytes(data: Vec<u8>) -> Result<Self, FlacError> {
        if data.len() as u64 > u64::from(MAX_PICTURE_BYTES) {
            return Err(FlacError::Rejected(
                "La imagen supera el máximo de 12 MiB.".into(),
            ));
        }
        let mime = sniff_image_mime(&data)
            .ok_or_else(|| FlacError::Rejected("La imagen no es JPEG ni PNG.".into()))?;
        Ok(CoverImage { mime, data })
    }

    pub fn mime(&self) -> &'static str {
        self.mime
    }

    pub fn data(&self) -> &[u8] {
        &self.data
    }

    pub fn extension(&self) -> &'static str {
        if self.mime == "image/png" {
            "png"
        } else {
            "jpg"
        }
    }

    /// The payload of a PICTURE block holding this image as the front cover.
    fn picture_payload(&self) -> Vec<u8> {
        let (width, height, depth) = image_dimensions(&self.data);
        let mut out = Vec::with_capacity(self.data.len() + 64);
        out.extend_from_slice(&PICTURE_TYPE_FRONT_COVER.to_be_bytes());
        out.extend_from_slice(&(self.mime.len() as u32).to_be_bytes());
        out.extend_from_slice(self.mime.as_bytes());
        out.extend_from_slice(&0u32.to_be_bytes()); // empty description
        out.extend_from_slice(&width.to_be_bytes());
        out.extend_from_slice(&height.to_be_bytes());
        out.extend_from_slice(&depth.to_be_bytes());
        out.extend_from_slice(&0u32.to_be_bytes()); // colors: not an indexed image
        out.extend_from_slice(&(self.data.len() as u32).to_be_bytes());
        out.extend_from_slice(&self.data);
        out
    }
}

/// The image type by its signature; the extension of a file says nothing.
pub fn sniff_image_mime(data: &[u8]) -> Option<&'static str> {
    if data.starts_with(&[0xff, 0xd8, 0xff]) {
        Some("image/jpeg")
    } else if data.starts_with(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]) {
        Some("image/png")
    } else {
        None
    }
}

/// Width, height and bits per pixel for the PICTURE block; zeros when unknown.
fn image_dimensions(data: &[u8]) -> (u32, u32, u32) {
    if data.starts_with(&[0x89, b'P', b'N', b'G']) {
        return png_dimensions(data).unwrap_or((0, 0, 0));
    }
    jpeg_dimensions(data).unwrap_or((0, 0, 0))
}

fn png_dimensions(d: &[u8]) -> Option<(u32, u32, u32)> {
    // Signature (8), IHDR length (4) and tag (4), then width and height.
    if d.get(12..16)? != b"IHDR" {
        return None;
    }
    let mut pos = 16;
    let width = read_u32_be(d, &mut pos)?;
    let height = read_u32_be(d, &mut pos)?;
    let bit_depth = u32::from(*d.get(24)?);
    let samples = match *d.get(25)? {
        2 => 3,
        4 => 2,
        6 => 4,
        _ => 1,
    };
    Some((width, height, bit_depth * samples))
}

fn jpeg_dimensions(d: &[u8]) -> Option<(u32, u32, u32)> {
    let mut pos = 2;
    while pos + 4 <= d.len() {
        if d[pos] != 0xff {
            return None;
        }
        let marker = d[pos + 1];
        if marker == 0xff {
            pos += 1; // fill byte
            continue;
        }
        let is_frame = (0xc0..=0xcf).contains(&marker) && !matches!(marker, 0xc4 | 0xc8 | 0xcc);
        if is_frame {
            let precision = u32::from(*d.get(pos + 4)?);
            let height = u32::from(u16::from_be_bytes([*d.get(pos + 5)?, *d.get(pos + 6)?]));
            let width = u32::from(u16::from_be_bytes([*d.get(pos + 7)?, *d.get(pos + 8)?]));
            let components = u32::from(*d.get(pos + 9)?);
            return Some((width, height, precision * components));
        }
        let segment = usize::from(u16::from_be_bytes([d[pos + 2], d[pos + 3]]));
        pos += 2 + segment;
    }
    None
}

// ------------------------------------------------------------ writer

/// A metadata edit. Keys are case-insensitive. A key present in both `set` and
/// `remove` ends up with the value from `set`.
#[derive(Debug, Clone, Copy)]
pub struct FlacEdit<'a> {
    pub set: &'a BTreeMap<String, String>,
    pub remove: &'a [String],
    pub cover: Option<&'a CoverImage>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum EditOutcome {
    Written,
    /// The metadata already says that: the file was not rewritten.
    Unchanged,
}

/// Waits between attempts when another program holds the file (a player, an
/// antivirus): about four seconds in total before giving up.
const SHARE_RETRY_DELAYS: [Duration; 6] = [
    Duration::from_millis(100),
    Duration::from_millis(200),
    Duration::from_millis(400),
    Duration::from_millis(800),
    Duration::from_millis(1000),
    Duration::from_millis(1500),
];

const ERROR_ACCESS_DENIED: i32 = 5;
const ERROR_SHARING_VIOLATION: i32 = 32;
const ERROR_LOCK_VIOLATION: i32 = 33;

fn is_share_violation(e: &io::Error) -> bool {
    matches!(
        e.raw_os_error(),
        Some(ERROR_SHARING_VIOLATION | ERROR_LOCK_VIOLATION)
    )
}

/// Replacing a file another program holds open fails as "access denied" rather
/// than as a sharing violation, so a rename treats both as transient.
fn is_rename_blocked(e: &io::Error) -> bool {
    is_share_violation(e) || e.raw_os_error() == Some(ERROR_ACCESS_DENIED)
}

fn retry_while<T>(
    delays: &[Duration],
    transient: fn(&io::Error) -> bool,
    mut op: impl FnMut() -> io::Result<T>,
) -> io::Result<T> {
    let mut attempt = 0;
    loop {
        match op() {
            Err(e) if transient(&e) && attempt < delays.len() => {
                std::thread::sleep(delays[attempt]);
                attempt += 1;
            }
            other => return other,
        }
    }
}

/// `rename` that waits out a file held open by another program.
pub(crate) fn rename_retrying(from: &Path, to: &Path) -> io::Result<()> {
    retry_while(&SHARE_RETRY_DELAYS, is_rename_blocked, || {
        std::fs::rename(from, to)
    })
}

static NEXT_TEMP: AtomicU64 = AtomicU64::new(1);

/// A temporary file that disappears on every path unless `keep` is called. Its
/// extension is not `.flac`, so a crash can never add it to the library.
pub(crate) struct TempFile {
    path: PathBuf,
    armed: bool,
}

impl TempFile {
    /// Creates an empty temporary file in `dir`; never reuses an existing name.
    pub(crate) fn create_in(dir: &Path) -> io::Result<(TempFile, File)> {
        loop {
            let n = NEXT_TEMP.fetch_add(1, Ordering::Relaxed);
            let path = dir.join(format!(".rayao-{}-{n}.tmp", std::process::id()));
            match OpenOptions::new().write(true).create_new(true).open(&path) {
                Ok(file) => return Ok((TempFile { path, armed: true }, file)),
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e),
            }
        }
    }

    pub(crate) fn path(&self) -> &Path {
        &self.path
    }

    /// The file moved elsewhere: nothing left to clean.
    pub(crate) fn keep(mut self) {
        self.armed = false;
    }
}

impl Drop for TempFile {
    fn drop(&mut self) {
        if self.armed {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}

/// The comment block split into raw pieces, so a comment that is not valid UTF-8
/// or has no `=` survives an edit byte for byte.
#[derive(Debug)]
struct RawComments {
    vendor: Vec<u8>,
    comments: Vec<Vec<u8>>,
    /// Bytes after the last comment (a framing bit from a careless encoder).
    trailing: Vec<u8>,
}

fn parse_raw_comments(b: &[u8]) -> Result<RawComments, FlacError> {
    let mut pos = 0usize;
    let vendor_len = read_u32_le(b, &mut pos).ok_or(FlacError::Corrupt("vendor"))? as usize;
    let vendor = take(b, &mut pos, vendor_len)
        .ok_or(FlacError::Corrupt("vendor"))?
        .to_vec();
    let count = read_u32_le(b, &mut pos).ok_or(FlacError::Corrupt("cantidad de comentarios"))?;
    let mut comments = Vec::new();
    for _ in 0..count {
        let len =
            read_u32_le(b, &mut pos).ok_or(FlacError::Corrupt("largo de comentario"))? as usize;
        comments.push(
            take(b, &mut pos, len)
                .ok_or(FlacError::Corrupt("comentario truncado"))?
                .to_vec(),
        );
    }
    Ok(RawComments {
        vendor,
        comments,
        trailing: b[pos..].to_vec(),
    })
}

fn serialize_raw_comments(c: &RawComments) -> Vec<u8> {
    let size = c.comments.iter().map(|x| x.len() + 4).sum::<usize>()
        + c.vendor.len()
        + c.trailing.len()
        + 8;
    let mut out = Vec::with_capacity(size);
    out.extend_from_slice(&(c.vendor.len() as u32).to_le_bytes());
    out.extend_from_slice(&c.vendor);
    out.extend_from_slice(&(c.comments.len() as u32).to_le_bytes());
    for comment in &c.comments {
        out.extend_from_slice(&(comment.len() as u32).to_le_bytes());
        out.extend_from_slice(comment);
    }
    out.extend_from_slice(&c.trailing);
    out
}

fn comment_entry(key: &str, value: &str) -> Vec<u8> {
    format!("{key}={value}").into_bytes()
}

/// Rewrites one comment block. Every occurrence of an edited key goes away; the
/// new value takes the place of the first one so the order stays put. Only the
/// `first` block of a file receives values, including those not seen anywhere.
fn edit_comments(
    raw: &[u8],
    set: &BTreeMap<String, &str>,
    remove: &[String],
    first: bool,
) -> Result<Vec<u8>, FlacError> {
    let mut parsed = parse_raw_comments(raw)?;
    let mut pending: BTreeMap<&str, &str> = set.iter().map(|(k, v)| (k.as_str(), *v)).collect();
    let mut kept = Vec::with_capacity(parsed.comments.len() + set.len());
    for comment in std::mem::take(&mut parsed.comments) {
        let key = comment
            .iter()
            .position(|b| *b == b'=')
            .map(|eq| comment[..eq].trim_ascii().to_ascii_uppercase());
        let Some(key) = key else {
            kept.push(comment); // no `=`: not a tag anyone can name, so it stays
            continue;
        };
        let key = String::from_utf8_lossy(&key);
        if set.contains_key(key.as_ref()) {
            if first {
                if let Some(value) = pending.remove(key.as_ref()) {
                    kept.push(comment_entry(&key, value));
                }
            }
        } else if !remove.iter().any(|r| *r == key) {
            kept.push(comment);
        }
    }
    if first {
        for (key, value) in pending {
            kept.push(comment_entry(key, value));
        }
    }
    parsed.comments = kept;
    Ok(serialize_raw_comments(&parsed))
}

/// A vendor string for the comment block of a file that had none.
const NEW_BLOCK_VENDOR: &[u8] = b"Rayao";

fn new_comment_block(set: &BTreeMap<String, &str>) -> Vec<u8> {
    serialize_raw_comments(&RawComments {
        vendor: NEW_BLOCK_VENDOR.to_vec(),
        comments: set.iter().map(|(k, v)| comment_entry(k, v)).collect(),
        trailing: Vec::new(),
    })
}

/// One block of the output file.
#[derive(Debug, PartialEq)]
enum Planned {
    /// Copied byte for byte from this index of the original layout.
    Keep(usize),
    New {
        block_type: u8,
        payload: Vec<u8>,
    },
}

/// Upper-cases and validates the keys of an edit: printable ASCII without `=`.
fn normalize_key(key: &str) -> Result<String, FlacError> {
    let k = key.trim().to_ascii_uppercase();
    let valid = !k.is_empty() && k.bytes().all(|b| (0x20..=0x7d).contains(&b) && b != b'=');
    if !valid {
        return Err(FlacError::Rejected(format!(
            "Nombre de etiqueta no válido: {key:?}."
        )));
    }
    Ok(k)
}

fn plan_edit<R: Read + Seek>(
    reader: &mut R,
    layout: &Layout,
    set: &BTreeMap<String, &str>,
    remove: &[String],
    cover: Option<&CoverImage>,
) -> Result<Vec<Planned>, FlacError> {
    let has_tag_edit = !set.is_empty() || !remove.is_empty();
    let new_picture = cover.map(CoverImage::picture_payload);
    let mut comment_seen = false;
    let mut cover_placed = false;
    let mut plan = Vec::with_capacity(layout.blocks.len() + 2);
    for (i, block) in layout.blocks.iter().enumerate() {
        if block.block_type == BLOCK_VORBIS_COMMENT && has_tag_edit {
            let raw = read_payload(reader, block)?;
            let edited = edit_comments(&raw, set, remove, !comment_seen)?;
            comment_seen = true;
            plan.push(if edited == raw {
                Planned::Keep(i)
            } else {
                Planned::New {
                    block_type: BLOCK_VORBIS_COMMENT,
                    payload: edited,
                }
            });
        } else if new_picture.is_some() && is_front_cover_block(reader, block)? {
            if cover_placed {
                continue; // a second front cover is not allowed by the format
            }
            cover_placed = true;
            let payload = new_picture.clone().unwrap_or_default();
            plan.push(if read_payload(reader, block)? == payload {
                Planned::Keep(i)
            } else {
                Planned::New {
                    block_type: BLOCK_PICTURE,
                    payload,
                }
            });
        } else {
            plan.push(Planned::Keep(i));
        }
    }
    if !set.is_empty() && !comment_seen {
        let after = plan
            .iter()
            .position(|p| matches!(p, Planned::Keep(i) if layout.blocks[*i].block_type == BLOCK_STREAMINFO))
            .map_or(0, |at| at + 1);
        plan.insert(
            after,
            Planned::New {
                block_type: BLOCK_VORBIS_COMMENT,
                payload: new_comment_block(set),
            },
        );
    }
    if let (Some(payload), false) = (new_picture, cover_placed) {
        // Padding conventionally closes the metadata, so the picture goes before it.
        let mut at = plan.len();
        while at > 0
            && matches!(plan[at - 1], Planned::Keep(i) if layout.blocks[i].block_type == BLOCK_PADDING)
        {
            at -= 1;
        }
        plan.insert(
            at,
            Planned::New {
                block_type: BLOCK_PICTURE,
                payload,
            },
        );
    }
    for planned in &plan {
        if let Planned::New { payload, .. } = planned {
            if payload.len() > MAX_BLOCK_BYTES as usize {
                return Err(FlacError::Rejected(
                    "El bloque de metadatos supera el máximo del formato (16 MiB).".into(),
                ));
            }
        }
    }
    Ok(plan)
}

fn plan_changes_nothing(plan: &[Planned], layout: &Layout) -> bool {
    plan.len() == layout.blocks.len()
        && plan
            .iter()
            .enumerate()
            .all(|(n, p)| matches!(p, Planned::Keep(i) if *i == n))
}

fn copy_range<W: Write>(
    from: &mut File,
    offset: u64,
    len: u64,
    to: &mut W,
) -> Result<(), FlacError> {
    from.seek(SeekFrom::Start(offset))?;
    let copied = io::copy(&mut (&*from).take(len), to).map_err(FlacError::Write)?;
    if copied != len {
        return Err(FlacError::Corrupt("el archivo se acortó durante la copia"));
    }
    Ok(())
}

fn write_block_header<W: Write>(
    out: &mut W,
    block_type: u8,
    last: bool,
    length: u32,
) -> Result<(), FlacError> {
    let len = length.to_be_bytes();
    let first = if last { block_type | 0x80 } else { block_type };
    out.write_all(&[first, len[1], len[2], len[3]])
        .map_err(FlacError::Write)
}

/// Writes the prefix, the marker, the planned blocks and the audio. The audio
/// (and any trailing bytes) are never parsed, only copied.
fn write_rewrite(
    original: &mut File,
    layout: &Layout,
    plan: &[Planned],
    temp: File,
) -> Result<(), FlacError> {
    let mut out = BufWriter::with_capacity(1024 * 1024, temp);
    copy_range(original, 0, layout.marker_offset, &mut out)?;
    out.write_all(b"fLaC").map_err(FlacError::Write)?;
    for (n, planned) in plan.iter().enumerate() {
        let last = n + 1 == plan.len();
        match planned {
            Planned::Keep(i) => {
                let block = &layout.blocks[*i];
                write_block_header(&mut out, block.block_type, last, block.length)?;
                copy_range(
                    original,
                    block.payload_offset,
                    u64::from(block.length),
                    &mut out,
                )?;
            }
            Planned::New {
                block_type,
                payload,
            } => {
                write_block_header(&mut out, *block_type, last, payload.len() as u32)?;
                out.write_all(payload).map_err(FlacError::Write)?;
            }
        }
    }
    copy_range(original, layout.audio_offset, layout.audio_len(), &mut out)?;
    let file = out
        .into_inner()
        .map_err(|e| FlacError::Write(e.into_error()))?;
    file.sync_all().map_err(FlacError::Write)
}

fn same_bytes<A: Read + Seek, B: Read + Seek>(
    a: &mut A,
    a_offset: u64,
    b: &mut B,
    b_offset: u64,
    len: u64,
) -> io::Result<bool> {
    a.seek(SeekFrom::Start(a_offset))?;
    b.seek(SeekFrom::Start(b_offset))?;
    let mut buf_a = vec![0u8; 1024 * 1024];
    let mut buf_b = vec![0u8; 1024 * 1024];
    let mut left = len;
    while left > 0 {
        let n = left.min(buf_a.len() as u64) as usize;
        a.read_exact(&mut buf_a[..n])?;
        b.read_exact(&mut buf_b[..n])?;
        if buf_a[..n] != buf_b[..n] {
            return Ok(false);
        }
        left -= n as u64;
    }
    Ok(true)
}

/// The tags a rewrite must produce, in the reader's own terms.
fn expected_tags(
    before: &BTreeMap<String, Vec<String>>,
    set: &BTreeMap<String, &str>,
    remove: &[String],
) -> BTreeMap<String, Vec<String>> {
    let mut tags = before.clone();
    for key in remove {
        tags.remove(key);
    }
    for (key, value) in set {
        tags.insert(key.clone(), vec![(*value).to_string()]);
    }
    tags
}

/// The gate before the rename. The temporary file is read back from disk with no
/// knowledge of how it was written: its bytes must match the plan, and the reader
/// must see exactly the expected tags and pictures.
fn verify_rewrite(
    original: &mut File,
    layout: &Layout,
    plan: &[Planned],
    temp_path: &Path,
    set: &BTreeMap<String, &str>,
    remove: &[String],
    cover: Option<&CoverImage>,
) -> Result<(), FlacError> {
    let mut temp = File::open(temp_path)?;
    let new = read_layout(&mut temp).map_err(|_| FlacError::Verify("estructura"))?;
    if new.audio_len() != layout.audio_len() {
        return Err(FlacError::Verify("largo del audio"));
    }
    if !same_bytes(
        original,
        layout.audio_offset,
        &mut temp,
        new.audio_offset,
        layout.audio_len(),
    )? {
        return Err(FlacError::Verify("bytes del audio"));
    }
    if new.marker_offset != layout.marker_offset
        || !same_bytes(original, 0, &mut temp, 0, layout.marker_offset)?
    {
        return Err(FlacError::Verify("cabecera ID3v2"));
    }
    if new.blocks.len() != plan.len() {
        return Err(FlacError::Verify("cantidad de bloques"));
    }
    for (planned, written) in plan.iter().zip(&new.blocks) {
        let matches = match planned {
            Planned::Keep(i) => {
                let block = &layout.blocks[*i];
                block.block_type == written.block_type
                    && block.length == written.length
                    && same_bytes(
                        original,
                        block.payload_offset,
                        &mut temp,
                        written.payload_offset,
                        u64::from(block.length),
                    )?
            }
            Planned::New {
                block_type,
                payload,
            } => *block_type == written.block_type && read_payload(&mut temp, written)? == *payload,
        };
        if !matches {
            return Err(FlacError::Verify("bytes de un bloque"));
        }
    }

    original.seek(SeekFrom::Start(0))?;
    temp.seek(SeekFrom::Start(0))?;
    let before = read_with_limits(original, u32::MAX, u32::MAX)?;
    let after = read_with_limits(&mut temp, u32::MAX, u32::MAX)
        .map_err(|_| FlacError::Verify("relectura"))?;
    verify_meta(&before, &after, set, remove, cover)
}

/// The rewrite as the reader sees it: same stream, exactly the expected tags,
/// other pictures untouched and the requested front cover in place.
fn verify_meta(
    before: &FlacMeta,
    after: &FlacMeta,
    set: &BTreeMap<String, &str>,
    remove: &[String],
    cover: Option<&CoverImage>,
) -> Result<(), FlacError> {
    if after.stream_info != before.stream_info {
        return Err(FlacError::Verify("STREAMINFO"));
    }
    if after.tags != expected_tags(&before.tags, set, remove) {
        return Err(FlacError::Verify("etiquetas"));
    }
    let pictures = |m: &FlacMeta, front: bool| -> Vec<Picture> {
        m.pictures
            .iter()
            .filter(|p| (p.picture_type == PICTURE_TYPE_FRONT_COVER) == front)
            .cloned()
            .collect()
    };
    if pictures(after, false) != pictures(before, false) {
        return Err(FlacError::Verify("imágenes"));
    }
    let fronts = pictures(after, true);
    let front_ok = match cover {
        Some(c) => fronts.len() == 1 && fronts[0].data == c.data && fronts[0].mime == c.mime,
        None => fronts == pictures(before, true),
    };
    if !front_ok {
        return Err(FlacError::Verify("portada"));
    }
    Ok(())
}

/// Test seams of the writer. Production uses `WriteOptions::default()`.
/// Hook that runs on the finished temporary file, before verification.
type BeforeVerify<'a> = &'a dyn Fn(&Path) -> io::Result<()>;

struct WriteOptions<'a> {
    retry: &'a [Duration],
    /// Runs on the finished temporary file, before verification.
    before_verify: Option<BeforeVerify<'a>>,
}

impl Default for WriteOptions<'_> {
    fn default() -> Self {
        WriteOptions {
            retry: &SHARE_RETRY_DELAYS,
            before_verify: None,
        }
    }
}

/// Applies an edit under the rules of ADR-0012: the original stays untouched
/// until a complete and verified replacement takes its place in one rename.
pub fn apply_edit(path: &Path, edit: &FlacEdit<'_>) -> Result<EditOutcome, FlacError> {
    apply_edit_with(path, edit, &WriteOptions::default())
}

fn apply_edit_with(
    path: &Path,
    edit: &FlacEdit<'_>,
    options: &WriteOptions<'_>,
) -> Result<EditOutcome, FlacError> {
    let mut remove = Vec::with_capacity(edit.remove.len());
    for key in edit.remove {
        remove.push(normalize_key(key)?);
    }
    let mut set: BTreeMap<String, &str> = BTreeMap::new();
    for (key, value) in edit.set {
        set.insert(normalize_key(key)?, value.as_str());
    }

    let mut original = retry_while(options.retry, is_share_violation, || File::open(path))
        .map_err(|e| {
            if is_share_violation(&e) {
                FlacError::InUse
            } else {
                FlacError::Io(e)
            }
        })?;
    let layout = read_layout(&mut original)?;
    let plan = plan_edit(&mut original, &layout, &set, &remove, edit.cover)?;
    if plan_changes_nothing(&plan, &layout) {
        return Ok(EditOutcome::Unchanged);
    }

    // The user protected this file. Replacing it would also drop the protection.
    if original.metadata()?.permissions().readonly() {
        return Err(FlacError::Rejected("El archivo es de solo lectura.".into()));
    }

    let dir = path.parent().unwrap_or(Path::new("."));
    let (temp, temp_file) = TempFile::create_in(dir).map_err(FlacError::Write)?;
    write_rewrite(&mut original, &layout, &plan, temp_file)?;
    if let Some(hook) = options.before_verify {
        hook(temp.path())?;
    }
    verify_rewrite(
        &mut original,
        &layout,
        &plan,
        temp.path(),
        &set,
        &remove,
        edit.cover,
    )?;

    // Windows refuses to replace a file while a handle to it is open here.
    drop(original);
    retry_while(options.retry, is_rename_blocked, || {
        std::fs::rename(temp.path(), path)
    })
    .map_err(|e| {
        if is_rename_blocked(&e) {
            FlacError::InUse
        } else {
            FlacError::Write(e)
        }
    })?;
    temp.keep();
    Ok(EditOutcome::Written)
}

/// True when both files hold identical audio bytes, wherever their metadata ends.
pub fn same_audio(a: &Path, b: &Path) -> Result<bool, FlacError> {
    let mut file_a = File::open(a)?;
    let mut file_b = File::open(b)?;
    let layout_a = read_layout(&mut file_a)?;
    let layout_b = read_layout(&mut file_b)?;
    if layout_a.audio_len() != layout_b.audio_len() {
        return Ok(false);
    }
    Ok(same_bytes(
        &mut file_a,
        layout_a.audio_offset,
        &mut file_b,
        layout_b.audio_offset,
        layout_a.audio_len(),
    )?)
}

// ------------------------------------------------------------ measuring the audio

/// What the file says about its audio against what it really holds.
#[derive(Debug, Clone, PartialEq)]
pub struct AudioProbe {
    /// From STREAMINFO. An aborted rip can declare far more than it wrote.
    pub declared_seconds: f64,
    /// End of the last valid frame; None if it could not be measured.
    pub audio_end_seconds: Option<f64>,
    /// STREAMINFO carries an all-zero MD5, which an encoder that finished never leaves.
    pub md5_unset: bool,
}

/// How much of the tail of the file is searched for frames: more than enough
/// for hundreds of frames even at the highest CD bitrates.
const AUDIO_TAIL_BYTES: u64 = 2 * 1024 * 1024;
/// How many earlier candidates may link to a frame in the chain check.
const CHAIN_LOOKBACK: usize = 16;

/// A frame header found in the tail. `number` is the frame number for
/// fixed-blocksize streams and the first sample for variable-blocksize ones.
#[derive(Debug, Clone, Copy, PartialEq)]
struct FrameCandidate {
    variable: bool,
    number: u64,
    block_size: u64,
}

/// FLAC's header checksum: CRC-8 with polynomial x^8 + x^2 + x + 1, initial 0.
fn crc8(data: &[u8]) -> u8 {
    let mut crc = 0u8;
    for byte in data {
        crc ^= byte;
        for _ in 0..8 {
            crc = if crc & 0x80 != 0 {
                (crc << 1) ^ 0x07
            } else {
                crc << 1
            };
        }
    }
    crc
}

/// FLAC's UTF-8-style coded number: the value and how many bytes it took.
fn decode_coded_number(b: &[u8]) -> Option<(u64, usize)> {
    let first = *b.first()?;
    let (extra, mut value) = match first {
        0x00..=0x7f => (0, u64::from(first)),
        0xc0..=0xdf => (1, u64::from(first & 0x1f)),
        0xe0..=0xef => (2, u64::from(first & 0x0f)),
        0xf0..=0xf7 => (3, u64::from(first & 0x07)),
        0xf8..=0xfb => (4, u64::from(first & 0x03)),
        0xfc..=0xfd => (5, u64::from(first & 0x01)),
        0xfe => (6, 0),
        _ => return None,
    };
    for i in 1..=extra {
        let next = *b.get(i)?;
        if next & 0xc0 != 0x80 {
            return None;
        }
        value = (value << 6) | u64::from(next & 0x3f);
    }
    Some((value, extra + 1))
}

/// Parses the frame header at the start of `b`. Its fields must agree with
/// STREAMINFO and its CRC-8 must hold, which rejects nearly every sync pattern
/// that compressed audio happens to contain.
fn parse_frame_header(b: &[u8], si: &StreamInfo, max_block: u64) -> Option<FrameCandidate> {
    if *b.first()? != 0xff || b.get(1)? & 0xfe != 0xf8 {
        return None;
    }
    let variable = b[1] & 0x01 != 0;
    let block_code = b.get(2)? >> 4;
    let rate_code = b[2] & 0x0f;
    let channel_code = b.get(3)? >> 4;
    let depth_code = (b[3] >> 1) & 0x07;
    if b[3] & 0x01 != 0 || block_code == 0 || rate_code == 0x0f {
        return None;
    }
    let channels = match channel_code {
        0..=7 => channel_code + 1,
        8..=10 => 2,
        _ => return None,
    };
    if channels != si.channels {
        return None;
    }
    let depth = match depth_code {
        0 => si.bits_per_sample,
        1 => 8,
        2 => 12,
        4 => 16,
        5 => 20,
        6 => 24,
        7 => 32,
        _ => return None,
    };
    if depth != si.bits_per_sample {
        return None;
    }
    let (number, number_len) = decode_coded_number(b.get(4..)?)?;
    // A fixed-blocksize stream codes a 31-bit frame number: six bytes at most.
    if !variable && number_len > 6 {
        return None;
    }
    let mut pos = 4 + number_len;
    let block_size = match block_code {
        1 => 192,
        2..=5 => 576u64 << (block_code - 2),
        6 => {
            let v = u64::from(*b.get(pos)?) + 1;
            pos += 1;
            v
        }
        7 => {
            let v = u64::from(u16::from_be_bytes([*b.get(pos)?, *b.get(pos + 1)?])) + 1;
            pos += 2;
            v
        }
        _ => 256u64 << (block_code - 8),
    };
    if max_block > 0 && block_size > max_block {
        return None;
    }
    let rate = match rate_code {
        0 => si.sample_rate,
        1 => 88_200,
        2 => 176_400,
        3 => 192_000,
        4 => 8_000,
        5 => 16_000,
        6 => 22_050,
        7 => 24_000,
        8 => 32_000,
        9 => 44_100,
        10 => 48_000,
        11 => 96_000,
        12 => {
            let v = u32::from(*b.get(pos)?) * 1000;
            pos += 1;
            v
        }
        13 => {
            let v = u32::from(u16::from_be_bytes([*b.get(pos)?, *b.get(pos + 1)?]));
            pos += 2;
            v
        }
        _ => {
            let v = u32::from(u16::from_be_bytes([*b.get(pos)?, *b.get(pos + 1)?])) * 10;
            pos += 2;
            v
        }
    };
    if rate != si.sample_rate {
        return None;
    }
    if *b.get(pos)? != crc8(&b[..pos]) {
        return None;
    }
    Some(FrameCandidate {
        variable,
        number,
        block_size,
    })
}

/// The sample where the audio in `tail` ends. A valid CRC-8 still happens by
/// chance once in 256 sync patterns, so the last frame must also continue an
/// earlier one (its first sample is where a previous frame ended). A lone
/// candidate is accepted only when no frame in the tail links to any other.
fn last_audio_sample(tail: &[u8], si: &StreamInfo, max_block: u64) -> Option<u64> {
    let mut candidates = Vec::new();
    for i in 0..tail.len().saturating_sub(1) {
        if tail[i] == 0xff && tail[i + 1] & 0xfe == 0xf8 {
            if let Some(c) = parse_frame_header(&tail[i..], si, max_block) {
                candidates.push(c);
            }
        }
    }
    // An unfinished STREAMINFO may lack the block size; the frames carry it.
    let fixed_block = if max_block > 0 {
        max_block
    } else {
        candidates.iter().map(|c| c.block_size).max().unwrap_or(0)
    };
    let start = |c: &FrameCandidate| {
        if c.variable {
            c.number
        } else {
            c.number.saturating_mul(fixed_block)
        }
    };
    let end = |c: &FrameCandidate| start(c).saturating_add(c.block_size);
    for j in (1..candidates.len()).rev() {
        let c = &candidates[j];
        let from = j.saturating_sub(CHAIN_LOOKBACK);
        if candidates[from..j].iter().any(|p| end(p) == start(c)) {
            return Some(end(c));
        }
    }
    candidates.last().map(end)
}

/// Declared length, measured end of audio and whether the MD5 was ever filled in.
pub fn probe_audio(path: &Path) -> Result<AudioProbe, FlacError> {
    let mut file = File::open(path)?;
    let layout = read_layout(&mut file)?;
    let block = layout
        .blocks
        .iter()
        .find(|b| b.block_type == BLOCK_STREAMINFO)
        .ok_or(FlacError::Corrupt("sin STREAMINFO"))?;
    let raw = read_payload(&mut file, block)?;
    let si = parse_streaminfo(&raw);
    let max_block = u64::from(u16::from_be_bytes([raw[2], raw[3]]));
    let md5_unset = raw[18..34].iter().all(|b| *b == 0);

    let start = layout
        .audio_offset
        .max(layout.file_len.saturating_sub(AUDIO_TAIL_BYTES));
    file.seek(SeekFrom::Start(start))?;
    let mut tail = Vec::with_capacity((layout.file_len - start) as usize);
    file.read_to_end(&mut tail)?;
    let audio_end_seconds = if si.sample_rate == 0 {
        None
    } else {
        last_audio_sample(&tail, &si, max_block).map(|s| s as f64 / f64::from(si.sample_rate))
    };
    Ok(AudioProbe {
        declared_seconds: si.duration_seconds(),
        audio_end_seconds,
        md5_unset,
    })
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

    /// An ID3v2.3 tag of `body_len` zero bytes, with or without the footer flag.
    pub fn id3v2(body_len: usize, footer: bool) -> Vec<u8> {
        let mut b = b"ID3".to_vec();
        b.extend_from_slice(&[3, 0, if footer { 0x10 } else { 0 }]);
        let n = body_len as u32;
        b.extend_from_slice(&[
            ((n >> 21) & 0x7f) as u8,
            ((n >> 14) & 0x7f) as u8,
            ((n >> 7) & 0x7f) as u8,
            (n & 0x7f) as u8,
        ]);
        b.extend(std::iter::repeat_n(0u8, body_len));
        if footer {
            b.extend_from_slice(b"3DI");
            b.extend_from_slice(&[3, 0, 0x10, 0, 0, 0, 0]);
        }
        b
    }

    /// STREAMINFO that also declares its min and max block size.
    pub fn streaminfo_blocks(
        sample_rate: u32,
        channels: u8,
        bps: u8,
        total_samples: u64,
        block: u32,
    ) -> Vec<u8> {
        let mut b = streaminfo(sample_rate, channels, bps, total_samples);
        b[0] = (block >> 8) as u8;
        b[1] = block as u8;
        b[2] = (block >> 8) as u8;
        b[3] = block as u8;
        b
    }

    fn coded_number(value: u64) -> Vec<u8> {
        if value < 0x80 {
            return vec![value as u8];
        }
        let extra = match value {
            0..=0x7ff => 1,
            0x800..=0xffff => 2,
            0x1_0000..=0x1f_ffff => 3,
            0x20_0000..=0x3ff_ffff => 4,
            0x400_0000..=0x7fff_ffff => 5,
            _ => 6,
        };
        let mut out = vec![0u8; extra + 1];
        let mut v = value;
        for i in (1..=extra).rev() {
            out[i] = 0x80 | (v & 0x3f) as u8;
            v >>= 6;
        }
        out[0] = if extra == 6 {
            0xfe
        } else {
            ((0xff00u16 >> (extra + 1)) as u8) | v as u8
        };
        out
    }

    /// A frame header for 44.1 kHz stereo 16-bit plus a payload that contains no
    /// 0xff, so it can never produce a sync pattern by accident.
    fn frame(variable: bool, number: u64, block: u32, payload: usize) -> Vec<u8> {
        let mut h = vec![0xff, if variable { 0xf9 } else { 0xf8 }];
        let (code, explicit): (u8, Vec<u8>) = match block {
            192 => (1, vec![]),
            576 => (2, vec![]),
            4096 => (12, vec![]),
            n if n <= 256 => (6, vec![(n - 1) as u8]),
            n => (7, vec![((n - 1) >> 8) as u8, (n - 1) as u8]),
        };
        h.push((code << 4) | 9); // 9 = 44.1 kHz
        h.push((1 << 4) | (4 << 1)); // two channels, 16 bits
        h.extend(coded_number(number));
        h.extend(explicit);
        h.push(super::crc8(&h));
        h.extend((0..payload).map(|i| (i % 251) as u8));
        h
    }

    pub fn fixed_frame(number: u64, block: u32, payload: usize) -> Vec<u8> {
        frame(false, number, block, payload)
    }

    pub fn variable_frame(sample: u64, block: u32, payload: usize) -> Vec<u8> {
        frame(true, sample, block, payload)
    }

    /// Marker, blocks (last flagged) and the given bytes as the audio.
    pub fn file_with_audio(blocks: &[(u8, Vec<u8>)], audio: &[u8]) -> Vec<u8> {
        let mut out = b"fLaC".to_vec();
        for (i, (t, payload)) in blocks.iter().enumerate() {
            out.extend(block(*t, i + 1 == blocks.len(), payload));
        }
        out.extend_from_slice(audio);
        out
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
            (
                BLOCK_STREAMINFO,
                streaminfo(44100, 2, 16, 44100 * 189 + 22050),
            ),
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
        assert!(matches!(
            read(&mut Cursor::new(b"RIFF....".to_vec())),
            Err(FlacError::NotFlac)
        ));
        assert!(matches!(
            read(&mut Cursor::new(b"fL".to_vec())),
            Err(FlacError::NotFlac)
        ));
        let mut truncated = simple();
        truncated.truncate(60);
        assert!(matches!(
            read(&mut Cursor::new(truncated)),
            Err(FlacError::Corrupt(_))
        ));
        // A comment block whose declared length exceeds the data.
        let mut bad = b"fLaC".to_vec();
        bad.extend(block(BLOCK_STREAMINFO, false, &streaminfo(44100, 2, 16, 1)));
        bad.extend([0x84, 0x00, 0x10, 0x00]); // last, VORBIS_COMMENT, 4096 bytes announced
        bad.extend([0u8; 16]);
        assert!(matches!(
            read(&mut Cursor::new(bad)),
            Err(FlacError::Corrupt(_))
        ));
        // No STREAMINFO at all.
        let none = file(&[(BLOCK_VORBIS_COMMENT, vorbis_comment(&[("TITLE", "x")]))]);
        assert!(matches!(
            read(&mut Cursor::new(none)),
            Err(FlacError::Corrupt("sin STREAMINFO"))
        ));
    }

    #[test]
    fn corrupt_comment_counts_do_not_panic() {
        let mut payload = vorbis_comment(&[("TITLE", "x")]);
        // Claim a million comments with no data behind them. Layout: vendor
        // length (4) + vendor "rayao-test" (10) + count (4) + entries.
        let n = 4 + "rayao-test".len();
        payload[n..n + 4].copy_from_slice(&1_000_000u32.to_le_bytes());
        let data = file(&[
            (BLOCK_STREAMINFO, streaminfo(44100, 2, 16, 1)),
            (BLOCK_VORBIS_COMMENT, payload),
        ]);
        assert!(matches!(
            read(&mut Cursor::new(data)),
            Err(FlacError::Corrupt(_))
        ));
    }

    #[test]
    fn skips_a_leading_id3v2_tag_with_and_without_footer() {
        for footer in [false, true] {
            let mut data = id3v2(300, footer);
            data.extend(simple());
            let meta = read(&mut Cursor::new(data)).unwrap();
            assert_eq!(meta.tag("TITLE"), Some("Cemetry Gates"), "footer={footer}");
            assert_eq!(meta.stream_info.unwrap().sample_rate, 44100);
        }
        // A truncated ID3 header is not a FLAC file either.
        assert!(matches!(
            read(&mut Cursor::new(b"ID3\x03\x00".to_vec())),
            Err(FlacError::NotFlac)
        ));
        // The size is syncsafe: a byte with the high bit set is invalid.
        let mut bad = b"ID3\x03\x00\x00\x00\x00\x00\x80".to_vec();
        bad.extend(simple());
        assert!(matches!(
            read(&mut Cursor::new(bad)),
            Err(FlacError::NotFlac)
        ));
    }

    #[test]
    fn syncsafe_sizes_decode_seven_bits_per_byte() {
        assert_eq!(syncsafe_u32(&[0, 0, 0x02, 0x01]), Some(257));
        assert_eq!(syncsafe_u32(&[0, 0x01, 0, 0]), Some(16_384));
        assert_eq!(syncsafe_u32(&[0x80, 0, 0, 0]), None);
        assert_eq!(syncsafe_u32(&[0, 0, 0]), None);
    }

    #[test]
    fn oversized_comment_and_picture_blocks_are_skipped_not_fatal() {
        // With tiny limits, the comment (well over 16 bytes) and the picture are
        // skipped, but the file still yields its STREAMINFO and the later block.
        let data = file(&[
            (BLOCK_STREAMINFO, streaminfo(44100, 2, 16, 10)),
            (
                BLOCK_VORBIS_COMMENT,
                vorbis_comment(&[("TITLE", "a long enough title")]),
            ),
            (BLOCK_PICTURE, picture(3, "image/jpeg", &[0u8; 64])),
            (BLOCK_VORBIS_COMMENT, vorbis_comment(&[("X", "y")])),
        ]);
        let meta = read_with_limits(&mut Cursor::new(data.clone()), 32, 16).unwrap();
        assert_eq!(meta.tag("TITLE"), None, "oversized comment block skipped");
        assert!(meta.pictures.is_empty(), "oversized picture skipped");
        assert_eq!(
            meta.tag("X"),
            Some("y"),
            "parsing continues after a skipped block"
        );
        assert!(meta.stream_info.is_some());
        // The production limits keep both blocks.
        let full = read(&mut Cursor::new(data)).unwrap();
        assert_eq!(full.tag("TITLE"), Some("a long enough title"));
        assert_eq!(full.pictures.len(), 1);
        // And they are below what a 24-bit length field can express.
        const { assert!(MAX_COMMENT_BYTES < (1 << 24) && MAX_PICTURE_BYTES < (1 << 24)) };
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
    #[ignore = "manual: set RAYAO_REAL_FLAC to a real ripped FLAC with a cover, then run with --include-ignored"]
    fn reads_a_real_file_from_the_test_rip() {
        let path = std::env::var_os("RAYAO_REAL_FLAC")
            .map(std::path::PathBuf::from)
            .expect("set RAYAO_REAL_FLAC to a real ripped FLAC with a cover");
        let meta = read_file(&path).unwrap();
        assert_eq!(meta.tag("TITLE"), Some("Cemetry Gates (demo)"));
        assert!(meta.cover().is_some());
        assert!(meta.stream_info.unwrap().duration_seconds() > 200.0);
    }
}

#[cfg(test)]
mod writer_tests {
    use super::test_support::*;
    use super::*;
    use std::io::Cursor;
    use std::sync::atomic::AtomicUsize;

    static NEXT: AtomicUsize = AtomicUsize::new(0);

    /// A private folder for one test: tests run in parallel.
    struct Sandbox(PathBuf);

    impl Sandbox {
        fn new() -> Self {
            let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            let dir = std::env::temp_dir().join(format!("rayao-flacw-{}-{n}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            Sandbox(dir)
        }

        fn put(&self, name: &str, bytes: &[u8]) -> PathBuf {
            let path = self.0.join(name);
            std::fs::write(&path, bytes).unwrap();
            path
        }

        /// Names in the folder: proves that no temporary file stayed behind.
        fn names(&self) -> Vec<String> {
            let mut out: Vec<String> = std::fs::read_dir(&self.0)
                .unwrap()
                .flatten()
                .map(|e| e.file_name().to_string_lossy().to_string())
                .collect();
            out.sort();
            out
        }
    }

    impl Drop for Sandbox {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    const JPEG: &[u8] = &[
        0xff, 0xd8, 0xff, 0xe0, 0, 2, 0xff, 0xc0, 0, 11, 8, 0, 20, 0, 30, 3, 1, 2, 3, 4,
    ];

    fn png() -> Vec<u8> {
        let mut p = vec![0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13];
        p.extend_from_slice(b"IHDR");
        p.extend_from_slice(&64u32.to_be_bytes());
        p.extend_from_slice(&48u32.to_be_bytes());
        p.extend_from_slice(&[8, 6, 0, 0, 0]);
        p
    }

    fn cover(bytes: &[u8]) -> CoverImage {
        CoverImage::from_bytes(bytes.to_vec()).unwrap()
    }

    fn set_of(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

    fn tags_edit<'a>(set: &'a BTreeMap<String, String>, remove: &'a [String]) -> FlacEdit<'a> {
        FlacEdit {
            set,
            remove,
            cover: None,
        }
    }

    const AUDIO: &[u8] = &[
        0xff, 0xf8, 0xc9, 0x18, 0x00, 0xab, 0x01, 0x02, 0x00, 0xfe, 0x7f,
    ];

    /// Marker, blocks with the last flag on the final one, then the audio bytes.
    fn flac_bytes(blocks: &[(u8, Vec<u8>)], audio: &[u8]) -> Vec<u8> {
        file_with_audio(blocks, audio)
    }

    fn rich_blocks() -> Vec<(u8, Vec<u8>)> {
        vec![
            (BLOCK_STREAMINFO, streaminfo(44100, 2, 16, 44100 * 10)),
            (3, vec![9u8; 54]), // SEEKTABLE
            (5, vec![7u8; 40]), // CUESHEET
            (2, vec![5u8; 12]), // APPLICATION
            (
                BLOCK_VORBIS_COMMENT,
                vorbis_comment(&[
                    ("TITLE", "Old title"),
                    ("ACCURATERIPID", "012-abc"),
                    ("CTDBTRACKCONFIDENCE", "4/5"),
                    ("LOG", "ripped"),
                    ("ISRC", "USRC17607839"),
                ]),
            ),
            (BLOCK_PICTURE, picture(4, "image/png", b"back")),
            (BLOCK_PICTURE, picture(3, "image/jpeg", b"old front")),
            (BLOCK_PICTURE, picture(5, "image/png", b"leaflet")),
            (BLOCK_PADDING, vec![0u8; 256]),
        ]
    }

    /// The raw payload of every block, by type, read straight from the bytes.
    fn raw_blocks(bytes: &[u8]) -> Vec<(u8, Vec<u8>)> {
        let mut cur = Cursor::new(bytes.to_vec());
        let layout = read_layout(&mut cur).unwrap();
        layout
            .blocks
            .iter()
            .map(|b| (b.block_type, read_payload(&mut cur, b).unwrap()))
            .collect()
    }

    /// (type, last flag) of each block, read straight from the headers.
    fn block_flags(bytes: &[u8]) -> Vec<(u8, bool)> {
        let mut cur = Cursor::new(bytes.to_vec());
        let layout = read_layout(&mut cur).unwrap();
        layout
            .blocks
            .iter()
            .map(|b| {
                let h = bytes[(b.payload_offset - 4) as usize];
                (h & 0x7f, h & 0x80 != 0)
            })
            .collect()
    }

    fn audio_of(bytes: &[u8]) -> Vec<u8> {
        let layout = read_layout(&mut Cursor::new(bytes.to_vec())).unwrap();
        bytes[layout.audio_offset as usize..].to_vec()
    }

    #[test]
    fn audio_is_byte_identical_and_unmentioned_blocks_and_tags_survive() {
        let sb = Sandbox::new();
        let audio: Vec<u8> = (0..300_000u32)
            .map(|i| (i.wrapping_mul(2_654_435_761) >> 13) as u8)
            .collect();
        let before = flac_bytes(&rich_blocks(), &audio);
        let path = sb.put("a.flac", &before);
        let set = set_of(&[("TITLE", "A much longer title than the old one")]);
        assert_eq!(
            apply_edit(&path, &tags_edit(&set, &[])).unwrap(),
            EditOutcome::Written
        );

        let after = std::fs::read(&path).unwrap();
        assert_eq!(audio_of(&after), audio, "the audio frames must not change");
        let old = raw_blocks(&before);
        let new = raw_blocks(&after);
        assert_eq!(new.len(), old.len());
        for (i, (o, n)) in old.iter().zip(&new).enumerate() {
            if o.0 != BLOCK_VORBIS_COMMENT {
                assert_eq!(o, n, "block {i} must be preserved byte for byte");
            }
        }
        let meta = read_file(&path).unwrap();
        assert_eq!(
            meta.tags["TITLE"],
            vec!["A much longer title than the old one"]
        );
        for (k, v) in [
            ("ACCURATERIPID", "012-abc"),
            ("CTDBTRACKCONFIDENCE", "4/5"),
            ("LOG", "ripped"),
            ("ISRC", "USRC17607839"),
        ] {
            assert_eq!(meta.tag(k), Some(v), "{k} must survive");
        }
        // The vendor string is in the raw block, which the reader ignores.
        let comment = new.iter().find(|b| b.0 == BLOCK_VORBIS_COMMENT).unwrap();
        assert_eq!(
            parse_raw_comments(&comment.1).unwrap().vendor,
            b"rayao-test"
        );
        assert_eq!(sb.names(), vec!["a.flac"], "no temporary file may remain");
    }

    #[test]
    fn keys_are_case_insensitive_and_every_occurrence_goes_away() {
        let sb = Sandbox::new();
        let blocks = vec![
            (BLOCK_STREAMINFO, streaminfo(44100, 2, 16, 10)),
            (
                BLOCK_VORBIS_COMMENT,
                vorbis_comment(&[
                    ("genre", "Indie"),
                    ("ARTIST", "Keep me"),
                    ("Genre", "Rock"),
                    ("GENRE", "Pop"),
                    ("comment", "bye"),
                    ("COMMENT", "bye too"),
                    ("TITLE", "x"),
                ]),
            ),
        ];
        let path = sb.put("a.flac", &flac_bytes(&blocks, AUDIO));
        let set = set_of(&[("gEnRe", "Jazz")]);
        let remove = vec!["Comment".to_string()];
        apply_edit(&path, &tags_edit(&set, &remove)).unwrap();
        let meta = read_file(&path).unwrap();
        assert_eq!(meta.tags["GENRE"], vec!["Jazz"]);
        assert!(!meta.tags.contains_key("COMMENT"));
        assert_eq!(meta.tag("ARTIST"), Some("Keep me"));
        assert_eq!(meta.tag("TITLE"), Some("x"));
    }

    #[test]
    fn replaced_values_keep_the_position_of_the_first_occurrence() {
        let sb = Sandbox::new();
        let blocks = vec![
            (BLOCK_STREAMINFO, streaminfo(44100, 2, 16, 10)),
            (
                BLOCK_VORBIS_COMMENT,
                vorbis_comment(&[("A", "1"), ("B", "2"), ("C", "3")]),
            ),
        ];
        let path = sb.put("a.flac", &flac_bytes(&blocks, AUDIO));
        let set = set_of(&[("B", "new"), ("D", "added")]);
        apply_edit(&path, &tags_edit(&set, &[])).unwrap();
        let raw = raw_blocks(&std::fs::read(&path).unwrap());
        let comments = parse_raw_comments(&raw[1].1).unwrap().comments;
        let text: Vec<String> = comments
            .iter()
            .map(|c| String::from_utf8_lossy(c).to_string())
            .collect();
        assert_eq!(text, vec!["A=1", "B=new", "C=3", "D=added"]);
    }

    #[test]
    fn a_key_in_both_set_and_remove_keeps_the_new_value() {
        let sb = Sandbox::new();
        let blocks = vec![
            (BLOCK_STREAMINFO, streaminfo(44100, 2, 16, 10)),
            (BLOCK_VORBIS_COMMENT, vorbis_comment(&[("A", "1")])),
        ];
        let path = sb.put("a.flac", &flac_bytes(&blocks, AUDIO));
        let set = set_of(&[("A", "2")]);
        let remove = vec!["a".to_string()];
        apply_edit(&path, &tags_edit(&set, &remove)).unwrap();
        assert_eq!(read_file(&path).unwrap().tags["A"], vec!["2"]);
    }

    #[test]
    fn comments_that_are_not_utf8_or_have_no_equals_survive_byte_for_byte() {
        let sb = Sandbox::new();
        let mut payload = Vec::new();
        payload.extend_from_slice(&3u32.to_le_bytes());
        payload.extend_from_slice(b"ven");
        payload.extend_from_slice(&3u32.to_le_bytes());
        for raw in [
            &b"ARTIST=Caf\xe9"[..],
            &b"no equals sign"[..],
            &b"TITLE=old"[..],
        ] {
            payload.extend_from_slice(&(raw.len() as u32).to_le_bytes());
            payload.extend_from_slice(raw);
        }
        payload.push(0x01); // a stray framing bit
        let blocks = vec![
            (BLOCK_STREAMINFO, streaminfo(44100, 2, 16, 10)),
            (BLOCK_VORBIS_COMMENT, payload),
        ];
        let path = sb.put("a.flac", &flac_bytes(&blocks, AUDIO));
        let set = set_of(&[("TITLE", "new")]);
        apply_edit(&path, &tags_edit(&set, &[])).unwrap();
        let raw = raw_blocks(&std::fs::read(&path).unwrap());
        let parsed = parse_raw_comments(&raw[1].1).unwrap();
        assert_eq!(parsed.comments[0], b"ARTIST=Caf\xe9");
        assert_eq!(parsed.comments[1], b"no equals sign");
        assert_eq!(parsed.comments[2], b"TITLE=new");
        assert_eq!(parsed.trailing, vec![0x01]);
    }

    #[test]
    fn a_missing_comment_block_is_created_right_after_streaminfo() {
        let sb = Sandbox::new();
        let blocks = vec![
            (BLOCK_STREAMINFO, streaminfo(44100, 2, 16, 10)),
            (3, vec![1u8; 18]),
            (BLOCK_PADDING, vec![0u8; 32]),
        ];
        let path = sb.put("a.flac", &flac_bytes(&blocks, AUDIO));
        let set = set_of(&[("TITLE", "Nuevo")]);
        apply_edit(&path, &tags_edit(&set, &[])).unwrap();
        let after = std::fs::read(&path).unwrap();
        let types: Vec<u8> = raw_blocks(&after).iter().map(|b| b.0).collect();
        assert_eq!(
            types,
            vec![BLOCK_STREAMINFO, BLOCK_VORBIS_COMMENT, 3, BLOCK_PADDING]
        );
        assert_eq!(read_file(&path).unwrap().tag("TITLE"), Some("Nuevo"));
        assert_eq!(audio_of(&after), AUDIO);
    }

    #[test]
    fn removing_from_a_file_without_comments_changes_nothing() {
        let sb = Sandbox::new();
        let before = flac_bytes(&[(BLOCK_STREAMINFO, streaminfo(44100, 2, 16, 10))], AUDIO);
        let path = sb.put("a.flac", &before);
        let set = BTreeMap::new();
        let remove = vec!["TITLE".to_string()];
        assert_eq!(
            apply_edit(&path, &tags_edit(&set, &remove)).unwrap(),
            EditOutcome::Unchanged
        );
        assert_eq!(std::fs::read(&path).unwrap(), before);
    }

    #[test]
    fn a_comment_block_past_the_reader_limit_is_edited_and_never_lost() {
        let sb = Sandbox::new();
        let huge = "z".repeat(MAX_COMMENT_BYTES as usize + 1024);
        let blocks = vec![
            (BLOCK_STREAMINFO, streaminfo(44100, 2, 16, 10)),
            (
                BLOCK_VORBIS_COMMENT,
                vorbis_comment(&[("TITLE", "Old"), ("LYRICS", &huge), ("ALBUM", "Keep")]),
            ),
        ];
        let path = sb.put("a.flac", &flac_bytes(&blocks, AUDIO));
        assert_eq!(
            read_file(&path).unwrap().tag("TITLE"),
            None,
            "the reader skips this block"
        );
        let set = set_of(&[("TITLE", "New")]);
        apply_edit(&path, &tags_edit(&set, &[])).unwrap();
        let full = read_with_limits(&mut File::open(&path).unwrap(), u32::MAX, u32::MAX).unwrap();
        assert_eq!(full.tags["TITLE"], vec!["New"]);
        assert_eq!(full.tags["LYRICS"][0].len(), huge.len());
        assert_eq!(full.tag("ALBUM"), Some("Keep"));
        assert_eq!(audio_of(&std::fs::read(&path).unwrap()), AUDIO);
    }

    #[test]
    fn a_comment_block_that_cannot_be_parsed_is_refused_and_left_intact() {
        // Neither a cover nor a tag edit may rewrite a file the reader cannot confirm.
        let sb = Sandbox::new();
        let junk = vec![0xeeu8; 16];
        let blocks = vec![
            (BLOCK_STREAMINFO, streaminfo(44100, 2, 16, 10)),
            (BLOCK_VORBIS_COMMENT, junk.clone()),
        ];
        let path = sb.put("a.flac", &flac_bytes(&blocks, AUDIO));
        let set = BTreeMap::new();
        let image = cover(JPEG);
        let err = apply_edit(
            &path,
            &FlacEdit {
                set: &set,
                remove: &[],
                cover: Some(&image),
            },
        )
        .unwrap_err();
        assert!(err.to_string().contains("dañado"), "{err}");
        let set = set_of(&[("TITLE", "x")]);
        assert!(apply_edit(&path, &tags_edit(&set, &[])).is_err());
        assert_eq!(raw_blocks(&std::fs::read(&path).unwrap())[1].1, junk);
        assert_eq!(sb.names(), vec!["a.flac"]);
    }

    #[test]
    fn a_leading_id3v2_tag_is_preserved_with_and_without_footer() {
        for footer in [false, true] {
            let sb = Sandbox::new();
            let mut id3 = id3v2(300, footer);
            id3[20] = 0xab; // a recognizable byte inside the tag
            let mut before = id3.clone();
            before.extend(flac_bytes(&rich_blocks(), AUDIO));
            let path = sb.put("a.flac", &before);
            let set = set_of(&[("TITLE", "With ID3")]);
            apply_edit(&path, &tags_edit(&set, &[])).unwrap();
            let after = std::fs::read(&path).unwrap();
            assert_eq!(&after[..id3.len()], &id3[..], "footer={footer}");
            assert_eq!(&after[id3.len()..id3.len() + 4], b"fLaC");
            assert_eq!(audio_of(&after), AUDIO);
            assert_eq!(read_file(&path).unwrap().tag("TITLE"), Some("With ID3"));
        }
    }

    #[test]
    fn a_new_cover_replaces_only_the_front_picture() {
        let sb = Sandbox::new();
        let path = sb.put("a.flac", &flac_bytes(&rich_blocks(), AUDIO));
        let image = cover(&png());
        let set = BTreeMap::new();
        apply_edit(
            &path,
            &FlacEdit {
                set: &set,
                remove: &[],
                cover: Some(&image),
            },
        )
        .unwrap();
        let meta = read_file(&path).unwrap();
        let seen: Vec<(u32, &str)> = meta
            .pictures
            .iter()
            .map(|p| (p.picture_type, p.mime.as_str()))
            .collect();
        assert_eq!(
            seen,
            vec![(4, "image/png"), (3, "image/png"), (5, "image/png")],
            "same places, same order"
        );
        assert_eq!(meta.pictures[0].data, b"back");
        assert_eq!(meta.pictures[1].data, png());
        assert_eq!(meta.pictures[2].data, b"leaflet");
        assert_eq!(meta.tag("TITLE"), Some("Old title"));
        assert_eq!(audio_of(&std::fs::read(&path).unwrap()), AUDIO);
    }

    #[test]
    fn a_duplicate_front_cover_is_dropped_with_the_replacement() {
        let sb = Sandbox::new();
        let blocks = vec![
            (BLOCK_STREAMINFO, streaminfo(44100, 2, 16, 10)),
            (BLOCK_PICTURE, picture(3, "image/jpeg", b"one")),
            (BLOCK_PICTURE, picture(3, "image/jpeg", b"two")),
        ];
        let path = sb.put("a.flac", &flac_bytes(&blocks, AUDIO));
        let image = cover(JPEG);
        let set = BTreeMap::new();
        apply_edit(
            &path,
            &FlacEdit {
                set: &set,
                remove: &[],
                cover: Some(&image),
            },
        )
        .unwrap();
        let after = std::fs::read(&path).unwrap();
        assert_eq!(
            block_flags(&after),
            vec![(BLOCK_STREAMINFO, false), (BLOCK_PICTURE, true)]
        );
        assert_eq!(read_file(&path).unwrap().pictures[0].data, JPEG);
    }

    #[test]
    fn a_cover_goes_before_the_trailing_padding_when_none_existed() {
        let sb = Sandbox::new();
        let blocks = vec![
            (BLOCK_STREAMINFO, streaminfo(44100, 2, 16, 10)),
            (BLOCK_PICTURE, picture(4, "image/png", b"back")),
            (BLOCK_PADDING, vec![0u8; 8]),
            (BLOCK_PADDING, vec![0u8; 4]),
        ];
        let path = sb.put("a.flac", &flac_bytes(&blocks, AUDIO));
        let image = cover(JPEG);
        let set = BTreeMap::new();
        apply_edit(
            &path,
            &FlacEdit {
                set: &set,
                remove: &[],
                cover: Some(&image),
            },
        )
        .unwrap();
        let types: Vec<u8> = raw_blocks(&std::fs::read(&path).unwrap())
            .iter()
            .map(|b| b.0)
            .collect();
        assert_eq!(
            types,
            vec![
                BLOCK_STREAMINFO,
                BLOCK_PICTURE,
                BLOCK_PICTURE,
                BLOCK_PADDING,
                BLOCK_PADDING
            ]
        );
        assert_eq!(read_file(&path).unwrap().cover().unwrap().data, JPEG);
    }

    #[test]
    fn exactly_the_final_block_carries_the_last_flag() {
        // The block that used to be last moves inward when a picture lands after it.
        let sb = Sandbox::new();
        let blocks = vec![
            (BLOCK_STREAMINFO, streaminfo(44100, 2, 16, 10)),
            (BLOCK_VORBIS_COMMENT, vorbis_comment(&[("A", "1")])),
        ];
        let path = sb.put("a.flac", &flac_bytes(&blocks, AUDIO));
        let image = cover(JPEG);
        let set = set_of(&[("A", "2")]);
        apply_edit(
            &path,
            &FlacEdit {
                set: &set,
                remove: &[],
                cover: Some(&image),
            },
        )
        .unwrap();
        let after = std::fs::read(&path).unwrap();
        assert_eq!(
            block_flags(&after),
            vec![
                (BLOCK_STREAMINFO, false),
                (BLOCK_VORBIS_COMMENT, false),
                (BLOCK_PICTURE, true)
            ]
        );
        assert_eq!(audio_of(&after), AUDIO);

        // A rewritten block that stays last keeps the flag.
        let sb = Sandbox::new();
        let path = sb.put("b.flac", &flac_bytes(&blocks, AUDIO));
        apply_edit(&path, &tags_edit(&set, &[])).unwrap();
        assert_eq!(
            block_flags(&std::fs::read(&path).unwrap()),
            vec![(BLOCK_STREAMINFO, false), (BLOCK_VORBIS_COMMENT, true)]
        );

        // A kept block that becomes last gains it, and the old last one loses it.
        let sb = Sandbox::new();
        let blocks = vec![
            (BLOCK_STREAMINFO, streaminfo(44100, 2, 16, 10)),
            (BLOCK_PADDING, vec![0u8; 16]),
        ];
        let path = sb.put("c.flac", &flac_bytes(&blocks, AUDIO));
        let empty = BTreeMap::new();
        let image = cover(JPEG);
        apply_edit(
            &path,
            &FlacEdit {
                set: &empty,
                remove: &[],
                cover: Some(&image),
            },
        )
        .unwrap();
        assert_eq!(
            block_flags(&std::fs::read(&path).unwrap()),
            vec![
                (BLOCK_STREAMINFO, false),
                (BLOCK_PICTURE, false),
                (BLOCK_PADDING, true)
            ]
        );
    }

    #[test]
    fn an_edit_that_changes_nothing_does_not_rewrite_the_file() {
        let sb = Sandbox::new();
        let blocks = vec![
            (BLOCK_STREAMINFO, streaminfo(44100, 2, 16, 10)),
            (BLOCK_VORBIS_COMMENT, vorbis_comment(&[("TITLE", "Same")])),
        ];
        let path = sb.put("a.flac", &flac_bytes(&blocks, AUDIO));
        let set = set_of(&[("title", "Same")]);
        // No temporary file is even created: the hook would panic.
        let options = WriteOptions {
            retry: &[],
            before_verify: Some(&|_| panic!("the file was rewritten")),
        };
        let outcome = apply_edit_with(&path, &tags_edit(&set, &[]), &options).unwrap();
        assert_eq!(outcome, EditOutcome::Unchanged);

        // The same cover twice: the second time is a no-op as well.
        let image = cover(JPEG);
        let empty = BTreeMap::new();
        let edit = FlacEdit {
            set: &empty,
            remove: &[],
            cover: Some(&image),
        };
        assert_eq!(apply_edit(&path, &edit).unwrap(), EditOutcome::Written);
        assert_eq!(
            apply_edit_with(&path, &edit, &options).unwrap(),
            EditOutcome::Unchanged
        );
    }

    #[test]
    fn a_failed_verification_leaves_the_original_intact_and_no_temporary_file() {
        type Hook = fn(&Path) -> io::Result<()>;
        let corruptions: [(&str, Hook, &str); 4] = [
            (
                "audio byte flipped",
                |p| {
                    let mut b = std::fs::read(p)?;
                    let n = b.len();
                    b[n - 2] ^= 0x01;
                    std::fs::write(p, b)
                },
                "bytes del audio",
            ),
            (
                "audio truncated",
                |p| {
                    let b = std::fs::read(p)?;
                    std::fs::write(p, &b[..b.len() - 1])
                },
                "largo del audio",
            ),
            (
                "kept block changed",
                |p| {
                    let mut b = std::fs::read(p)?;
                    // Inside the padding, which the rewrite must keep as it was.
                    let at = b.len() - AUDIO.len() - 1;
                    b[at] = 0x55;
                    std::fs::write(p, b)
                },
                "bytes de un bloque",
            ),
            (
                "not a FLAC any more",
                |p| std::fs::write(p, b"garbage"),
                "estructura",
            ),
        ];
        for (name, hook, expected) in corruptions {
            let sb = Sandbox::new();
            let before = flac_bytes(&rich_blocks(), AUDIO);
            let path = sb.put("a.flac", &before);
            let set = set_of(&[("TITLE", "Never written")]);
            let options = WriteOptions {
                retry: &[],
                before_verify: Some(&hook),
            };
            let err = apply_edit_with(&path, &tags_edit(&set, &[]), &options).unwrap_err();
            assert!(
                matches!(err, FlacError::Verify(what) if what == expected),
                "{name}: {err}"
            );
            assert_eq!(
                std::fs::read(&path).unwrap(),
                before,
                "{name}: the original must be intact"
            );
            assert_eq!(
                sb.names(),
                vec!["a.flac"],
                "{name}: the temporary file must be gone"
            );
        }
    }

    #[test]
    fn verification_compares_what_the_reader_sees_against_the_request() {
        let before = read(&mut Cursor::new(flac_bytes(&rich_blocks(), AUDIO))).unwrap();
        let mut set = BTreeMap::new();
        set.insert("TITLE".to_string(), "T");
        let remove = vec!["LOG".to_string()];
        let image = cover(JPEG);

        let mut good = before.clone();
        good.tags.insert("TITLE".into(), vec!["T".into()]);
        good.tags.remove("LOG");
        let at = good
            .pictures
            .iter()
            .position(|p| p.picture_type == 3)
            .unwrap();
        good.pictures[at] = Picture {
            picture_type: 3,
            mime: "image/jpeg".into(),
            data: JPEG.to_vec(),
        };
        verify_meta(&before, &good, &set, &remove, Some(&image)).unwrap();

        let fails = |after: &FlacMeta, cover: Option<&CoverImage>| match verify_meta(
            &before, after, &set, &remove, cover,
        ) {
            Err(FlacError::Verify(what)) => what,
            other => panic!("{other:?}"),
        };
        let mut m = good.clone();
        m.stream_info.as_mut().unwrap().total_samples += 1;
        assert_eq!(fails(&m, Some(&image)), "STREAMINFO");

        let mut m = good.clone();
        m.tags.insert("TITLE".into(), vec!["Other".into()]);
        assert_eq!(fails(&m, Some(&image)), "etiquetas");
        let mut m = good.clone();
        m.tags.insert("LOG".into(), vec!["ripped".into()]);
        assert_eq!(fails(&m, Some(&image)), "etiquetas");
        let mut m = good.clone();
        m.tags.remove("ISRC");
        assert_eq!(fails(&m, Some(&image)), "etiquetas");

        let mut m = good.clone();
        m.pictures[0].data = b"changed".to_vec();
        assert_eq!(fails(&m, Some(&image)), "imágenes");

        let mut m = good.clone();
        m.pictures[at].data = b"not the cover".to_vec();
        assert_eq!(fails(&m, Some(&image)), "portada");
        let mut m = good.clone();
        m.pictures[at].mime = "image/png".into();
        assert_eq!(fails(&m, Some(&image)), "portada");
        let mut m = good.clone();
        m.pictures.push(good.pictures[at].clone());
        assert_eq!(fails(&m, Some(&image)), "portada");
        // With no new cover the old one must still be there.
        assert_eq!(fails(&good, None), "portada");
    }

    #[test]
    fn a_block_over_the_format_limit_is_rejected_before_writing() {
        let sb = Sandbox::new();
        let before = flac_bytes(&rich_blocks(), AUDIO);
        let path = sb.put("a.flac", &before);
        let set = set_of(&[("LYRICS", &"x".repeat(MAX_BLOCK_BYTES as usize))]);
        let options = WriteOptions {
            retry: &[],
            before_verify: Some(&|_| panic!("it must not get this far")),
        };
        let err = apply_edit_with(&path, &tags_edit(&set, &[]), &options).unwrap_err();
        assert!(matches!(err, FlacError::Rejected(_)), "{err}");
        assert_eq!(std::fs::read(&path).unwrap(), before);
        assert_eq!(sb.names(), vec!["a.flac"]);
    }

    #[test]
    fn a_block_exactly_at_the_format_limit_is_accepted() {
        let sb = Sandbox::new();
        let blocks = vec![(BLOCK_STREAMINFO, streaminfo(44100, 2, 16, 10))];
        let path = sb.put("a.flac", &flac_bytes(&blocks, AUDIO));
        // Vendor length + vendor + count + entry length + "K=" + value = 16 MiB - 1.
        let overhead = 4 + NEW_BLOCK_VENDOR.len() + 4 + 4 + 2;
        let set = set_of(&[("K", &"x".repeat(MAX_BLOCK_BYTES as usize - overhead))]);
        assert_eq!(
            apply_edit(&path, &tags_edit(&set, &[])).unwrap(),
            EditOutcome::Written
        );
        let raw = raw_blocks(&std::fs::read(&path).unwrap());
        assert_eq!(raw[1].1.len(), MAX_BLOCK_BYTES as usize);
    }

    #[test]
    fn a_temporary_file_can_never_be_taken_for_a_track() {
        let sb = Sandbox::new();
        let (temp, _file) = TempFile::create_in(&sb.0).unwrap();
        assert!(temp.path().is_file());
        assert_ne!(
            temp.path().extension().unwrap().to_ascii_lowercase(),
            "flac"
        );
        let path = temp.path().to_path_buf();
        drop(_file);
        drop(temp);
        assert!(!path.exists(), "a temporary file cleans itself");
    }

    #[test]
    fn a_read_only_file_is_refused_and_stays_read_only() {
        let sb = Sandbox::new();
        let before = flac_bytes(&rich_blocks(), AUDIO);
        let path = sb.put("a.flac", &before);
        let mut perms = std::fs::metadata(&path).unwrap().permissions();
        perms.set_readonly(true);
        std::fs::set_permissions(&path, perms.clone()).unwrap();
        let set = set_of(&[("TITLE", "x")]);
        let err = apply_edit(&path, &tags_edit(&set, &[])).unwrap_err();
        assert!(
            matches!(&err, FlacError::Rejected(why) if why.contains("solo lectura")),
            "{err}"
        );
        assert_eq!(std::fs::read(&path).unwrap(), before);
        assert!(std::fs::metadata(&path).unwrap().permissions().readonly());
        assert_eq!(sb.names(), vec!["a.flac"]);
        // Sandbox cleanup needs it writable again.
        #[allow(clippy::permissions_set_readonly_false)]
        perms.set_readonly(false);
        std::fs::set_permissions(&path, perms).unwrap();
    }

    #[test]
    fn bad_keys_and_damaged_files_are_refused_without_touching_anything() {
        let sb = Sandbox::new();
        let before = flac_bytes(&rich_blocks(), AUDIO);
        let path = sb.put("a.flac", &before);
        for key in ["", "  ", "A=B", "T\u{ed}TULO", "NEW\nLINE"] {
            let set = set_of(&[(key, "x")]);
            let err = apply_edit(&path, &tags_edit(&set, &[])).unwrap_err();
            assert!(matches!(err, FlacError::Rejected(_)), "{key:?}: {err}");
            let set = BTreeMap::new();
            let remove = vec![key.to_string()];
            assert!(
                apply_edit(&path, &tags_edit(&set, &remove)).is_err(),
                "{key:?} in remove"
            );
        }
        assert_eq!(std::fs::read(&path).unwrap(), before);

        let not_flac = sb.put("b.flac", b"RIFF....");
        let set = set_of(&[("TITLE", "x")]);
        assert!(matches!(
            apply_edit(&not_flac, &tags_edit(&set, &[])),
            Err(FlacError::NotFlac)
        ));

        // A block that claims to run past the end of the file.
        let mut truncated = b"fLaC".to_vec();
        truncated.extend(block(BLOCK_STREAMINFO, false, &streaminfo(44100, 2, 16, 1)));
        truncated.extend([0x84, 0x00, 0x10, 0x00]);
        truncated.extend([0u8; 16]);
        let truncated_path = sb.put("c.flac", &truncated);
        assert!(matches!(
            apply_edit(&truncated_path, &tags_edit(&set, &[])),
            Err(FlacError::Corrupt(_))
        ));
        assert_eq!(std::fs::read(&truncated_path).unwrap(), truncated);

        // The reserved block type 127 means the "metadata" is not metadata.
        let mut invalid = b"fLaC".to_vec();
        invalid.extend(block(BLOCK_STREAMINFO, false, &streaminfo(44100, 2, 16, 1)));
        invalid.extend(block(BLOCK_INVALID, true, &[0u8; 4]));
        let invalid_path = sb.put("d.flac", &invalid);
        assert!(matches!(
            apply_edit(&invalid_path, &tags_edit(&set, &[])),
            Err(FlacError::Corrupt(_))
        ));

        // No STREAMINFO, or one too short to hold its fields.
        let none = sb.put(
            "e.flac",
            &flac_bytes(&[(BLOCK_VORBIS_COMMENT, vorbis_comment(&[]))], AUDIO),
        );
        assert!(matches!(
            apply_edit(&none, &tags_edit(&set, &[])),
            Err(FlacError::Corrupt("sin STREAMINFO"))
        ));
        let short = sb.put(
            "f.flac",
            &flac_bytes(&[(BLOCK_STREAMINFO, vec![0u8; 33])], AUDIO),
        );
        assert!(matches!(
            apply_edit(&short, &tags_edit(&set, &[])),
            Err(FlacError::Corrupt("sin STREAMINFO"))
        ));

        assert_eq!(sb.names().iter().filter(|n| n.ends_with(".tmp")).count(), 0);
    }

    #[test]
    fn covers_are_recognized_by_signature_and_bounded_in_size() {
        assert_eq!(cover(JPEG).mime(), "image/jpeg");
        assert_eq!(cover(JPEG).extension(), "jpg");
        assert_eq!(cover(&png()).mime(), "image/png");
        assert_eq!(cover(&png()).extension(), "png");
        assert!(matches!(
            CoverImage::from_bytes(b"GIF89a....".to_vec()),
            Err(FlacError::Rejected(_))
        ));
        assert!(matches!(
            CoverImage::from_bytes(Vec::new()),
            Err(FlacError::Rejected(_))
        ));
        assert!(
            CoverImage::from_bytes(vec![0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a]).is_err(),
            "cut signature"
        );
        let mut at_limit = vec![0u8; MAX_PICTURE_BYTES as usize];
        at_limit[..3].copy_from_slice(&[0xff, 0xd8, 0xff]);
        assert!(CoverImage::from_bytes(at_limit.clone()).is_ok());
        at_limit.push(0);
        assert!(matches!(
            CoverImage::from_bytes(at_limit),
            Err(FlacError::Rejected(_))
        ));
    }

    #[test]
    fn picture_blocks_carry_the_image_dimensions() {
        assert_eq!(image_dimensions(&png()), (64, 48, 32));
        assert_eq!(image_dimensions(JPEG), (30, 20, 24));
        assert_eq!(
            image_dimensions(&[0xff, 0xd8, 0xff]),
            (0, 0, 0),
            "cut files are unknown, not an error"
        );
        let payload = cover(&png()).picture_payload();
        let p = parse_picture(&payload).unwrap();
        assert_eq!((p.picture_type, p.mime.as_str()), (3, "image/png"));
        assert_eq!(p.data, png());
        // Width and height follow the type, the mime and the empty description.
        let at = 4 + 4 + "image/png".len() + 4;
        assert_eq!(&payload[at..at + 4], &64u32.to_be_bytes());
        assert_eq!(&payload[at + 4..at + 8], &48u32.to_be_bytes());
    }

    #[test]
    fn same_audio_compares_past_different_metadata() {
        let sb = Sandbox::new();
        let a = sb.put("a.flac", &flac_bytes(&rich_blocks(), AUDIO));
        let b = sb.put(
            "b.flac",
            &flac_bytes(&[(BLOCK_STREAMINFO, streaminfo(44100, 2, 16, 1))], AUDIO),
        );
        assert!(same_audio(&a, &b).unwrap());
        let mut other = AUDIO.to_vec();
        other[3] ^= 1;
        let c = sb.put("c.flac", &flac_bytes(&rich_blocks(), &other));
        assert!(!same_audio(&a, &c).unwrap());
        let d = sb.put("d.flac", &flac_bytes(&rich_blocks(), &AUDIO[..5]));
        assert!(!same_audio(&a, &d).unwrap());
    }

    #[test]
    fn retry_waits_only_on_transient_errors() {
        let mut calls = 0;
        let delays = [Duration::ZERO; 2];
        let shared = || io::Error::from_raw_os_error(ERROR_SHARING_VIOLATION);
        let r: io::Result<()> = retry_while(&delays, is_share_violation, || {
            calls += 1;
            if calls < 3 {
                Err(shared())
            } else {
                Ok(())
            }
        });
        assert!(r.is_ok());
        assert_eq!(calls, 3);

        let mut calls = 0;
        let r: io::Result<()> = retry_while(&delays, is_share_violation, || {
            calls += 1;
            Err(shared())
        });
        assert!(r.is_err());
        assert_eq!(calls, 3, "the first attempt plus one per delay");

        let mut calls = 0;
        let r: io::Result<()> = retry_while(&delays, is_share_violation, || {
            calls += 1;
            Err(io::Error::from_raw_os_error(2))
        });
        assert!(r.is_err());
        assert_eq!(calls, 1, "file not found is not worth a retry");

        assert!(is_share_violation(&io::Error::from_raw_os_error(
            ERROR_LOCK_VIOLATION
        )));
        assert!(!is_share_violation(&io::Error::from_raw_os_error(
            ERROR_ACCESS_DENIED
        )));
        assert!(is_rename_blocked(&io::Error::from_raw_os_error(
            ERROR_ACCESS_DENIED
        )));
    }

    #[cfg(windows)]
    mod locked_files {
        use super::*;
        use std::os::windows::fs::OpenOptionsExt;
        const SHARE_READ: u32 = 1;
        const DELAYS: [Duration; 6] = [Duration::from_millis(50); 6];

        /// Holds the file with no sharing at all, so even opening it fails.
        fn hold_exclusive(path: &Path) -> File {
            OpenOptions::new()
                .read(true)
                .share_mode(0)
                .open(path)
                .unwrap()
        }

        /// Holds it like a player would: others may read, nobody may replace it.
        fn hold_readable(path: &Path) -> File {
            OpenOptions::new()
                .read(true)
                .share_mode(SHARE_READ)
                .open(path)
                .unwrap()
        }

        #[test]
        fn a_file_that_stays_locked_is_reported_and_left_intact() {
            for hold in [hold_exclusive as fn(&Path) -> File, hold_readable] {
                let sb = Sandbox::new();
                let before = flac_bytes(&rich_blocks(), AUDIO);
                let path = sb.put("a.flac", &before);
                let lock = hold(&path);
                let set = set_of(&[("TITLE", "x")]);
                let options = WriteOptions {
                    retry: &DELAYS,
                    before_verify: None,
                };
                let err = apply_edit_with(&path, &tags_edit(&set, &[]), &options).unwrap_err();
                assert!(matches!(err, FlacError::InUse), "{err}");
                drop(lock);
                assert_eq!(std::fs::read(&path).unwrap(), before);
                assert_eq!(
                    sb.names(),
                    vec!["a.flac"],
                    "the temporary file must be cleaned"
                );
            }
        }

        #[test]
        fn a_lock_released_in_time_lets_the_edit_through() {
            for hold in [hold_exclusive as fn(&Path) -> File, hold_readable] {
                let sb = Sandbox::new();
                let path = sb.put("a.flac", &flac_bytes(&rich_blocks(), AUDIO));
                let lock = hold(&path);
                let releaser = std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_millis(120));
                    drop(lock);
                });
                let set = set_of(&[("TITLE", "After the lock")]);
                let options = WriteOptions {
                    retry: &DELAYS,
                    before_verify: None,
                };
                apply_edit_with(&path, &tags_edit(&set, &[]), &options).unwrap();
                releaser.join().unwrap();
                assert_eq!(
                    read_file(&path).unwrap().tag("TITLE"),
                    Some("After the lock")
                );
                assert_eq!(sb.names(), vec!["a.flac"]);
            }
        }
    }

    // ------------------------------------------------------------ measuring

    /// A FLAC whose STREAMINFO declares `declared` samples and whose audio holds
    /// `frames` frames of `block` samples.
    fn file_with_frames(declared: u64, frames: u64, block: u32, md5: bool) -> Vec<u8> {
        let mut si = streaminfo_blocks(44100, 2, 16, declared, block);
        if md5 {
            si[18] = 0x5a;
        }
        let mut audio = Vec::new();
        for n in 0..frames {
            audio.extend(fixed_frame(n, block, 700 + (n % 5) as usize));
        }
        file_with_audio(&[(BLOCK_STREAMINFO, si)], &audio)
    }

    #[test]
    fn a_complete_file_measures_its_declared_length() {
        let sb = Sandbox::new();
        let path = sb.put("a.flac", &file_with_frames(4096 * 100, 100, 4096, true));
        let p = probe_audio(&path).unwrap();
        assert!((p.declared_seconds - 4096.0 * 100.0 / 44100.0).abs() < 1e-9);
        assert!((p.audio_end_seconds.unwrap() - p.declared_seconds).abs() < 1e-9);
        assert!(!p.md5_unset);
    }

    #[test]
    fn a_truncated_file_measures_where_its_audio_stops() {
        let sb = Sandbox::new();
        // Declares 1000 frames, holds 300: the shape of an aborted rip.
        let path = sb.put("a.flac", &file_with_frames(4096 * 1000, 300, 4096, false));
        let p = probe_audio(&path).unwrap();
        assert!((p.declared_seconds - 4096.0 * 1000.0 / 44100.0).abs() < 1e-9);
        assert!((p.audio_end_seconds.unwrap() - 4096.0 * 300.0 / 44100.0).abs() < 1e-9);
        assert!(p.md5_unset);

        // Cut in the middle of the last frame: the header still counts.
        let mut cut = file_with_frames(4096 * 1000, 300, 4096, false);
        cut.truncate(cut.len() - 300);
        let path = sb.put("b.flac", &cut);
        let p = probe_audio(&path).unwrap();
        assert!((p.audio_end_seconds.unwrap() - 4096.0 * 300.0 / 44100.0).abs() < 1e-9);
    }

    #[test]
    fn the_last_frame_may_be_shorter_than_the_others() {
        let sb = Sandbox::new();
        let si = streaminfo_blocks(44100, 2, 16, 4096 * 10 + 1000, 4096);
        let mut audio = Vec::new();
        for n in 0..10 {
            audio.extend(fixed_frame(n, 4096, 500));
        }
        audio.extend(fixed_frame(10, 1000, 200));
        let path = sb.put(
            "a.flac",
            &file_with_audio(&[(BLOCK_STREAMINFO, si)], &audio),
        );
        let p = probe_audio(&path).unwrap();
        assert!((p.audio_end_seconds.unwrap() - (4096.0 * 10.0 + 1000.0) / 44100.0).abs() < 1e-9);
    }

    #[test]
    fn variable_blocksize_streams_use_the_sample_number() {
        let sb = Sandbox::new();
        let si = streaminfo_blocks(44100, 2, 16, 0, 4096);
        let mut audio = Vec::new();
        let mut sample = 0u64;
        for size in [4096u32, 2048, 1024, 4096] {
            audio.extend(variable_frame(sample, size, 300));
            sample += u64::from(size);
        }
        let path = sb.put(
            "a.flac",
            &file_with_audio(&[(BLOCK_STREAMINFO, si)], &audio),
        );
        let p = probe_audio(&path).unwrap();
        assert!((p.audio_end_seconds.unwrap() - sample as f64 / 44100.0).abs() < 1e-9);
    }

    #[test]
    fn frame_numbers_use_the_multibyte_coding() {
        // Past frame 127 the number takes two bytes, past 2047 three.
        let sb = Sandbox::new();
        let si = streaminfo_blocks(44100, 2, 16, 0, 576);
        let mut audio = Vec::new();
        for n in 3000..3004 {
            audio.extend(fixed_frame(n, 576, 100));
        }
        let path = sb.put(
            "a.flac",
            &file_with_audio(&[(BLOCK_STREAMINFO, si)], &audio),
        );
        let p = probe_audio(&path).unwrap();
        assert!((p.audio_end_seconds.unwrap() - 3004.0 * 576.0 / 44100.0).abs() < 1e-9);
    }

    #[test]
    fn only_the_tail_of_the_file_is_searched() {
        // Frames only before the 2 MiB tail: this is reported as not measurable.
        let sb = Sandbox::new();
        let si = streaminfo_blocks(44100, 2, 16, 4096, 4096);
        let mut audio = fixed_frame(0, 4096, 100);
        audio.extend(std::iter::repeat_n(0u8, AUDIO_TAIL_BYTES as usize));
        let path = sb.put(
            "a.flac",
            &file_with_audio(&[(BLOCK_STREAMINFO, si.clone())], &audio),
        );
        assert_eq!(probe_audio(&path).unwrap().audio_end_seconds, None);
        // One byte less and the frame is inside the window (zeros after it are garbage).
        audio.truncate(audio.len() - 500);
        let path = sb.put(
            "b.flac",
            &file_with_audio(&[(BLOCK_STREAMINFO, si)], &audio),
        );
        assert!(
            (probe_audio(&path).unwrap().audio_end_seconds.unwrap() - 4096.0 / 44100.0).abs()
                < 1e-9
        );
    }

    #[test]
    fn a_chance_header_in_the_payload_does_not_count_as_the_end() {
        let si = streaminfo(44100, 2, 16, 0);
        let parsed = parse_streaminfo(&si);
        let mut tail = Vec::new();
        for n in 0..5 {
            tail.extend(fixed_frame(n, 4096, 300));
        }
        // A byte-perfect header with a far-away frame number, with no frame before it.
        tail.extend(fixed_frame(9_000_000, 4096, 300));
        assert_eq!(last_audio_sample(&tail, &parsed, 4096), Some(4096 * 5));
    }

    #[test]
    fn a_lone_frame_is_accepted_when_nothing_links_up() {
        let parsed = parse_streaminfo(&streaminfo(44100, 2, 16, 0));
        let tail = fixed_frame(7, 4096, 300);
        assert_eq!(last_audio_sample(&tail, &parsed, 4096), Some(4096 * 8));
        assert_eq!(last_audio_sample(&[], &parsed, 4096), None);
        assert_eq!(last_audio_sample(&[0xff], &parsed, 4096), None);
    }

    #[test]
    fn an_unfinished_streaminfo_without_block_size_still_measures() {
        let parsed = parse_streaminfo(&streaminfo(44100, 2, 16, 0));
        let mut tail = Vec::new();
        for n in 10..14 {
            tail.extend(fixed_frame(n, 4096, 300));
        }
        assert_eq!(last_audio_sample(&tail, &parsed, 0), Some(4096 * 14));
    }

    #[test]
    fn frame_headers_are_checked_field_by_field() {
        let si = parse_streaminfo(&streaminfo(44100, 2, 16, 0));
        let good = fixed_frame(3, 4096, 0);
        assert_eq!(
            parse_frame_header(&good, &si, 4096),
            Some(FrameCandidate {
                variable: false,
                number: 3,
                block_size: 4096
            })
        );
        // Flipping a covered byte breaks the CRC-8.
        let mut bad_crc = good.clone();
        let crc_at = good.len() - 1;
        bad_crc[crc_at] ^= 0x01;
        assert_eq!(parse_frame_header(&bad_crc, &si, 4096), None);
        // Fields that disagree with STREAMINFO are rejected even with a valid CRC.
        let other_rate = parse_streaminfo(&streaminfo(48000, 2, 16, 0));
        assert_eq!(parse_frame_header(&good, &other_rate, 4096), None);
        let other_channels = parse_streaminfo(&streaminfo(44100, 1, 16, 0));
        assert_eq!(parse_frame_header(&good, &other_channels, 4096), None);
        let other_depth = parse_streaminfo(&streaminfo(44100, 2, 24, 0));
        assert_eq!(parse_frame_header(&good, &other_depth, 4096), None);
        assert_eq!(
            parse_frame_header(&good, &si, 2048),
            None,
            "larger than the declared maximum"
        );
        // No sync, or cut before the checksum.
        assert_eq!(
            parse_frame_header(&[0x00, 0xf8, 0xc9, 0x18, 0x00, 0x00], &si, 4096),
            None
        );
        assert_eq!(parse_frame_header(&good[..4], &si, 4096), None);

        // CRC-8 known answer: the check value of this polynomial for "123456789".
        assert_eq!(crc8(b"123456789"), 0xf4);
    }

    #[test]
    fn coded_numbers_decode_like_utf8() {
        assert_eq!(decode_coded_number(&[0x05]), Some((5, 1)));
        assert_eq!(decode_coded_number(&[0xc2, 0xa2]), Some((0xa2, 2)));
        assert_eq!(decode_coded_number(&[0xe0, 0xb0, 0x80]), Some((0xc00, 3)));
        assert_eq!(
            decode_coded_number(&[0xf0, 0x90, 0x80, 0x80]),
            Some((0x10000, 4))
        );
        assert_eq!(
            decode_coded_number(&[0xf8, 0x88, 0x80, 0x80, 0x80]),
            Some((0x200000, 5))
        );
        assert_eq!(
            decode_coded_number(&[0xfc, 0x84, 0x80, 0x80, 0x80, 0x80]),
            Some((0x4000000, 6))
        );
        assert_eq!(
            decode_coded_number(&[0xfe, 0x82, 0x80, 0x80, 0x80, 0x80, 0x80]),
            Some((0x80000000, 7))
        );
        assert_eq!(
            decode_coded_number(&[0x80]),
            None,
            "a continuation byte cannot start a number"
        );
        assert_eq!(decode_coded_number(&[0xff, 0x80]), None);
        assert_eq!(decode_coded_number(&[0xc2, 0x41]), None, "bad continuation");
        assert_eq!(decode_coded_number(&[0xc2]), None, "cut short");
        assert_eq!(decode_coded_number(&[]), None);
    }

    #[test]
    fn audio_measure_fails_cleanly_on_bad_files() {
        let sb = Sandbox::new();
        let path = sb.put("a.flac", b"not a flac");
        assert!(matches!(probe_audio(&path), Err(FlacError::NotFlac)));
        // A frame that takes its rate from STREAMINFO passes the header checks even
        // when that rate is zero: no sample rate, no seconds.
        let mut frame = vec![0xff, 0xf8, 0xc0, 0x18, 0x00];
        frame.push(crc8(&frame));
        let path = sb.put(
            "b.flac",
            &file_with_audio(&[(BLOCK_STREAMINFO, streaminfo(0, 2, 16, 0))], &frame),
        );
        assert_eq!(probe_audio(&path).unwrap().audio_end_seconds, None);
    }

    /// Prints the measure of the file named by RAYAO_PROBE (read only).
    #[test]
    #[ignore = "needs RAYAO_PROBE pointing at a real FLAC"]
    fn probe_real_file_from_env() {
        let path = std::env::var("RAYAO_PROBE").unwrap();
        let p = probe_audio(Path::new(&path)).unwrap();
        println!(
            "{path}: declared {:.2} min, audio ends at {:?} min, md5 unset {}",
            p.declared_seconds / 60.0,
            p.audio_end_seconds.map(|s| s / 60.0),
            p.md5_unset
        );
    }

    /// Manual check on a copy of a real rip. Never writes to the Music folder.
    #[test]
    #[ignore = "manual: set RAYAO_REAL_ALBUM to a folder with real ripped FLACs, then run with --include-ignored"]
    fn real_file_edit_on_a_copy() {
        let dir = std::env::var_os("RAYAO_REAL_ALBUM")
            .map(std::path::PathBuf::from)
            .expect("set RAYAO_REAL_ALBUM to a folder with real ripped FLACs");
        let source = std::fs::read_dir(&dir)
            .ok()
            .and_then(|d| {
                d.flatten().map(|e| e.path()).find(|p| {
                    p.extension()
                        .is_some_and(|e| e.eq_ignore_ascii_case("flac"))
                })
            })
            .expect("RAYAO_REAL_ALBUM has no .flac file");
        let sb = Sandbox::new();
        let copy = sb.0.join("copy.flac");
        std::fs::copy(&source, &copy).unwrap();
        let before_meta = read_file(&copy).unwrap();
        let probe = probe_audio(&copy).unwrap();
        println!("{probe:?}");
        assert!((probe.audio_end_seconds.unwrap() - probe.declared_seconds).abs() < 0.2);
        let set = set_of(&[("TITLE", "Editado por Rayao")]);
        let image = cover(JPEG);
        assert_eq!(
            apply_edit(
                &copy,
                &FlacEdit {
                    set: &set,
                    remove: &[],
                    cover: Some(&image)
                }
            )
            .unwrap(),
            EditOutcome::Written
        );
        assert!(same_audio(&source, &copy).unwrap());
        let meta = read_file(&copy).unwrap();
        assert_eq!(meta.tag("TITLE"), Some("Editado por Rayao"));
        assert_eq!(meta.tag("ALBUM"), before_meta.tag("ALBUM"));
        assert_eq!(meta.stream_info, before_meta.stream_info);
    }
}
