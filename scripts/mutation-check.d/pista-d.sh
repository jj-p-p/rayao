# Phase 7, track D: album editing, cue, diagnosis, MusicBrainz and the rip lookup.
# Sourced by scripts/mutation-check.sh. Quick run:
#   MUTATION_FILTER='^album:' bash scripts/mutation-check.sh

ALBUM="node src/player/album/album.test.ts >/dev/null 2>&1"
STATE="node src/state.test.ts >/dev/null 2>&1"

echo "== TypeScript: src/player/album/edit.ts"
EDIT=src/player/album/edit.ts
run_mutation "album: edit writes DATE though nobody touched the year" $EDIT \
  'if (draft.touched.year && year !== t.original.year)' 'if (year !== t.original.year)' "$ALBUM"
run_mutation "album: edit rewrites an unchanged year" $EDIT \
  'if (draft.touched.year && year !== t.original.year)' 'if (draft.touched.year)' "$ALBUM"
run_mutation "album: edit writes ALBUM though nobody touched it" $EDIT \
  'if (draft.touched.album && album !== t.original.album)' 'if (album !== t.original.album)' "$ALBUM"
run_mutation "album: edit writes ALBUMARTIST though nobody touched it" $EDIT \
  'if (draft.touched.albumArtist && albumArtist !== t.original.albumArtist)' 'if (albumArtist !== t.original.albumArtist)' "$ALBUM"
run_mutation "album: fixing DATE keeps YEAR" $EDIT \
  'setOrRemove(edit, "DATE", year, ["YEAR"]);' 'setOrRemove(edit, "DATE", year);' "$ALBUM"
run_mutation "album: emptying the album artist leaves ALBUM ARTIST" $EDIT \
  'albumArtist ? [] : ["ALBUM ARTIST"]' '[]' "$ALBUM"
run_mutation "album: track number without two digits" $EDIT \
  'return m[1].padStart(2, "0");' 'return m[1];' "$ALBUM"
run_mutation "album: track number zero accepted" $EDIT \
  'if (!m || Number(m[1]) < 1) return null;' 'if (!m) return null;' "$ALBUM"
run_mutation "album: an emptied field is not removed" $EDIT \
  'else edit.remove.push(tag);' '' "$ALBUM"
run_mutation "album: album artist never carries the tracks" $EDIT \
  '(t.artist.trim() === previous || t.artist.trim() === "")' 'false' "$ALBUM"
run_mutation "album: album artist overwrites every track" $EDIT \
  '(t.artist.trim() === previous || t.artist.trim() === "")' 'true' "$ALBUM"
run_mutation "album: album artist cascades from any field" $EDIT \
  'if (field === "albumArtist") {' 'if (true) {' "$ALBUM"
run_mutation "album: diff includes files without changes" $EDIT \
  'if (cover || Object.keys(edit.set).length > 0 || edit.remove.length > 0) tracks.push(edit);' 'tracks.push(edit);' "$ALBUM"
run_mutation "album: a new cover skips files with the same tags" $EDIT \
  'if (cover || Object.keys(edit.set).length > 0 || edit.remove.length > 0) tracks.push(edit);' 'if (Object.keys(edit.set).length > 0 || edit.remove.length > 0) tracks.push(edit);' "$ALBUM"
run_mutation "album: a locked image gets written" $EDIT \
  '    if (t.locked) continue;
    const edit: TrackEdit' '    const edit: TrackEdit' "$ALBUM"
run_mutation "album: a locked track can be typed into" $EDIT \
  't.path === path && !t.locked' 't.path === path' "$ALBUM"
run_mutation "album: folder image without a new cover" $EDIT \
  'writeFolderImage: cover !== null && writeFolderImage' 'writeFolderImage' "$ALBUM"
run_mutation "album: a cover alone does not count as a change" $EDIT \
  'return edit.cover !== null || edit.tracks.some' 'return edit.tracks.some' "$ALBUM"
run_mutation "album: invalid number removes the tag" $EDIT \
  'if (number !== null && number !== t.original.number)' 'if (number !== t.original.number)' "$ALBUM"
run_mutation "album: file name zero accepted as a track" $EDIT \
  '  if (number < 1) return null;
  return { number, title' '  return { number, title' "$ALBUM"
run_mutation "album: a title starting with a number is read as a track" $EDIT \
  '(parsed.loose && parsed.number > count)' 'false' "$ALBUM"
run_mutation "album: proposals ignore the tagged number" $EDIT \
  'if (tagged) assign(t, pending.get(Number(tagged)));' '' "$ALBUM"
run_mutation "album: proposals ignore the file the cue names" $EDIT \
  'assign(t, [...pending.values()].find((p) => p.fileName?.toLowerCase() === name));' '' "$ALBUM"
run_mutation "album: proposals ignore the number in the file name" $EDIT \
  'if (parsed && !normalizeTrackNumber(t.number)) assign(t, pending.get(parsed.number));' '' "$ALBUM"
run_mutation "album: proposals ignore the title" $EDIT \
  'if (title) assign(t, [...pending.values()].find((p) => comparable(p.title) === title));' '' "$ALBUM"
run_mutation "album: title comparison keeps accents" $EDIT \
  '    .replace(/[̀-ͯ]/g, "")
' '' "$ALBUM"
run_mutation "album: one proposed track goes to two files" $EDIT \
  'pending.delete(hit.number);' '' "$ALBUM"
run_mutation "album: an empty proposed artist wipes the track artist" $EDIT \
  'artist: hit.artist.trim() || t.artist,' 'artist: hit.artist.trim(),' "$ALBUM"
run_mutation "album: an empty proposal counts as an edit" $EDIT \
  'if (info.album?.trim()) next = setAlbumField(next, "album", info.album.trim());' 'next = setAlbumField(next, "album", info.album?.trim() ?? "");' "$ALBUM"
run_mutation "album: rebase forgets a typed title" $EDIT \
  'title: old.title !== old.original.title ? old.title : t.title,' 'title: t.title,' "$ALBUM"
run_mutation "album: rebase keeps a stale title" $EDIT \
  'title: old.title !== old.original.title ? old.title : t.title,' 'title: old.title,' "$ALBUM"
run_mutation "album: rebase forgets a typed number" $EDIT \
  'number: old.number !== old.original.number ? old.number : t.number,' 'number: t.number,' "$ALBUM"
run_mutation "album: rebase forgets a typed artist" $EDIT \
  'artist: old.artist !== old.original.artist ? old.artist : t.artist,' 'artist: t.artist,' "$ALBUM"
run_mutation "album: rebase forgets the typed album" $EDIT \
  'album: draft.touched.album ? draft.album : fresh.album,' 'album: fresh.album,' "$ALBUM"
run_mutation "album: rebase forgets the typed year" $EDIT \
  'year: draft.touched.year ? draft.year : fresh.year,' 'year: fresh.year,' "$ALBUM"
run_mutation "album: rebase forgets the lock" $EDIT \
  'locked: old.locked,' '' "$ALBUM"
run_mutation "album: added track gets Artista desconocido" $EDIT \
  'if (value && value !== UNKNOWN_ARTIST) set[tag] = value;' 'if (value) set[tag] = value;' "$ALBUM"
run_mutation "album: added track gets the folder name with a cue" $EDIT \
  'fromCue.trim() || (cue ? "" : draft[field].trim())' 'fromCue.trim() || draft[field].trim()' "$ALBUM"
run_mutation "album: added track ignores the user's album" $EDIT \
  'draft.touched[field] ? draft[field].trim() : ' '' "$ALBUM"
run_mutation "album: validation accepts any year" $EDIT \
  'if (draft.year.trim() && !/^\d{4}(-\d{2}(-\d{2})?)?$/.test(draft.year.trim()))' 'if (false)' "$ALBUM"
run_mutation "album: validation accepts any track number" $EDIT \
  'if (!t.locked && t.number.trim() && !normalizeTrackNumber(t.number))' 'if (false)' "$ALBUM"
run_mutation "album: durations pile up instead of keeping their position" $EDIT \
  'out[n - 1] = t.seconds;' 'out.push(t.seconds);' "$ALBUM"
run_mutation "album: durations count locked files" $EDIT \
  '    if (t.locked) continue;
    const n = Number(' '    const n = Number(' "$ALBUM"
run_mutation "album: search defaults keep the folder year" $EDIT \
  '.replace(/^\d{4}\s*-\s*/, "")' '' "$ALBUM"
run_mutation "album: search defaults send Artista desconocido" $EDIT \
  '(draft.albumArtist.trim() === UNKNOWN_ARTIST ? "" : draft.albumArtist.trim())' 'draft.albumArtist.trim()' "$ALBUM"
run_mutation "album: summary hides the new cover" $EDIT \
  'if (edit.cover) lines.push(' 'if (false) lines.push(' "$ALBUM"
run_mutation "album: summary hides removals" $EDIT \
  'if (removing.length > 0) lines.push(' 'if (false) lines.push(' "$ALBUM"

echo "== TypeScript: src/player/album/cue.ts"
CUE=src/player/album/cue.ts
run_mutation "album: cue does not strip a mangled BOM" $CUE \
  'text.replace(/^(﻿|ï»¿)/, "")' 'text' "$ALBUM"
run_mutation "album: cue only splits on LF" $CUE \
  '.split(/\r\n|\r|\n/)' '.split("\n")' "$ALBUM"
run_mutation "album: cue throws on non-strings" $CUE \
  'if (typeof text !== "string") return sheet;' '' "$ALBUM"
run_mutation "album: cue track performer goes to the sheet" $CUE \
  'if (track) track.performer = unquote(rest);
        else if' 'if' "$ALBUM"
run_mutation "album: cue track title goes to the sheet" $CUE \
  'if (track) track.title = unquote(rest);
        else if' 'if' "$ALBUM"
run_mutation "album: cue track does not inherit the performer" $CUE \
  'for (const t of sheet.tracks) if (!t.performer) t.performer = sheet.performer;' '' "$ALBUM"
run_mutation "album: title of an unreadable track becomes the album" $CUE \
  'else if (!inBadTrack) sheet.title = unquote(rest);' 'else sheet.title = unquote(rest);' "$ALBUM"
run_mutation "album: a REM DATE of a track overrides the disc" $CUE \
  ' && !track && !inBadTrack) sheet.date' ') sheet.date' "$ALBUM"
run_mutation "album: msf accepts impossible values" $CUE \
  'if (seconds >= 60 || frames >= 75) return null;' '' "$ALBUM"
run_mutation "album: msf uses 100 frames per second" $CUE \
  'frames / 75' 'frames / 100' "$ALBUM"
run_mutation "album: unquoted FILE keeps its type word" $CUE \
  'rest.replace(FILE_TYPES, "")' 'rest' "$ALBUM"
run_mutation "album: FILE keeps the directory" $CUE \
  'return (name.trim().split(/[\\/]/).pop() ?? "").trim();' 'return name.trim();' "$ALBUM"
run_mutation "album: INDEX 00 taken as INDEX 01" $CUE \
  'if (Number(idx[1]) === 0) track.index00 = at;' 'if (Number(idx[1]) === 0) track.index01 = at;' "$ALBUM"
run_mutation "album: unquote leaves the closing quote" $CUE \
  'if (s.endsWith('"'"'"'"'"')) s = s.slice(0, -1);' '' "$ALBUM"
run_mutation "album: an image file identifies track 1" $CUE \
  'fileName: t.file && perFile.get(t.file) === 1 ? t.file : undefined,' 'fileName: t.file ?? undefined,' "$ALBUM"

echo "== TypeScript: src/player/album/assess.ts"
AS=src/player/album/assess.ts
run_mutation "album: an end before the last track is not truncated" $AS \
  'if (end <= lastStart || (declared > 0 && end < declared - END_TOLERANCE_SECONDS)) {' 'if (declared > 0 && end < declared - END_TOLERANCE_SECONDS) {' "$ALBUM"
run_mutation "album: an end before the declared length is not truncated" $AS \
  'if (end <= lastStart || (declared > 0 && end < declared - END_TOLERANCE_SECONDS)) {' 'if (end <= lastStart) {' "$ALBUM"
run_mutation "album: end tolerance too generous" $AS \
  'export const END_TOLERANCE_SECONDS = 1;' 'export const END_TOLERANCE_SECONDS = 3;' "$ALBUM"
run_mutation "album: end tolerance too strict" $AS \
  'export const END_TOLERANCE_SECONDS = 1;' 'export const END_TOLERANCE_SECONDS = 0.5;' "$ALBUM"
run_mutation "album: unmeasured image without MD5 promised as separable" $AS \
  'if (measured === null && flac.md5Unset)' 'if (false)' "$ALBUM"
run_mutation "album: whole image with loose tracks offered for splitting" $AS \
  'if (looseCount > 0) return { kind: "redundant"' 'if (false) return { kind: "redundant"' "$ALBUM"
run_mutation "album: track ending exactly at the cut is not complete" $AS \
  'if (nextStart !== null && nextStart <= end) completeTracks.push(t.number);' 'if (nextStart !== null && nextStart < end) completeTracks.push(t.number);' "$ALBUM"
run_mutation "album: a cut on a boundary invents a partial track" $AS \
  'else if (!partial && start < end) partial' 'else if (!partial && start <= end) partial' "$ALBUM"
run_mutation "album: partial seconds counted from the disc start" $AS \
  'seconds: end - start,' 'seconds: end,' "$ALBUM"
run_mutation "album: last partial track has no length" $AS \
  'declared > start ? declared - start : null' 'null' "$ALBUM"
run_mutation "album: a single-track FILE counts as an image" $AS \
  'if (tracks.length < 2) continue;' '' "$ALBUM"
run_mutation "album: cue with .wav does not find its .flac" $AS \
  ' ?? flacs.find((f) => stemKey(baseName(f.path)) === stemKey(file))' '' "$ALBUM"
run_mutation "album: a whole image reports every track as missing" $AS \
  'const missing = coveredByImage' 'const missing = false' "$ALBUM"
run_mutation "album: missing ignores the tagged number" $AS \
  'if (tagged?.trackNumber) present.add(tagged.trackNumber);
    else if (parsed)' 'if (parsed)' "$ALBUM"
run_mutation "album: missing ignores the number in the file name" $AS \
  'else if (parsed) present.add(parsed.number);' '' "$ALBUM"
run_mutation "album: missing ignores the title" $AS \
  '!(t.title && looseTitles.has(titleKey(t.title))) && ' '' "$ALBUM"
run_mutation "album: missing ignores the file the cue names" $AS \
  ' && !(t.file && looseNames.has(t.file.toLowerCase()))' '' "$ALBUM"
run_mutation "album: path comparison is case sensitive" $AS \
  'const norm = (p: string) => p.replace(/\//g, "\\").toLowerCase();' 'const norm = (p: string) => p.replace(/\//g, "\\");' "$ALBUM"
run_mutation "album: a damaged image stays editable" $AS \
  'const lockedPaths = image && image.kind !== "separable" ? [image.path] : [];' 'const lockedPaths: string[] = [];' "$ALBUM"
run_mutation "album: a separable image gets locked" $AS \
  'const lockedPaths = image && image.kind !== "separable" ? [image.path] : [];' 'const lockedPaths = image ? [image.path] : [];' "$ALBUM"
run_mutation "album: clock truncates instead of rounding" $AS \
  'const s = Math.max(0, Math.round(seconds));' 'const s = Math.max(0, Math.floor(seconds));' "$ALBUM"
run_mutation "album: explanation hides the missing MD5" $AS \
  'd.md5Unset ? " y no tiene suma MD5" : ""' '""' "$ALBUM"
run_mutation "album: explanation hides the partial track" $AS \
  'const partial = d.partial ? ' 'const partial = false ? ' "$ALBUM"

echo "== TypeScript: src/player/album/musicbrainz.ts"
MB=src/player/album/musicbrainz.ts
run_mutation "album: lucene text not escaped" $MB \
  'return text.replace(/[+\-!(){}[\]^"~*?:\\/&|]/g, "\\$&");' 'return text;' "$ALBUM"
run_mutation "album: lucene forgets the slash" $MB \
  '/[+\-!(){}[\]^"~*?:\\/&|]/g' '/[+\-!(){}[\]^"~*?:\\&|]/g' "$ALBUM"
run_mutation "album: search asks for XML" $MB \
  '&limit=${SEARCH_LIMIT}&fmt=json' '&limit=${SEARCH_LIMIT}' "$ALBUM"
run_mutation "album: search query not encoded" $MB \
  'query=${encodeURIComponent(query)}' 'query=${query}' "$ALBUM"
run_mutation "album: release url accepts anything" $MB \
  'if (!isMbid(mbid)) throw new Error("Identificador de MusicBrainz inválido.");
  return `${MB_ROOT}' 'return `${MB_ROOT}' "$ALBUM"
run_mutation "album: toc without the 150 sector pregap" $MB \
  'offsets.push(start + PREGAP_SECTORS);' 'offsets.push(start);' "$ALBUM"
run_mutation "album: toc leadout counts the pregap twice" $MB \
  'const leadout = offsets[offsets.length - 1] + length;' 'const leadout = offsets[offsets.length - 1] + length + PREGAP_SECTORS;' "$ALBUM"
run_mutation "album: toc includes data tracks" $MB \
  'const audio = toc.tracks.filter((t) => t.isAudio);' 'const audio = toc.tracks;' "$ALBUM"
run_mutation "album: toc assumes track 1 first" $MB \
  'return [audio[0].number, last.number, leadout' 'return [1, last.number, leadout' "$ALBUM"
run_mutation "album: toc lookup may return CD stubs" $MB \
  '&cdstubs=no' '' "$ALBUM"
run_mutation "album: credits lose the join phrase" $MB \
  ' + str(o.joinphrase)' '' "$ALBUM"
run_mutation "album: track length left in milliseconds" $MB \
  'ms > 0 ? ms / 1000 : null' 'ms > 0 ? ms : null' "$ALBUM"
run_mutation "album: unknown length becomes zero" $MB \
  'ms !== null && ms > 0 ? ms / 1000 : null' 'ms !== null ? ms / 1000 : null' "$ALBUM"
run_mutation "album: track position ignored" $MB \
  'typeof t.position === "number" && t.position > 0 ? t.position : Number.parseInt(str(t.number), 10) || index + 1' 'index + 1' "$ALBUM"
run_mutation "album: unknown cover read as none" $MB \
  'hasFront: typeof front === "boolean" ? front : null,' 'hasFront: front === true,' "$ALBUM"
run_mutation "album: year keeps month and day" $MB \
  'year: /^\d{4}/.exec(date)?.[0] ?? "",' 'year: date,' "$ALBUM"
run_mutation "album: release list keeps duplicates" $MB \
  'if (c && !seen.has(c.id)) {' 'if (c) {' "$ALBUM"
run_mutation "album: closeness demands exact lengths" $MB \
  'if (d <= 2) return 1;' 'if (d <= 0) return 1;' "$ALBUM"
run_mutation "album: closeness never reaches zero" $MB \
  'if (d >= 30) return 0;' 'if (d >= 300) return 0;' "$ALBUM"
run_mutation "album: lengths compared off by one position" $MB \
  'const d = durations[t.number - 1];' 'const d = durations[t.number];' "$ALBUM"
run_mutation "album: track count ignored in the score" $MB \
  'Math.min(count, expectedCount) / Math.max(count, expectedCount)' '1' "$ALBUM"
run_mutation "album: pickMedium prefers the last tie" $MB \
  'if (s > bestScore) {' 'if (s >= bestScore) {' "$ALBUM"
run_mutation "album: ranking upside down" $MB \
  'b.score - a.score ||' 'a.score - b.score ||' "$ALBUM"
run_mutation "album: ranking ignores the search relevance" $MB \
  ' || b.c.searchScore - a.c.searchScore' '' "$ALBUM"
run_mutation "album: ranking ignores the known cover" $MB \
  ' || Number(b.c.hasFront === true) - Number(a.c.hasFront === true)' '' "$ALBUM"
run_mutation "album: rip accepts a disc with other track count" $MB \
  'const exact = candidate.media.filter((m) => m.tracks.length === audioTracks);' 'const exact = candidate.media;' "$ALBUM"
run_mutation "album: rip does not number the chosen disc" $MB \
  'dto.discNumber = String(medium.position);' 'dto.discNumber = "1";' "$ALBUM"
run_mutation "album: rip asks for a cover known to be absent" $MB \
  'if (candidate.hasFront !== false) {' 'if (true) {' "$ALBUM"
run_mutation "album: track without artist stays empty on the rip" $MB \
  'artist: t.artist || candidate.artist })' 'artist: t.artist })' "$ALBUM"
run_mutation "album: JPEG signature only checks two bytes" $MB \
  'b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff' 'b[0] === 0xff && b[1] === 0xd8' "$ALBUM"
run_mutation "album: PNG signature only checks four bytes" $MB \
  'png.every((v, i) => b[i] === v)' 'png.slice(0, 4).every((v, i) => b[i] === v)' "$ALBUM"
run_mutation "album: nextAllowedAt drops the gap" $MB \
  'Math.max(now, lastStartedAt + MIN_GAP_MS)' 'now' "$ALBUM"
run_mutation "album: gap below one second" $MB \
  'export const MIN_GAP_MS = 1000;' 'export const MIN_GAP_MS = 400;' "$ALBUM"
run_mutation "album: client never waits" $MB \
  'if (wait > 0) await clock.sleep(wait);' '' "$ALBUM"
run_mutation "album: client does not serialize" $MB \
  'const next = chain.then(run);' 'const next = run();' "$ALBUM"
run_mutation "album: one failure blocks the queue" $MB \
  'chain = next.catch(() => undefined);' 'chain = next;' "$ALBUM"
run_mutation "album: busy server not retried" $MB \
  'if ((res.status !== 503 && res.status !== 429) || attempt >= RETRIES) return res;' 'return res;' "$ALBUM"
run_mutation "album: 429 not retried" $MB \
  'if ((res.status !== 503 && res.status !== 429) || attempt >= RETRIES) return res;' 'if (res.status !== 503 || attempt >= RETRIES) return res;' "$ALBUM"
run_mutation "album: too many retries" $MB \
  'const RETRIES = 2;' 'const RETRIES = 4;' "$ALBUM"
run_mutation "album: Retry-After ignored" $MB \
  'Number.isFinite(secs) && secs > 0 ? Math.min(secs * 1000, 30_000) : RETRY_WAIT_MS' 'RETRY_WAIT_MS' "$ALBUM"
run_mutation "album: exhausted retries read as a generic failure" $MB \
  'if (res.status === 503 || res.status === 429) throw new Error("MusicBrainz está ocupado. Inténtalo de nuevo en unos segundos.");' '' "$ALBUM"
run_mutation "album: HTTP errors read as data" $MB \
  'if (res.status < 200 || res.status >= 300) throw new Error(`MusicBrainz respondió ${res.status}.`);' '' "$ALBUM"
run_mutation "album: toc without match is an error" $MB \
  'if (emptyOn.includes(res.status)) return {};' '' "$ALBUM"
run_mutation "album: no loose second attempt" $MB \
  'if (found.length > 0) return found;' 'return found;' "$ALBUM"
run_mutation "album: always a second search" $MB \
  'if (found.length > 0) return found;' '' "$ALBUM"
run_mutation "album: empty search goes out" $MB \
  'if (!strict) return [];' '' "$ALBUM"
run_mutation "album: release without data accepted" $MB \
  'if (!mapped) throw new Error("MusicBrainz devolvió una respuesta sin datos del lanzamiento.");' '' "$ALBUM"
run_mutation "album: no fallback to the 500 cover" $MB \
  '(await coverAt(mbid, 1200)) ?? (await coverAt(mbid, 500))' 'await coverAt(mbid, 1200)' "$ALBUM"
run_mutation "album: starts with the small cover" $MB \
  '(await coverAt(mbid, 1200)) ?? (await coverAt(mbid, 500))' '(await coverAt(mbid, 500)) ?? (await coverAt(mbid, 1200))' "$ALBUM"
run_mutation "album: 404 cover not told apart" $MB \
  'if (res.status === 404) return null;' '' "$ALBUM"
run_mutation "album: cover HTTP errors read as bytes" $MB \
  'if (res.status < 200 || res.status >= 300) throw new Error(`Cover Art Archive respondió ${res.status}.`);' '' "$ALBUM"
run_mutation "album: cover signature not checked" $MB \
  'if (!mime) throw new Error("Lo descargado no es una imagen JPEG ni PNG.");' '' "$ALBUM"
run_mutation "album: announced cover size not checked" $MB \
  'if (Number.isFinite(length) && length > MAX_COVER_BYTES) throw new Error("La portada supera el máximo de 12 MB.");' '' "$ALBUM"
run_mutation "album: real cover size not checked" $MB \
  'if (bytes.byteLength > MAX_COVER_BYTES) throw new Error("La portada supera el máximo de 12 MB.");' '' "$ALBUM"

echo "== TypeScript: src/player/library.ts (portadas y menú)"
LIB=src/player/library.ts
run_mutation "album: coverSrc without the version" $LIB \
  'return album.coverVersion ? `${url}?v=${encodeURIComponent(album.coverVersion)}` : url;' 'return url;' "$ALBUM"
run_mutation "album: coverSrc does not encode the version" $LIB \
  '?v=${encodeURIComponent(album.coverVersion)}' '?v=${album.coverVersion}' "$ALBUM"
run_mutation "album: coverSrc invents a URL without a cover" $LIB \
  'if (!album.coverPath) return null;' '' "$ALBUM"
run_mutation "album: Webamp tracks ignore the cover version" $LIB \
  'coverSrc({ coverPath, coverVersion }, toUrl)' 'coverSrc({ coverPath }, toUrl)' "$ALBUM"
run_mutation "album: keyboard menu opens at the corner" $LIB \
  'if (clientX !== 0) return { x: clientX, y: clientY };' 'return { x: clientX, y: clientY };' "$ALBUM"
run_mutation "album: pointer menu opens at the row center" $LIB \
  'if (clientX !== 0) return { x: clientX, y: clientY };' '' "$ALBUM"

echo "== CSP (ADR-0013)"
CONF=src-tauri/tauri.conf.json
run_mutation "album: release CSP forbids the image redirect" $CONF \
  'https://*.archive.org; media-src' '; media-src' "$ALBUM"
run_mutation "album: release CSP forbids the cover download" $CONF \
  'https://*.archive.org; object-src' '; object-src' "$ALBUM"
run_mutation "album: dev CSP forbids the cover download" $CONF \
  'https://*.archive.org http://localhost:1430' 'http://localhost:1430' "$ALBUM"

echo "== TypeScript: src/state.ts (add-releases)"
ST=src/state.ts
run_mutation "album: add-releases takes the results of another disc" $ST \
  'if (action.tocId !== state.lookup.drive.toc?.tocId) return state;' '' "$STATE"
run_mutation "album: add-releases acts during a rip" $ST \
  'if (!state.lookup || state.phase !== "ready") return state;' 'if (!state.lookup) return state;' "$STATE"
run_mutation "album: add-releases duplicates editions" $ST \
  'if (seen.has(k)) return false;' '' "$STATE"
run_mutation "album: add-releases replaces a real edition" $ST \
  'current?.source !== "blank" || ' '' "$STATE"
run_mutation "album: add-releases discards typed titles" $ST \
  ' || !titlesUntouched(state.meta, current)' '' "$STATE"
run_mutation "album: add-releases selects the wrong index" $ST \
  'releaseIndex: state.lookup.releases.length,' 'releaseIndex: 0,' "$STATE"
run_mutation "album: add-releases forgets various artists" $ST \
  '        variousArtists: meta.tracks.some((t) => t.artist && t.artist !== meta.artist),
      };
    }

    case "edit-meta"' '        variousArtists: false,
      };
    }

    case "edit-meta"' "$STATE"
run_mutation "album: add-releases shares the release object" $ST \
  'const meta = cloneRelease(fresh[0]);' 'const meta = fresh[0];' "$STATE"
run_mutation "album: editions without id collapse into one" $ST \
  '(r.id ?? `${r.artist}|${r.album}`)' '(r.id ?? "")' "$STATE"

echo "== Revisión de la Fase 7"
run_mutation "review: the edit does not list the locked files" $EDIT \
  'const locked = draft.tracks.filter((t) => t.locked).map((t) => t.path);' 'const locked: string[] = [];' "$ALBUM"
run_mutation "review: an unfinished image is offered to split" $AS \
  'if (declared <= 0 && flac.md5Unset) return { kind: "unverified", path, fileName, trackCount: tracks.length };' '' "$ALBUM"
E2E_D="node scripts/e2e/player-e2e.mjs >/dev/null 2>&1"
run_mutation "review: save allowed while a cover downloads" src/player/album/AlbumEditor.tsx \
  'const notReady = using !== null || (inspection === null && inspectError === null);' 'const notReady = inspection === null && inspectError === null;' "$E2E_D"
run_mutation "review: the gear cannot close its menu" src/components/Menu.tsx \
  ' && !anchor?.current?.contains(target)' '' "$E2E_D"
run_mutation "review: lookup results are not tied to their disc" src/player/album/DiscLookup.tsx \
  'onAddReleases(releases, toc?.tocId)' 'onAddReleases(releases, "otro")' "$E2E_D"
run_mutation "review: a track belongs to the file of its TRACK line" $CUE \
  'if (Number(idx[1]) === 1) track.file = file;' '' "$ALBUM"
run_mutation "review: a cue with several FILE lines can be an image" $AS \
  'if (sheet.files.length !== 1) return null;' '' "$ALBUM"
run_mutation "ui: the queue starts a track by its position" src/player/queue/QueuePane.tsx \
  'onDoubleClick={() => jump(it.id)}' 'onDoubleClick={() => jump(i)}' "$E2E_D"
run_mutation "ui: lyrics do not follow the active line" src/player/LyricsPane.tsx \
  'list.scrollTo({' 'void ({' "$E2E_D"
run_mutation "ui: the app can be scrolled from code" src/App.css \
  'body:has(.main-player),
.app:has(.main-player) {
  overflow: clip;' 'body:has(.main-player),
.app:has(.main-player) {
  overflow: hidden;' "$E2E_D"
run_mutation "ui: the main area can be scrolled from code" src/App.css \
  '.main-player {
  min-height: 0;
  overflow: clip;' '.main-player {
  min-height: 0;
  overflow: hidden;' "$E2E_D"
run_mutation "ui: the gear menu ignores its alignment" src/components/Menu.tsx \
  'align === "end" ? { x: at.x - r.width, y: at.y } : at' 'at' "$E2E_D"
run_mutation "ui: the queue cannot be toggled" src/player/PlayerView.tsx \
  'onSelect: () => onSettings({ showQueuePane: !settings.showQueuePane })' 'onSelect: () => {}' "$E2E_D"
