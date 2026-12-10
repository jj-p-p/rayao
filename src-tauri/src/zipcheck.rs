//! Structural validation of a skin archive, done in Rust before the bytes are stored
//! or handed to the webview. Webamp opens skins with JSZip, which inflates an entry on
//! demand and only notices a lying header after the whole entry has been inflated in
//! memory, so a 20 MB archive that passes a size check can still expand to gigabytes.
//!
//! What is checked: the end-of-central-directory record and the central directory
//! (no ZIP64, no multi-disk, no encryption, only stored and deflate), a cap on the
//! number of entries and on the declared uncompressed total, a compression ratio cap,
//! safe entry names, and then every entry is actually inflated by a counting inflater
//! (RFC 1951, no output kept) to prove that it yields exactly the declared size and
//! CRC-32. The archive is read the way JSZip reads it: the sizes come from the central
//! directory and the data starts after the local header found at the recorded offset.

/// Most entries a skin may have (real skins have a few dozen).
pub const MAX_ENTRIES: usize = 500;
/// Most bytes all entries may expand to (a classic skin is well under 2 MiB).
pub const MAX_TOTAL_UNCOMPRESSED: u64 = 64 * 1024 * 1024;
/// Highest allowed uncompressed:compressed ratio of one entry.
pub const MAX_RATIO: u64 = 100;
/// Entries smaller than this skip the ratio check: a flat-colored bitmap of a few
/// dozen KiB legitimately compresses far beyond 100:1 and cannot hurt anybody; the
/// total cap bounds the sum of such entries.
const RATIO_FLOOR: u64 = 256 * 1024;

const EOCD_SIG: &[u8; 4] = b"PK\x05\x06";
const ZIP64_LOCATOR_SIG: &[u8; 4] = b"PK\x06\x07";
const CENTRAL_SIG: &[u8; 4] = b"PK\x01\x02";
const LOCAL_SIG: &[u8; 4] = b"PK\x03\x04";

fn invalid(why: &str) -> String {
    format!("La skin no es un ZIP válido: {why}.")
}

fn u16_at(b: &[u8], at: usize) -> u16 {
    u16::from_le_bytes([b[at], b[at + 1]])
}

fn u32_at(b: &[u8], at: usize) -> u32 {
    u32::from_le_bytes([b[at], b[at + 1], b[at + 2], b[at + 3]])
}

struct Entry<'a> {
    name: &'a [u8],
    method: u16,
    crc: u32,
    compressed: u64,
    uncompressed: u64,
    local_offset: u64,
}

/// Validates a skin archive; see the module documentation for the rules.
pub fn validate(bytes: &[u8]) -> Result<(), String> {
    let entries = read_central_directory(bytes)?;
    let mut total: u64 = 0;
    for e in &entries {
        check_name(e.name)?;
        total = total.saturating_add(e.uncompressed);
        if total > MAX_TOTAL_UNCOMPRESSED {
            return Err(format!(
                "La skin se descomprime a más de {} MB.",
                MAX_TOTAL_UNCOMPRESSED / (1024 * 1024)
            ));
        }
        if e.uncompressed >= RATIO_FLOOR && e.uncompressed > e.compressed.saturating_mul(MAX_RATIO)
        {
            return Err("La skin tiene un archivo con una compresión sospechosa.".to_string());
        }
    }
    // Only now, with every cheap limit satisfied, spend time proving the data.
    for e in &entries {
        verify_entry(bytes, e)?;
    }
    Ok(())
}

fn read_central_directory(bytes: &[u8]) -> Result<Vec<Entry<'_>>, String> {
    if bytes.len() < 22 {
        return Err(invalid("es demasiado corto"));
    }
    // The last end-of-central-directory signature wins, like in JSZip.
    let lowest = bytes.len().saturating_sub(22 + 65_535);
    let eocd = (lowest..=bytes.len() - 22)
        .rev()
        .find(|&i| &bytes[i..i + 4] == EOCD_SIG)
        .ok_or_else(|| invalid("no tiene directorio central"))?;
    if eocd >= 20 && &bytes[eocd - 20..eocd - 16] == ZIP64_LOCATOR_SIG {
        return Err("La skin usa ZIP64, que no se admite.".to_string());
    }
    let disk = u16_at(bytes, eocd + 4);
    let cd_disk = u16_at(bytes, eocd + 6);
    let on_disk = u16_at(bytes, eocd + 8);
    let total = u16_at(bytes, eocd + 10);
    let cd_size = u32_at(bytes, eocd + 12);
    let cd_offset = u32_at(bytes, eocd + 16);
    let comment = u16_at(bytes, eocd + 20) as usize;
    if total == 0xFFFF || cd_size == 0xFFFF_FFFF || cd_offset == 0xFFFF_FFFF {
        return Err("La skin usa ZIP64, que no se admite.".to_string());
    }
    if disk != 0 || cd_disk != 0 || on_disk != total {
        return Err(invalid("está dividido en varios discos"));
    }
    if eocd + 22 + comment > bytes.len() {
        return Err(invalid("el comentario final está truncado"));
    }
    if total as usize > MAX_ENTRIES {
        return Err(format!(
            "La skin tiene demasiados archivos (máximo {MAX_ENTRIES})."
        ));
    }
    let cd_start = cd_offset as usize;
    let cd_end = cd_start
        .checked_add(cd_size as usize)
        .filter(|&end| end <= eocd)
        .ok_or_else(|| invalid("el directorio central queda fuera del archivo"))?;

    let mut out = Vec::with_capacity(total as usize);
    let mut p = cd_start;
    for _ in 0..total {
        if p + 46 > cd_end || &bytes[p..p + 4] != CENTRAL_SIG {
            return Err(invalid("el directorio central está dañado"));
        }
        let flags = u16_at(bytes, p + 8);
        let method = u16_at(bytes, p + 10);
        let crc = u32_at(bytes, p + 16);
        let compressed = u32_at(bytes, p + 20);
        let uncompressed = u32_at(bytes, p + 24);
        let name_len = u16_at(bytes, p + 28) as usize;
        let extra_len = u16_at(bytes, p + 30) as usize;
        let comment_len = u16_at(bytes, p + 32) as usize;
        let entry_disk = u16_at(bytes, p + 34);
        let local_offset = u32_at(bytes, p + 42);
        let next = p + 46 + name_len + extra_len + comment_len;
        if next > cd_end {
            return Err(invalid("el directorio central está dañado"));
        }
        if compressed == 0xFFFF_FFFF || uncompressed == 0xFFFF_FFFF || local_offset == 0xFFFF_FFFF {
            return Err("La skin usa ZIP64, que no se admite.".to_string());
        }
        if flags & 0x41 != 0 {
            return Err("La skin está cifrada.".to_string());
        }
        if method != 0 && method != 8 {
            return Err(invalid("usa un método de compresión no admitido"));
        }
        if entry_disk != 0 {
            return Err(invalid("está dividido en varios discos"));
        }
        out.push(Entry {
            name: &bytes[p + 46..p + 46 + name_len],
            method,
            crc,
            compressed: u64::from(compressed),
            uncompressed: u64::from(uncompressed),
            local_offset: u64::from(local_offset),
        });
        p = next;
    }
    Ok(out)
}

/// Entry names must stay inside the archive: no absolute paths, drive letters,
/// alternate data streams, NUL bytes or `..` components.
fn check_name(name: &[u8]) -> Result<(), String> {
    let bad = || Err("La skin tiene un archivo con un nombre no permitido.".to_string());
    if name.is_empty() || name.contains(&0) || name.contains(&b':') {
        return bad();
    }
    if name[0] == b'/' || name[0] == b'\\' {
        return bad();
    }
    if name
        .split(|&c| c == b'/' || c == b'\\')
        .any(|part| part == b"..")
    {
        return bad();
    }
    Ok(())
}

fn verify_entry(bytes: &[u8], e: &Entry<'_>) -> Result<(), String> {
    let corrupt = || invalid("los datos de un archivo están dañados");
    let lh = usize::try_from(e.local_offset).map_err(|_| corrupt())?;
    if lh.checked_add(30).is_none_or(|end| end > bytes.len()) || &bytes[lh..lh + 4] != LOCAL_SIG {
        return Err(corrupt());
    }
    let start = lh + 30 + u16_at(bytes, lh + 26) as usize + u16_at(bytes, lh + 28) as usize;
    let end = usize::try_from(e.compressed)
        .ok()
        .and_then(|c| start.checked_add(c))
        .filter(|&end| end <= bytes.len())
        .ok_or_else(corrupt)?;
    let data = &bytes[start..end];
    let (len, crc) = if e.method == 0 {
        if e.compressed != e.uncompressed {
            return Err(corrupt());
        }
        (data.len() as u64, crc32(0, data))
    } else {
        inflate_counting(data, e.uncompressed).map_err(|_| corrupt())?
    };
    if len != e.uncompressed || crc != e.crc {
        return Err(corrupt());
    }
    Ok(())
}

// ------------------------------------------------------------ CRC-32

const CRC_TABLE: [u32; 256] = {
    let mut table = [0u32; 256];
    let mut n = 0;
    while n < 256 {
        let mut c = n as u32;
        let mut k = 0;
        while k < 8 {
            c = if c & 1 != 0 {
                0xEDB8_8320 ^ (c >> 1)
            } else {
                c >> 1
            };
            k += 1;
        }
        table[n] = c;
        n += 1;
    }
    table
};

/// CRC-32 (IEEE) continued from `crc` (0 to start).
fn crc32(crc: u32, data: &[u8]) -> u32 {
    let mut c = !crc;
    for &b in data {
        c = CRC_TABLE[((c ^ u32::from(b)) & 0xFF) as usize] ^ (c >> 8);
    }
    !c
}

// ------------------------------------------------------------ inflate (RFC 1951)

const WINDOW: usize = 32 * 1024;
const LENGTH_BASE: [u16; 29] = [
    3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
    163, 195, 227, 258,
];
const LENGTH_EXTRA: [u8; 29] = [
    0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
];
const DIST_BASE: [u16; 30] = [
    1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537,
    2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
];
const DIST_EXTRA: [u8; 30] = [
    0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13,
    13,
];
const CODE_LENGTH_ORDER: [usize; 19] = [
    16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15,
];

/// Canonical Huffman code in the form used by zlib's `puff.c`: how many codes there
/// are of each length and the symbols sorted by code.
struct Huffman {
    count: [u16; 16],
    symbol: Vec<u16>,
}

impl Huffman {
    /// Builds the code and also returns how many codes are left unused (negative: the
    /// lengths over-subscribe the code space).
    fn new(lengths: &[u8]) -> (Huffman, i32) {
        let mut count = [0u16; 16];
        for &l in lengths {
            count[l as usize] += 1;
        }
        let mut h = Huffman {
            count,
            symbol: vec![0; lengths.len()],
        };
        if h.count[0] as usize == lengths.len() {
            return (h, 0);
        }
        let mut left: i32 = 1;
        for len in 1..16 {
            left <<= 1;
            left -= i32::from(h.count[len]);
            if left < 0 {
                return (h, left);
            }
        }
        let mut offs = [0u16; 16];
        for len in 1..15 {
            offs[len + 1] = offs[len] + h.count[len];
        }
        for (sym, &l) in lengths.iter().enumerate() {
            if l != 0 {
                h.symbol[offs[l as usize] as usize] = sym as u16;
                offs[l as usize] += 1;
            }
        }
        (h, left)
    }
}

struct Inflater<'a> {
    input: &'a [u8],
    pos: usize,
    bit_buf: u32,
    bit_count: u32,
    window: Vec<u8>,
    total: u64,
    limit: u64,
    crc: u32,
}

type Step<T> = Result<T, ()>;

impl Inflater<'_> {
    fn bits(&mut self, need: u32) -> Step<u32> {
        let mut value = self.bit_buf;
        while self.bit_count < need {
            let byte = *self.input.get(self.pos).ok_or(())?;
            self.pos += 1;
            value |= u32::from(byte) << self.bit_count;
            self.bit_count += 8;
        }
        self.bit_buf = value >> need;
        self.bit_count -= need;
        Ok(value & ((1u32 << need) - 1))
    }

    fn decode(&mut self, h: &Huffman) -> Step<u16> {
        let (mut code, mut first, mut index) = (0i32, 0i32, 0i32);
        for len in 1..16 {
            code |= self.bits(1)? as i32;
            let count = i32::from(h.count[len]);
            if code - count < first {
                return h
                    .symbol
                    .get((index + (code - first)) as usize)
                    .copied()
                    .ok_or(());
            }
            index += count;
            first += count;
            first <<= 1;
            code <<= 1;
        }
        Err(())
    }

    fn put(&mut self, byte: u8) -> Step<()> {
        if self.total >= self.limit {
            return Err(());
        }
        self.window[(self.total % WINDOW as u64) as usize] = byte;
        self.total += 1;
        self.crc = crc32_step(self.crc, byte);
        Ok(())
    }

    fn stored(&mut self) -> Step<()> {
        self.bit_buf = 0;
        self.bit_count = 0;
        if self.pos + 4 > self.input.len() {
            return Err(());
        }
        let len = u16_at(self.input, self.pos);
        let nlen = u16_at(self.input, self.pos + 2);
        self.pos += 4;
        if len != !nlen {
            return Err(());
        }
        let end = self.pos + len as usize;
        let chunk = self.input.get(self.pos..end).ok_or(())?;
        let chunk: Vec<u8> = chunk.to_vec();
        for b in chunk {
            self.put(b)?;
        }
        self.pos = end;
        Ok(())
    }

    fn codes(&mut self, lencode: &Huffman, distcode: &Huffman) -> Step<()> {
        loop {
            let sym = self.decode(lencode)? as usize;
            match sym {
                0..=255 => self.put(sym as u8)?,
                256 => return Ok(()),
                257..=285 => {
                    let i = sym - 257;
                    let len = usize::from(LENGTH_BASE[i])
                        + self.bits(u32::from(LENGTH_EXTRA[i]))? as usize;
                    let d = self.decode(distcode)? as usize;
                    if d >= DIST_BASE.len() {
                        return Err(());
                    }
                    let dist =
                        usize::from(DIST_BASE[d]) + self.bits(u32::from(DIST_EXTRA[d]))? as usize;
                    if dist as u64 > self.total || dist > WINDOW {
                        return Err(());
                    }
                    for _ in 0..len {
                        let src = ((self.total - dist as u64) % WINDOW as u64) as usize;
                        let byte = self.window[src];
                        self.put(byte)?;
                    }
                }
                _ => return Err(()),
            }
        }
    }

    fn fixed(&mut self) -> Step<()> {
        let mut lengths = [0u8; 288];
        for (i, l) in lengths.iter_mut().enumerate() {
            *l = match i {
                0..=143 => 8,
                144..=255 => 9,
                256..=279 => 7,
                _ => 8,
            };
        }
        let (lencode, _) = Huffman::new(&lengths);
        let (distcode, _) = Huffman::new(&[5u8; 30]);
        self.codes(&lencode, &distcode)
    }

    fn dynamic(&mut self) -> Step<()> {
        let nlen = self.bits(5)? as usize + 257;
        let ndist = self.bits(5)? as usize + 1;
        let ncode = self.bits(4)? as usize + 4;
        if nlen > 286 || ndist > 30 {
            return Err(());
        }
        let mut lengths = [0u8; 320];
        for &slot in CODE_LENGTH_ORDER.iter().take(ncode) {
            lengths[slot] = self.bits(3)? as u8;
        }
        let (lencode_codes, left) = Huffman::new(&lengths[..19]);
        if left != 0 {
            return Err(());
        }
        let mut index = 0;
        let mut lens = [0u8; 320];
        while index < nlen + ndist {
            let sym = self.decode(&lencode_codes)?;
            if sym < 16 {
                lens[index] = sym as u8;
                index += 1;
            } else {
                let (value, repeat) = match sym {
                    16 => {
                        if index == 0 {
                            return Err(());
                        }
                        (lens[index - 1], 3 + self.bits(2)? as usize)
                    }
                    17 => (0, 3 + self.bits(3)? as usize),
                    _ => (0, 11 + self.bits(7)? as usize),
                };
                if index + repeat > nlen + ndist {
                    return Err(());
                }
                for _ in 0..repeat {
                    lens[index] = value;
                    index += 1;
                }
            }
        }
        if lens[256] == 0 {
            return Err(());
        }
        let (lencode, left) = Huffman::new(&lens[..nlen]);
        if left < 0 || (left > 0 && nlen != lencode.count[0] as usize + lencode.count[1] as usize) {
            return Err(());
        }
        let (distcode, left) = Huffman::new(&lens[nlen..nlen + ndist]);
        if left < 0
            || (left > 0 && ndist != distcode.count[0] as usize + distcode.count[1] as usize)
        {
            return Err(());
        }
        self.codes(&lencode, &distcode)
    }
}

fn crc32_step(crc: u32, byte: u8) -> u32 {
    // `crc` is kept in its finalized form between steps.
    let c = !crc;
    !(CRC_TABLE[((c ^ u32::from(byte)) & 0xFF) as usize] ^ (c >> 8))
}

/// Inflates a raw deflate stream without keeping the output, failing as soon as it
/// would produce more than `limit` bytes. Returns the produced length and CRC-32.
fn inflate_counting(data: &[u8], limit: u64) -> Result<(u64, u32), ()> {
    let mut inflater = Inflater {
        input: data,
        pos: 0,
        bit_buf: 0,
        bit_count: 0,
        window: vec![0; WINDOW],
        total: 0,
        limit,
        crc: 0,
    };
    loop {
        let last = inflater.bits(1)?;
        match inflater.bits(2)? {
            0 => inflater.stored()?,
            1 => inflater.fixed()?,
            2 => inflater.dynamic()?,
            _ => return Err(()),
        }
        if last == 1 {
            return Ok((inflater.total, inflater.crc));
        }
    }
}

#[cfg(test)]
pub(crate) mod fixtures {
    //! A tiny ZIP writer for tests: stored entries, hand-encoded fixed-Huffman deflate
    //! and arbitrary (possibly lying) headers.
    use super::crc32;

    pub struct Part {
        pub name: String,
        pub method: u16,
        pub data: Vec<u8>,
        pub declared_size: u32,
        pub crc: u32,
    }

    pub fn stored(name: &str, content: &[u8]) -> Part {
        Part {
            name: name.to_string(),
            method: 0,
            data: content.to_vec(),
            declared_size: content.len() as u32,
            crc: crc32(0, content),
        }
    }

    /// A deflated entry whose header is honest about `content`.
    pub fn deflated_literals(name: &str, content: &[u8]) -> Part {
        Part {
            name: name.to_string(),
            method: 8,
            data: deflate_literals(content),
            declared_size: content.len() as u32,
            crc: crc32(0, content),
        }
    }

    /// `zeros` zero bytes as a real deflate stream, with an honest header.
    pub fn deflated_zeros(name: &str, zeros: u32) -> Part {
        Part {
            name: name.to_string(),
            method: 8,
            data: deflate_zeros(zeros),
            declared_size: zeros,
            crc: crc32(0, &vec![0u8; zeros as usize]),
        }
    }

    struct Bits {
        out: Vec<u8>,
        acc: u32,
        n: u32,
    }

    impl Bits {
        fn put(&mut self, value: u32, count: u32) {
            self.acc |= value << self.n;
            self.n += count;
            while self.n >= 8 {
                self.out.push((self.acc & 0xFF) as u8);
                self.acc >>= 8;
                self.n -= 8;
            }
        }
        /// Huffman codes go out most significant bit first.
        fn code(&mut self, code: u32, len: u32) {
            for i in (0..len).rev() {
                self.put((code >> i) & 1, 1);
            }
        }
        fn literal(&mut self, b: u8) {
            if b < 144 {
                self.code(0x30 + u32::from(b), 8);
            } else {
                self.code(0x190 + u32::from(b) - 144, 9);
            }
        }
        fn finish(mut self) -> Vec<u8> {
            self.code(0, 7); // end of block
            if self.n > 0 {
                self.out.push(self.acc as u8);
            }
            self.out
        }
    }

    fn start_fixed_block() -> Bits {
        let mut bits = Bits {
            out: Vec::new(),
            acc: 0,
            n: 0,
        };
        bits.put(1, 1); // final block
        bits.put(1, 2); // fixed Huffman
        bits
    }

    pub fn deflate_literals(content: &[u8]) -> Vec<u8> {
        let mut bits = start_fixed_block();
        for &b in content {
            bits.literal(b);
        }
        bits.finish()
    }

    /// One literal 0, then matches of length 258 at distance 1 (fixed code: symbol 285
    /// is the 8-bit code 0xC5, distance code 0 is five zero bits).
    pub fn deflate_zeros(count: u32) -> Vec<u8> {
        assert!(
            count >= 1 && (count - 1).is_multiple_of(258),
            "count must be 1 + 258k"
        );
        let mut bits = start_fixed_block();
        bits.literal(0);
        for _ in 0..(count - 1) / 258 {
            bits.code(0xC5, 8);
            bits.code(0, 5);
        }
        bits.finish()
    }

    /// Assembles local headers, the central directory and the end record.
    pub fn build(parts: &[Part]) -> Vec<u8> {
        let mut out = Vec::new();
        let mut central = Vec::new();
        for p in parts {
            let offset = out.len() as u32;
            out.extend_from_slice(b"PK\x03\x04");
            out.extend_from_slice(&[20, 0, 0, 0]);
            out.extend_from_slice(&p.method.to_le_bytes());
            out.extend_from_slice(&[0; 4]);
            out.extend_from_slice(&p.crc.to_le_bytes());
            out.extend_from_slice(&(p.data.len() as u32).to_le_bytes());
            out.extend_from_slice(&p.declared_size.to_le_bytes());
            out.extend_from_slice(&(p.name.len() as u16).to_le_bytes());
            out.extend_from_slice(&[0, 0]);
            out.extend_from_slice(p.name.as_bytes());
            out.extend_from_slice(&p.data);

            central.extend_from_slice(b"PK\x01\x02");
            central.extend_from_slice(&[20, 0, 20, 0, 0, 0]);
            central.extend_from_slice(&p.method.to_le_bytes());
            central.extend_from_slice(&[0; 4]);
            central.extend_from_slice(&p.crc.to_le_bytes());
            central.extend_from_slice(&(p.data.len() as u32).to_le_bytes());
            central.extend_from_slice(&p.declared_size.to_le_bytes());
            central.extend_from_slice(&(p.name.len() as u16).to_le_bytes());
            central.extend_from_slice(&[0; 12]);
            central.extend_from_slice(&offset.to_le_bytes());
            central.extend_from_slice(p.name.as_bytes());
        }
        let cd_offset = out.len() as u32;
        out.extend_from_slice(&central);
        out.extend_from_slice(b"PK\x05\x06\0\0\0\0");
        out.extend_from_slice(&(parts.len() as u16).to_le_bytes());
        out.extend_from_slice(&(parts.len() as u16).to_le_bytes());
        out.extend_from_slice(&(central.len() as u32).to_le_bytes());
        out.extend_from_slice(&cd_offset.to_le_bytes());
        out.extend_from_slice(&[0, 0]);
        out
    }

    /// A small, ordinary skin: a stored entry and a deflated one.
    pub fn small_skin() -> Vec<u8> {
        build(&[
            stored("readme.txt", b"hello skin"),
            deflated_literals("main.bmp", &[7u8; 300]),
        ])
    }
}

#[cfg(test)]
mod tests {
    use super::fixtures::*;
    use super::*;

    /// A dynamic-Huffman deflate stream produced by zlib (level 9) for 5752 bytes.
    const DYNAMIC_HEX: &str = "85585972db300c6d7b129da0d3e54472eb4933133999d6bd7f6bca21de06f9238e4c8320f0f0b050dbfa7cf97cdade961fa7bfd7ebebe5cff2e1e3a7657d79fbb52e5fbe7efbbefc3cbf5cd7fbc2d3ba6deb723aff5f98e220f4fbfcf4fc7a190a860c6e2589edfdd05de17d15b4ef8f43f5feb87feeaa50e1fe89329b39b4cbdcac42e96cd0ae7b6e25cb443fc3d06918526ed35c193ece65f01b9cdf553eb0715fbd79795fc802432d4673c701e2c516dd14d217b6fc1084fbc1a03babdd0d712d934807f81969d83e0470080140c8a32630147f641f83e42c44d769459c26a0c42970e06675b182736fee3a307dd801e9090788414392f5de36bcff31afe73761e80161dcda88c890a5dd4d84c8ca29e3c29a0d29e57c7b61554f4218b60281ae8d1a5f720c696881c7652bcab89c4a3368ab1a488c63b73d5fc5d75c79a627b89fc251b58981328a1dc48db208a8cc810839688025eaa2e921faea32ff83ba197390f8d0a4ab82285037c21061a871e0b1b08c80914ca3f0804bc8cf747ae3d0d43b4cc2e37d430ebd0c229e9d5e96696f35a8eafd146d24487816044b5d6e73872182404dd302cf80d7104f3164ac01aa317fd11f5005fa1ef4cc9049903e88e60c329e2f18795d3cc8bbd0e9245dc5ecaab456511276619df6f5753ecc8369de53c067c869e80c6e4e699be642fe421835edf3c8213e3bb8a95e795eaadab2371cae64f5d113a91420f17ed51a52bb81a3182ba619ea0c0c621a0be3cc68a141475c7533d9c5d9e8addeaf55985ddd88cca8b297cdc0114aa6a435b87e3c2fe7f9516f1d658c7b8afa63c98f14f11ba34d657a3de4607012371570d6f5582d6cee16c365406beb321332cfb1e59d9604e4489c0decb6df958b82a4b9695641100ec2414e116558beb33417eb78436f282fb7c1b2167ec032d5cebb0813104a76491f899d0c78153a112430538aa99a5ec97856da0b00be5b02066158447ad85c180b2bd678a99efdf4df41d6d58398040e40e71be39efa3e0fb3d4c5854d01b4ee960c94993180b5f9bd2a686eebf57b37d4e850f280d10285eeced77c807b02d5bdf96116a799bca829dbd579bf6cda0b2dc78381f15724f666cc8df6492e042096b47ca3b55b7ca8037474f326068225830dcb7976681ff6a65931ed5edd55d3110933e01f";

    fn hex(s: &str) -> Vec<u8> {
        (0..s.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
            .collect()
    }

    fn rejected(bytes: &[u8]) -> String {
        validate(bytes).expect_err("the archive must be rejected")
    }

    #[test]
    fn an_ordinary_skin_passes() {
        validate(&small_skin()).unwrap();
        // An archive of only the end record is a valid, empty ZIP.
        validate(b"PK\x05\x06\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0").unwrap();
    }

    #[test]
    fn dynamic_huffman_output_from_a_real_compressor_is_verified() {
        let part = Part {
            name: "text.txt".into(),
            method: 8,
            data: hex(DYNAMIC_HEX),
            declared_size: 5752,
            crc: 93747577,
        };
        validate(&build(&[part])).unwrap();
        // The same stream under a header with a different size or CRC is refused.
        let wrong_size = Part {
            name: "text.txt".into(),
            method: 8,
            data: hex(DYNAMIC_HEX),
            declared_size: 5751,
            crc: 93747577,
        };
        assert!(validate(&build(&[wrong_size])).is_err());
        let wrong_crc = Part {
            name: "text.txt".into(),
            method: 8,
            data: hex(DYNAMIC_HEX),
            declared_size: 5752,
            crc: 1,
        };
        assert!(validate(&build(&[wrong_crc])).is_err());
    }

    #[test]
    fn a_declared_total_over_the_cap_is_rejected() {
        // 70 MiB of zeros is under 0.5 MB of deflate: far below the 20 MB file cap.
        let zeros = 1 + 258 * 284_000; // about 70 MiB
        let zip = build(&[deflated_zeros("big.bmp", zeros)]);
        assert!(zip.len() < 1024 * 1024, "{}", zip.len());
        assert!(rejected(&zip).contains("se descomprime"));
    }

    #[test]
    fn a_suspicious_ratio_is_rejected_below_the_total_cap() {
        let zip = build(&[deflated_zeros("a.bmp", 1 + 258 * 4_000)]); // ~1 MiB, ~160:1
        assert!(rejected(&zip).contains("compresión sospechosa"));
    }

    #[test]
    fn small_flat_entries_are_not_flagged_by_the_ratio_check() {
        // 96 KB of one color, as in a real skin bitmap, compresses past 100:1.
        let zip = build(&[deflated_zeros("main.bmp", 1 + 258 * 380)]);
        validate(&zip).unwrap();
    }

    #[test]
    fn a_header_that_understates_the_size_is_caught_by_inflating() {
        // The header says 1000 bytes, the stream holds 10 MiB: JSZip would only find
        // out after inflating everything.
        let mut part = deflated_zeros("lie.bmp", 1 + 258 * 40_000);
        part.declared_size = 1000;
        part.crc = 0;
        assert!(rejected(&build(&[part])).contains("dañados"));
    }

    #[test]
    fn a_header_that_overstates_the_size_is_rejected() {
        let mut part = deflated_literals("x.bmp", &[1, 2, 3, 4]);
        part.declared_size = 5;
        assert!(validate(&build(&[part])).is_err());
    }

    #[test]
    fn a_stored_entry_must_be_stored_for_real() {
        let mut part = stored("x.txt", b"abcd");
        part.declared_size = 100;
        assert!(validate(&build(&[part])).is_err());
    }

    #[test]
    fn the_number_of_entries_is_capped() {
        let make = |n: usize| {
            let parts: Vec<Part> = (0..n).map(|i| stored(&format!("f{i}.txt"), b"x")).collect();
            build(&parts)
        };
        validate(&make(MAX_ENTRIES)).unwrap();
        assert!(rejected(&make(MAX_ENTRIES + 1)).contains("demasiados archivos"));
    }

    #[test]
    fn zip64_is_rejected() {
        let mut zip = small_skin();
        let eocd = zip.len() - 22;
        zip[eocd + 10] = 0xFF;
        zip[eocd + 11] = 0xFF; // total entries: ZIP64 marker
        assert!(rejected(&zip).contains("ZIP64"));

        let mut with_locator = small_skin();
        let eocd = with_locator.len() - 22;
        let mut locator = b"PK\x06\x07".to_vec();
        locator.extend_from_slice(&[0; 16]);
        with_locator.splice(eocd..eocd, locator);
        assert!(rejected(&with_locator).contains("ZIP64"));
    }

    #[test]
    fn dangerous_entry_names_are_rejected() {
        for name in [
            "../evil.txt",
            "a/../../evil.txt",
            "a\\..\\evil.txt",
            "/abs.txt",
            "\\abs.txt",
            "C:evil.txt",
            "x.txt:stream",
        ] {
            let zip = build(&[stored(name, b"x")]);
            assert!(
                rejected(&zip).contains("nombre no permitido"),
                "{name} was accepted"
            );
        }
        validate(&build(&[
            stored("Skin/main.bmp", b"x"),
            stored("a..b.txt", b"x"),
        ]))
        .unwrap();
    }

    #[test]
    fn unsupported_or_encrypted_entries_are_rejected() {
        let mut part = stored("x.txt", b"abcd");
        part.method = 12; // bzip2
        assert!(validate(&build(&[part])).is_err());

        let mut zip = small_skin();
        let cd = zip.windows(4).position(|w| w == b"PK\x01\x02").unwrap();
        zip[cd + 8] |= 1; // general purpose flag: encrypted
        assert!(rejected(&zip).contains("cifrada"));
    }

    #[test]
    fn garbage_and_truncated_input_is_rejected() {
        assert!(validate(b"").is_err());
        assert!(validate(b"PK\x03\x04").is_err());
        let mut padded = b"PK\x03\x04".to_vec();
        padded.extend_from_slice(&[0u8; 40]);
        assert!(validate(&padded).is_err());
        assert!(validate(&[0xAB; 4096]).is_err());
        let zip = small_skin();
        for cut in [1, 10, 22, zip.len() / 2, zip.len() - 1] {
            assert!(validate(&zip[..zip.len() - cut]).is_err(), "cut {cut}");
        }
        // The central directory pointing past the end of the file.
        let mut broken = small_skin();
        let eocd = broken.len() - 22;
        broken[eocd + 16..eocd + 20].copy_from_slice(&0x00FF_FFFFu32.to_le_bytes());
        assert!(validate(&broken).is_err());
        // A local header offset that points at nothing.
        let mut bad_offset = small_skin();
        let cd = bad_offset
            .windows(4)
            .position(|w| w == b"PK\x01\x02")
            .unwrap();
        bad_offset[cd + 42..cd + 46].copy_from_slice(&5u32.to_le_bytes());
        assert!(validate(&bad_offset).is_err());
    }

    #[test]
    fn corrupt_deflate_data_is_rejected() {
        let mut part = deflated_literals("x.bmp", &[9u8; 50]);
        part.data = vec![0xFF; 8]; // block type 3 is reserved
        assert!(validate(&build(&[part])).is_err());
        let mut truncated = deflated_literals("x.bmp", &[9u8; 50]);
        truncated.data.truncate(10);
        assert!(validate(&build(&[truncated])).is_err());
    }

    #[test]
    fn crc_mismatch_is_rejected() {
        let mut part = stored("x.txt", b"abcd");
        part.crc ^= 1;
        assert!(validate(&build(&[part])).is_err());
    }
}
