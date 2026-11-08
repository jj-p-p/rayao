# Phase 7, track B: FLAC writer, audio measure and album backend (ADR-0012, docs/05).
# Sourced by scripts/mutation-check.sh. Labels start with "B:" so that
# MUTATION_FILTER='^B:' runs just these.

FLAC=src-tauri/src/flac.rs
ALBUM=src-tauri/src/album.rs
LIB=src-tauri/src/library.rs

echo "== Rust: FLAC writer (flac.rs)"
run_mutation "B: verification skips the audio bytes" $FLAC \
  'if !same_bytes(original, layout.audio_offset, &mut temp, new.audio_offset, layout.audio_len())? {' 'if false {' "$RUST"
run_mutation "B: verification skips the audio length" $FLAC \
  'if new.audio_len() != layout.audio_len() {' 'if false {' "$RUST"
run_mutation "B: verification skips the kept blocks" $FLAC \
  '        if !matches {
            return Err(FlacError::Verify("bytes de un bloque"));' '        if false {
            return Err(FlacError::Verify("bytes de un bloque"));' "$RUST"
run_mutation "B: verification accepts a broken structure" $FLAC \
  'let new = read_layout(&mut temp).map_err(|_| FlacError::Verify("estructura"))?;' \
  'let new = read_layout(&mut temp).unwrap_or_else(|_| layout.clone());' "$RUST"
run_mutation "B: verification of tags compares nothing" $FLAC \
  'if after.tags != expected_tags(&before.tags, set, remove) {' 'if false {' "$RUST"
run_mutation "B: verification of STREAMINFO compares nothing" $FLAC \
  'if after.stream_info != before.stream_info {' 'if false {' "$RUST"
run_mutation "B: verification ignores other pictures" $FLAC \
  'if pictures(after, false) != pictures(before, false) {' 'if false {' "$RUST"
run_mutation "B: verification ignores the front cover" $FLAC \
  'if !front_ok {' 'if false {' "$RUST"
run_mutation "B: temporary file left behind on failure" $FLAC \
  '        if self.armed {
            let _ = std::fs::remove_file(&self.path);
        }' '' "$RUST"
run_mutation "B: temporary name ends in .flac" $FLAC \
  'dir.join(format!(".rayao-{}-{n}.tmp", std::process::id()))' 'dir.join(format!(".rayao-{}-{n}.flac", std::process::id()))' "$RUST"
run_mutation "B: audio is not copied from the original" $FLAC \
  'copy_range(original, layout.audio_offset, layout.audio_len(), &mut out)?;' '' "$RUST"
run_mutation "B: ID3v2 prefix is dropped" $FLAC \
  'copy_range(original, 0, layout.marker_offset, &mut out)?;' '' "$RUST"
run_mutation "B: last flag lost on the final block" $FLAC \
  'let first = if last { block_type | 0x80 } else { block_type };' 'let first = block_type;' "$RUST"
run_mutation "B: every block is flagged last" $FLAC \
  'let last = n + 1 == plan.len();' 'let last = true;' "$RUST"
run_mutation "B: key comparison is case sensitive" $FLAC \
  '.map(|eq| comment[..eq].trim_ascii().to_ascii_uppercase());' '.map(|eq| comment[..eq].trim_ascii().to_vec());' "$RUST"
run_mutation "B: edited keys are not upper-cased" $FLAC \
  'let k = key.trim().to_ascii_uppercase();' 'let k = key.trim().to_string();' "$RUST"
run_mutation "B: only the first occurrence of a key goes away" $FLAC \
  '        if set.contains_key(key.as_ref()) {
            if first {
                if let Some(value) = pending.remove(key.as_ref()) {
                    kept.push(comment_entry(&key, value));
                }
            }
        }' '        if set.contains_key(key.as_ref()) && pending.contains_key(key.as_ref()) {
            if first {
                if let Some(value) = pending.remove(key.as_ref()) {
                    kept.push(comment_entry(&key, value));
                }
            }
        }' "$RUST"
run_mutation "B: removed keys stay" $FLAC \
  '} else if !remove.iter().any(|r| *r == key) {' '} else {' "$RUST"
run_mutation "B: new values are not appended" $FLAC \
  '        for (key, value) in pending {
            kept.push(comment_entry(key, value));
        }' '' "$RUST"
run_mutation "B: comments without equals are dropped" $FLAC \
  'kept.push(comment); // no `=`: not a tag anyone can name, so it stays' '' "$RUST"
run_mutation "B: trailing bytes of the comment block are lost" $FLAC \
  'Ok(RawComments { vendor, comments, trailing: b[pos..].to_vec() })' 'Ok(RawComments { vendor, comments, trailing: Vec::new() })' "$RUST"
run_mutation "B: vendor is replaced on edit" $FLAC \
  'let vendor = take(b, &mut pos, vendor_len).ok_or(FlacError::Corrupt("vendor"))?.to_vec();' \
  'take(b, &mut pos, vendor_len).ok_or(FlacError::Corrupt("vendor"))?; let vendor = NEW_BLOCK_VENDOR.to_vec();' "$RUST"
run_mutation "B: missing comment block is not created" $FLAC \
  'if !set.is_empty() && !comment_seen {' 'if false {' "$RUST"
run_mutation "B: new comment block goes first" $FLAC \
  '.map_or(0, |at| at + 1);' '.map_or(0, |_| 0);' "$RUST"
run_mutation "B: cover replaces any picture" $FLAC \
  'Ok(u32::from_be_bytes(kind) == PICTURE_TYPE_FRONT_COVER)' 'Ok(true)' "$RUST"
run_mutation "B: duplicate front covers stay" $FLAC \
  '            if cover_placed {
                continue; // a second front cover is not allowed by the format
            }' '' "$RUST"
run_mutation "B: cover without a front picture is not added" $FLAC \
  'if let (Some(payload), false) = (new_picture, cover_placed) {' 'if let (Some(payload), true) = (new_picture, false) {' "$RUST"
run_mutation "B: cover lands after the padding" $FLAC \
  'while at > 0 && matches!(plan[at - 1], Planned::Keep(i) if layout.blocks[i].block_type == BLOCK_PADDING) {' 'while false {' "$RUST"
run_mutation "B: oversized block is accepted" $FLAC \
  'if payload.len() > MAX_BLOCK_BYTES as usize {' 'if false {' "$RUST"
run_mutation "B: block limit is off by one" $FLAC \
  'if payload.len() > MAX_BLOCK_BYTES as usize {' 'if payload.len() >= MAX_BLOCK_BYTES as usize {' "$RUST"
run_mutation "B: no-op edits rewrite the file" $FLAC \
  'if plan_changes_nothing(&plan, &layout) {' 'if false {' "$RUST"
run_mutation "B: unchanged comment block counts as new" $FLAC \
  '            plan.push(if edited == raw {
                Planned::Keep(i)' '            plan.push(if false {
                Planned::Keep(i)' "$RUST"
run_mutation "B: unchanged picture block counts as new" $FLAC \
  'plan.push(if read_payload(reader, block)? == payload {' 'plan.push(if false {' "$RUST"
run_mutation "B: keys are not validated" $FLAC \
  'if !valid {
        return Err(FlacError::Rejected(format!("Nombre de etiqueta no válido: {key:?}.")));
    }' '' "$RUST"
run_mutation "B: read-only files are replaced" $FLAC \
  'if original.metadata()?.permissions().readonly() {' 'if false {' "$RUST"
run_mutation "B: block past the end of the file is accepted" $FLAC \
  'if pos > file_len {
            return Err(FlacError::Corrupt("bloque truncado"));' 'if false {
            return Err(FlacError::Corrupt("bloque truncado"));' "$RUST"
run_mutation "B: invalid block type is accepted" $FLAC \
  'if block_type == BLOCK_INVALID {' 'if false {' "$RUST"
run_mutation "B: file without a usable STREAMINFO is accepted" $FLAC \
  'if !blocks.iter().any(|b| b.block_type == BLOCK_STREAMINFO && b.length >= 34) {' 'if false {' "$RUST"
run_mutation "B: open is not retried on a locked file" $FLAC \
  'let mut original = retry_while(options.retry, is_share_violation, || File::open(path)).map_err(|e| {' \
  'let mut original = retry_while(&[], is_share_violation, || File::open(path)).map_err(|e| {' "$RUST"
run_mutation "B: rename is not retried on a locked file" $FLAC \
  'retry_while(options.retry, is_rename_blocked, || std::fs::rename(temp.path(), path)).map_err(|e| {' \
  'retry_while(&[], is_rename_blocked, || std::fs::rename(temp.path(), path)).map_err(|e| {' "$RUST"
run_mutation "B: rename does not treat access denied as a lock" $FLAC \
  'is_share_violation(e) || e.raw_os_error() == Some(ERROR_ACCESS_DENIED)' 'is_share_violation(e)' "$RUST"
run_mutation "B: lock violations are not retried" $FLAC \
  'matches!(e.raw_os_error(), Some(ERROR_SHARING_VIOLATION | ERROR_LOCK_VIOLATION))' 'matches!(e.raw_os_error(), Some(ERROR_SHARING_VIOLATION))' "$RUST"
run_mutation "B: retry goes past its delays" $FLAC \
  'Err(e) if transient(&e) && attempt < delays.len() => {
                std::thread::sleep(delays[attempt]);' 'Err(e) if transient(&e) && attempt < 3 => {
                std::thread::sleep(delays[attempt % delays.len().max(1)]);' "$RUST"
run_mutation "B: cover signature is not checked" $FLAC \
  '.ok_or_else(|| FlacError::Rejected("La imagen no es JPEG ni PNG.".into()))?;' '.unwrap_or("image/jpeg");' "$RUST"
run_mutation "B: cover size is not checked" $FLAC \
  'if data.len() as u64 > u64::from(MAX_PICTURE_BYTES) {' 'if false {' "$RUST"
run_mutation "B: new picture does not carry the dimensions" $FLAC \
  'let (width, height, depth) = image_dimensions(&self.data);' 'let (width, height, depth) = (0u32, 0u32, 0u32);' "$RUST"
run_mutation "B: same_audio ignores the length" $FLAC \
  '    if layout_a.audio_len() != layout_b.audio_len() {
        return Ok(false);
    }' '' "$RUST"

echo "== Rust: audio measure (flac.rs)"
run_mutation "B: CRC-8 is not checked" $FLAC \
  'if *b.get(pos)? != crc8(&b[..pos]) {' 'if false {' "$RUST"
run_mutation "B: CRC-8 uses another polynomial" $FLAC \
  '(crc << 1) ^ 0x07' '(crc << 1) ^ 0x31' "$RUST"
run_mutation "B: frame sample rate is not compared" $FLAC \
  'if rate != si.sample_rate {' 'if false {' "$RUST"
run_mutation "B: frame channels are not compared" $FLAC \
  'if channels != si.channels {' 'if false {' "$RUST"
run_mutation "B: frame depth is not compared" $FLAC \
  'if depth != si.bits_per_sample {' 'if false {' "$RUST"
run_mutation "B: frame block size is not bounded" $FLAC \
  'if max_block > 0 && block_size > max_block {' 'if false {' "$RUST"
run_mutation "B: frame number is taken as a sample number" $FLAC \
  'if c.variable { c.number } else { c.number.saturating_mul(fixed_block) }' 'c.number' "$RUST"
run_mutation "B: variable stream number is multiplied" $FLAC \
  'if c.variable { c.number } else { c.number.saturating_mul(fixed_block) }' 'c.number.saturating_mul(fixed_block)' "$RUST"
run_mutation "B: end of audio forgets the last block" $FLAC \
  'let end = |c: &FrameCandidate| start(c).saturating_add(c.block_size);' 'let end = |c: &FrameCandidate| start(c);' "$RUST"
run_mutation "B: chance headers count as the end" $FLAC \
  'if candidates[from..j].iter().any(|p| end(p) == start(c)) {' 'if true {' "$RUST"
run_mutation "B: lone frames are not accepted" $FLAC \
  'candidates.last().map(end)' 'None' "$RUST"
run_mutation "B: missing block size is not recovered from the frames" $FLAC \
  'candidates.iter().map(|c| c.block_size).max().unwrap_or(0)' '0' "$RUST"
run_mutation "B: the whole file is searched instead of its tail" $FLAC \
  'let start = layout.audio_offset.max(layout.file_len.saturating_sub(AUDIO_TAIL_BYTES));' 'let start = layout.audio_offset;' "$RUST"
run_mutation "B: md5 is read as always set" $FLAC \
  'let md5_unset = raw[18..34].iter().all(|b| *b == 0);' 'let md5_unset = false;' "$RUST"
run_mutation "B: seconds without a sample rate divide by zero" $FLAC \
  'let audio_end_seconds = if si.sample_rate == 0 {' 'let audio_end_seconds = if false {' "$RUST"
run_mutation "B: coded number accepts a bad continuation" $FLAC \
  'if next & 0xc0 != 0x80 {' 'if false {' "$RUST"

echo "== Rust: index helpers (library.rs)"
run_mutation "B: split folders are indexed" $LIB \
  '    "original (imagen completa)",
    "_rayao_separando",' '    "x-unused-1",
    "x-unused-2",' "$RUST"
run_mutation "B: inserted album goes to the end" $LIB \
  'let at = albums.partition_point(|a| album_order(a, &album) != std::cmp::Ordering::Greater);' 'let at = albums.len();' "$RUST"
run_mutation "B: stale covers stay" $LIB \
  'if keep != Some(path.to_string_lossy().as_ref()) {' 'if false {' "$RUST"
run_mutation "B: purge deletes the cover in use" $LIB \
  'if keep != Some(path.to_string_lossy().as_ref()) {' 'if true {' "$RUST"

echo "== Rust: album backend (album.rs)"
run_mutation "B: roots compare by text prefix" $ALBUM \
  '(Some(p), Some(r)) => !r.is_empty() && p.starts_with(&r),' \
  '(Some(p), Some(r)) => !r.is_empty() && p.join("\\").starts_with(&r.join("\\")),' "$RUST"
run_mutation "B: roots are case sensitive" $ALBUM \
  'let fold = |s: String| if cfg!(windows) { s.to_lowercase() } else { s };' 'let fold = |s: String| s;' "$RUST"
run_mutation "B: relative paths pass" $ALBUM \
  '    if !path.is_absolute() {
        return None;
    }
    let full = std::path::absolute(path).ok()?;' '    let full = std::path::absolute(path).ok()?;' "$RUST"
run_mutation "B: paths are not validated at all" $ALBUM \
  '    if !roots.iter().any(|r| is_within(given, Path::new(r))) {
        return Err(outside());
    }' '' "$RUST"
run_mutation "B: junctions lead out of the roots" $ALBUM \
  '        if !inside {
            return Err(outside());
        }' '' "$RUST"
run_mutation "B: trailing separator survives in the folder" $ALBUM \
  'let full: PathBuf = std::path::absolute(given).map_err(|_| outside())?.components().collect();' \
  'let full: PathBuf = std::path::absolute(given).map_err(|_| outside())?;' "$RUST"
run_mutation "B: tracks of other folders are accepted" $ALBUM \
  'if !parent_matches || !has_extension(&file, "flac") {' 'if !has_extension(&file, "flac") {' "$RUST"
run_mutation "B: files of any type are accepted" $ALBUM \
  'if !parent_matches || !has_extension(&file, "flac") {' 'if !parent_matches {' "$RUST"
run_mutation "B: refresh duplicates the album" $ALBUM \
  '    if let Some(i) = saved {
        index.albums.remove(i);
    }' '' "$RUST"
run_mutation "B: refresh ignores the saved spelling" $ALBUM \
  'Some(i) => PathBuf::from(&index.albums[i].folder),' 'Some(_) => folder.to_path_buf(),' "$RUST"
run_mutation "B: refresh does not save" $ALBUM \
  'library::save_index(&ctx.index_file, &index).map_err(|e| format!("No se pudo guardar el índice: {e}"))?;' '' "$RUST"
run_mutation "B: refresh does not purge covers" $ALBUM \
  'library::purge_stale_covers(&ctx.covers_dir, &id, album.as_ref().and_then(|a| a.cover_path.as_deref()));' '' "$RUST"
run_mutation "B: refresh changes the date of the last scan" $ALBUM \
  '    if let Some(album) = album {
        library::insert_album_sorted(&mut index.albums, album);
    }' '    if let Some(album) = album {
        library::insert_album_sorted(&mut index.albums, album);
    }
    index.scanned_at = "1970-01-01T00:00:00Z".to_string();' "$RUST"
run_mutation "B: a cue of any size is read" $ALBUM \
  'if too_big {' 'if false {' "$RUST"
run_mutation "B: cue limit is off by one" $ALBUM \
  'map(|m| m.len() > MAX_CUE_BYTES)' 'map(|m| m.len() >= MAX_CUE_BYTES)' "$RUST"
run_mutation "B: the last cue wins" $ALBUM \
  'let Some(cue) = cues.into_iter().next() else { return Ok(None) };' 'let Some(cue) = cues.into_iter().next_back() else { return Ok(None) };' "$RUST"
run_mutation "B: Windows-1252 decoded as Latin-1" $ALBUM \
  '0x80..=0x9f => CP1252_80_9F[usize::from(b - 0x80)],' '0x80..=0x9f => b as char,' "$RUST"
run_mutation "B: UTF-8 BOM is kept in the cue" $ALBUM \
  'if let Some(rest) = bytes.strip_prefix(&[0xef, 0xbb, 0xbf]) {' 'if let Some(rest) = None::<&[u8]> {' "$RUST"
run_mutation "B: unreadable FLAC appear in the inspection" $ALBUM \
  'let Ok(probe) = flac::probe_audio(&path) else { continue };' \
  'let probe = flac::probe_audio(&path).unwrap_or(flac::AudioProbe { declared_seconds: 0.0, audio_end_seconds: None, md5_unset: false });' "$RUST"
run_mutation "B: staged cover is written before validation" $ALBUM \
  '    let cover = cover_from_bytes(bytes.to_vec())?;
    atomic_write(&staged_dir.join(STAGED_FILE), bytes).map_err(|e| format!("No se pudo guardar la imagen: {e}"))?;' \
  '    atomic_write(&staged_dir.join(STAGED_FILE), bytes).map_err(|e| format!("No se pudo guardar la imagen: {e}"))?;
    let cover = cover_from_bytes(bytes.to_vec())?;' "$RUST"
run_mutation "B: staged image is not validated when loaded" $ALBUM \
  'let bytes = read_image_file(&path).map_err(|_| "No hay ninguna imagen preparada.".to_string())?;' \
  'let bytes = read_image_file(&path).unwrap_or_else(|_| vec![0xff, 0xd8, 0xff]);' "$RUST"
run_mutation "B: chosen cover file is not validated" $ALBUM \
  '    let bytes = read_image_file(Path::new(path)).map_err(|e| format!("No se pudo leer la imagen: {e}"))?;
    cover_from_bytes(bytes)' \
  '    let mut bytes = read_image_file(Path::new(path)).map_err(|e| format!("No se pudo leer la imagen: {e}"))?;
    bytes.truncate(flac::MAX_PICTURE_BYTES as usize);
    bytes.splice(0..3, [0xff, 0xd8, 0xff]);
    cover_from_bytes(bytes)' "$RUST"
run_mutation "B: cover goes only to the listed tracks" $ALBUM \
  'if !touched.contains(&comparable(&path)) {' 'if false {' "$RUST"
run_mutation "B: listed tracks are written twice" $ALBUM \
  'if !touched.contains(&comparable(&path)) {' 'if true {' "$RUST"
run_mutation "B: track failure aborts the album" $ALBUM \
  'Err(error) => failed.push(FailedFile { path: track.path.clone(), error }),' 'Err(error) => return Err(error),' "$RUST"
run_mutation "B: write failure is not reported" $ALBUM \
  'Err(e) => failed.push(FailedFile { path: path.to_string_lossy().to_string(), error: e.to_string() }),' 'Err(_) => {}' "$RUST"
run_mutation "B: unchanged files count as written" $ALBUM \
  'Ok(EditOutcome::Unchanged) => {}' 'Ok(EditOutcome::Unchanged) => *written += 1,' "$RUST"
run_mutation "B: staged image is never cleared" $ALBUM \
  'if failed.is_empty() && matches!(edit.cover, Some(CoverSource::Staged)) {' 'if false {' "$RUST"
run_mutation "B: staged image is cleared after a failure" $ALBUM \
  'if failed.is_empty() && matches!(edit.cover, Some(CoverSource::Staged)) {' 'if matches!(edit.cover, Some(CoverSource::Staged)) {' "$RUST"
run_mutation "B: edit does not refresh the index" $ALBUM \
  '    let index = refresh_folder(ctx, &folder)?;
    Ok(AlbumApplyResult { index, written, failed })' \
  '    let index = library::load_index(&ctx.index_file).unwrap_or_else(library::empty_index);
    Ok(AlbumApplyResult { index, written, failed })' "$RUST"
run_mutation "B: folder image ignores the write flag" $ALBUM \
  'if edit.write_folder_image {' 'if true {' "$RUST"
run_mutation "B: folder image never written" $ALBUM \
  'if edit.write_folder_image {' 'if false {' "$RUST"
run_mutation "B: folder image ignores existing ones" $ALBUM \
  'if path.extension().is_some() && (stem == "folder" || stem == "cover") {' 'if false {' "$RUST"
run_mutation "B: cover.* does not block the folder image" $ALBUM \
  'if path.extension().is_some() && (stem == "folder" || stem == "cover") {' 'if path.extension().is_some() && stem == "folder" {' "$RUST"
run_mutation "B: set aside reuses the name" $ALBUM \
  '            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
    Err(io::Error::new(io::ErrorKind::AlreadyExists, "no hay nombres libres"))' \
  '            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => return Ok(candidate),
            Err(e) => return Err(e),
        }
    }
    Err(io::Error::new(io::ErrorKind::AlreadyExists, "no hay nombres libres"))' "$RUST"
run_mutation "B: set aside does not refresh" $ALBUM \
  '    moved.map_err(|e| format!("No se pudo apartar el archivo: {e}"))?;
    refresh_folder(ctx, &folder)' \
  '    moved.map_err(|e| format!("No se pudo apartar el archivo: {e}"))?;
    Ok(library::empty_index())' "$RUST"
run_mutation "B: add track accepts anything" $ALBUM \
  'flac::read_file(source).map_err(|e| format!("El archivo elegido no sirve: {e}"))?;' '' "$RUST"
run_mutation "B: add track overwrites" $ALBUM \
  '    if target.exists() {
        return Err(exists());
    }' '    if target.exists() {
        let _ = std::fs::remove_file(&target);
    }' "$RUST"
run_mutation "B: add track does not write the tags" $ALBUM \
  'flac::apply_edit(temp.path(), &edit).map_err(|e| format!("No se pudieron escribir las etiquetas: {e}"))?;' 'let _ = edit;' "$RUST"
run_mutation "B: track number is not padded" $ALBUM \
  'Ok(format!("{number:02}. {title}.flac"))' 'Ok(format!("{number}. {title}.flac"))' "$RUST"
run_mutation "B: reserved characters reach the file name" $ALBUM \
  "'<' | '>' | ':' | '\"' | '/' | '\\\\' | '|' | '?' | '*' => '_'," "'<' | '>' => '_'," "$RUST"
run_mutation "B: control characters reach the file name" $ALBUM \
  "c if c.is_control() => '_'," "" "$RUST"
run_mutation "B: trailing dots reach the file name" $ALBUM \
  "clean.trim_end_matches(['.', ' ']).to_string()" "clean" "$RUST"
run_mutation "B: tag lookup is case sensitive" $ALBUM \
  '.find(|(k, _)| k.trim().eq_ignore_ascii_case(key))' '.find(|(k, _)| k.as_str() == key)' "$RUST"
run_mutation "B: progress percent is not clamped" $ALBUM \
  'percent: percent.clamp(0.0, 100.0),' 'percent,' "$RUST"
run_mutation "B: split-done is not recognized" $ALBUM \
  'Some("split-done") => SplitLine::Done,' 'Some("split-done-x") => SplitLine::Done,' "$RUST"
run_mutation "B: stopped is not recognized" $ALBUM \
  'Some("stopped") => SplitLine::Stopped,' '' "$RUST"
run_mutation "B: exit 0 alone counts as success" $ALBUM \
  'if done && code == Some(0) {' 'if code == Some(0) {' "$RUST"
run_mutation "B: split-done alone counts as success" $ALBUM \
  'if done && code == Some(0) {' 'if done {' "$RUST"
run_mutation "B: engine text is ignored" $ALBUM \
  '    if let Some(text) = error.filter(|t| !t.trim().is_empty()) {
        return Err(text);
    }' '    let _ = error;' "$RUST"
run_mutation "B: --no-cover is inverted" $ALBUM \
  'if !embed_cover {' 'if embed_cover {' "$RUST"
run_mutation "B: blank template is passed on" $ALBUM \
  'track_template.filter(|t| !t.trim().is_empty())' 'track_template' "$RUST"
run_mutation "B: several splits at once" $ALBUM \
  '            if slot.is_some() {
                return Err("Ya hay una separación en curso.".to_string());
            }' '' "$RUST"
run_mutation "B: slot stays busy after a split" $ALBUM \
  '*self.slot() = None;' '' "$RUST"
run_mutation "B: cancel writes nothing" $ALBUM \
  'let _ = send_stop(stdin);' 'let _ = stdin;' "$RUST"
run_mutation "B: stop is not a full line" $ALBUM \
  'writeln!(engine, "stop")?;' 'write!(engine, "stop")?;' "$RUST"
run_mutation "B: stderr is not drained" $ALBUM   'let _ = (&mut stderr).take(MAX_STDERR_BYTES).read_to_end(&mut text);
                let _ = io::copy(&mut stderr, &mut io::sink());'   'std::thread::sleep(std::time::Duration::from_secs(90)); let _ = (&mut stderr).take(MAX_STDERR_BYTES).read_to_end(&mut text);' "$RUST"
run_mutation "B: stderr past the cap blocks the engine" $ALBUM   'let _ = io::copy(&mut stderr, &mut io::sink());'   'std::thread::sleep(std::time::Duration::from_secs(90));' "$RUST"
run_mutation "B: refreshing a folder changes the scan time" $ALBUM \
  'library::purge_stale_covers(&ctx.covers_dir, &id, album.as_ref().and_then(|a| a.cover_path.as_deref()));' 'library::purge_stale_covers(&ctx.covers_dir, &id, album.as_ref().and_then(|a| a.cover_path.as_deref())); index.scanned_at = "cambiado".to_string();' "$RUST"
run_mutation "B: cover version ignores the image" $LIB \
  'map(|_| content_version(&p.data))' 'map(|_| content_version(b""))' "$RUST"
run_mutation "B: album keeps no cover version" $LIB \
  'entry.cover_version = entry.cover_path.as_ref().map(|_| content_version(&p.data));' '' "$RUST"
run_mutation "B: a cover reaches a locked file" $ALBUM \
  'edit.locked.iter().map(|p| comparable(Path::new(p))).collect();' 'Vec::new();' "$RUST"
run_mutation "B: a scan does not hold the index" $ALBUM \
  'Result<LibraryIndex, String> {
    let _guard = ctx.index_lock.lock().unwrap_or_else(|e| e.into_inner());
    let files = library::collect_flac_files(&ctx.roots);' 'Result<LibraryIndex, String> {
    let files = library::collect_flac_files(&ctx.roots);' "$RUST"
run_mutation "B: cue of a split is not checked" $ALBUM \
  'if !has_extension(&cue, "cue") || !cue.is_file() {' 'if false {' "$RUST"
run_mutation "B: layout size is not checked" $ALBUM \
  'if text.len() > MAX_LAYOUT_BYTES {' 'if false {' "$RUST"
run_mutation "B: layout limit is off by one" $ALBUM \
  'if text.len() > MAX_LAYOUT_BYTES {' 'if text.len() >= MAX_LAYOUT_BYTES {' "$RUST"
run_mutation "B: invalid layout is returned as text" $ALBUM \
  '    serde_json::from_str(&text).ok()
}

/// `player_layout_set`.' \
  '    Some(serde_json::from_str(&text).unwrap_or(serde_json::Value::String(text)))
}

/// `player_layout_set`.' "$RUST"
run_mutation "B: atomic write leaves its temporary file" $ALBUM \
  '    flac::rename_retrying(temp.path(), path)?;
    temp.keep();
    Ok(())' \
  '    std::fs::copy(temp.path(), path)?;
    temp.keep();
    Ok(())' "$RUST"
WIN=src-tauri/src/window_state.rs
run_mutation "window: a spot on no screen is kept" $WIN \
  'position: reachable.then_some((saved.x, saved.y)),' 'position: Some((saved.x, saved.y)),' "$RUST"
run_mutation "window: reachable ignores the title bar height" $WIN \
  'right - left >= GRAB_WIDTH && bottom - top >= GRAB_HEIGHT' 'right - left >= GRAB_WIDTH' "$RUST"
run_mutation "window: reachable ignores the title bar width" $WIN \
  'right - left >= GRAB_WIDTH && bottom - top >= GRAB_HEIGHT' 'bottom - top >= GRAB_HEIGHT' "$RUST"
run_mutation "window: the minimum size is not enforced" $WIN \
  'width: saved.width.min(max_width).max(min.0),' 'width: saved.width.min(max_width),' "$RUST"
run_mutation "window: the size can exceed every screen" $WIN \
  'height: saved.height.min(max_height).max(min.1),' 'height: saved.height.max(min.1),' "$RUST"
run_mutation "window: a minimized window overwrites the normal one" $WIN \
  'if minimized {
        return previous;
    }' '' "$RUST"
run_mutation "window: maximizing loses the normal size" $WIN \
  'Some(normal) => SavedWindow { maximized: true, ..normal },' 'Some(_) => now,' "$RUST"
run_mutation "session: its size is not limited" $ALBUM \
  'if text.len() > MAX_SESSION_BYTES {' 'if false {' "$RUST"
