// Pruebas de la edición de discos: modelo editable y diff, parser .cue, diagnóstico
// de imágenes, MusicBrainz y la URL versionada de portadas.
//
// Sin dependencias: mini runner propio. Ejecutar desde la raíz del repo con
//   node src/player/album/album.test.ts

// @ts-ignore: sin @types/node en el proyecto; solo se usa para leer la CSP.
import { readFileSync } from "node:fs";
import { addTrackTags, applyInfo, buildEdit, baseName, draftFromAlbum, durationsByNumber, editHasChanges, normalizeTrackNumber, parseFileName, proposeFromFileNames, rebaseDraft, searchDefaults, setAlbumField, setLockedPaths, setTrackField, summarizeEdit, validateDraft } from "./edit.ts";
import { cueToInfo, msfToSeconds, parseCue } from "./cue.ts";
import { assess, clock, describeTruncated } from "./assess.ts";
import { buildReleaseUrl, buildSearchUrl, buildTocUrl, candidateScore, coverUrl, createMusicBrainzClient, creditName, escapeLucene, isMbid, mapRelease, mapReleaseList, mediumToInfo, MIN_GAP_MS, nextAllowedAt, pickMedium, rankCandidates, scoreMedium, sniffImage, tocQuery, toReleaseDto, MAX_COVER_BYTES, type MbCandidate, type MbClock, type MbHttp, type MbMedium, type MbResponse } from "./musicbrainz.ts";
import { contextMenuPoint, coverSrc, toWebampTracks } from "../library.ts";
import type { AlbumInspection } from "./api.ts";
import type { Album, Track } from "../types.ts";
import type { TocDto } from "../../engine.ts";

declare const process: { exit(code: number): never };

let passed = 0;
let failed = 0;
const pending: Promise<void>[] = [];

function test(name: string, fn: () => void | Promise<void>) {
  pending.push(
    Promise.resolve()
      .then(fn)
      .then(() => {
        passed++;
        console.log("ok   " + name);
      })
      .catch((err) => {
        failed++;
        console.log("FAIL " + name);
        console.log("     " + (err instanceof Error ? err.message : String(err)));
      }),
  );
}

function eq<T>(actual: T, expected: T, msg = "") {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error((msg ? msg + ": " : "") + `esperado ${b}, obtenido ${a}`);
}

function ok(cond: unknown, msg = "assertion failed") {
  if (!cond) throw new Error(msg);
}

function near(actual: number, expected: number, tol: number, msg = "") {
  if (Math.abs(actual - expected) > tol) throw new Error((msg ? msg + ": " : "") + `esperado ${expected}, obtenido ${actual}`);
}

async function rejects(p: Promise<unknown>, pattern: RegExp) {
  try {
    await p;
  } catch (err) {
    const text = err instanceof Error ? err.message : String(err);
    if (!pattern.test(text)) throw new Error(`error inesperado: ${text}`);
    return;
  }
  throw new Error("se esperaba un rechazo");
}

// ---------------------------------------------------------------- datos

function track(partial: Partial<Track> & { path: string }): Track {
  return {
    title: "Título",
    artist: "Artista",
    album: "Disco",
    albumArtist: "Artista",
    year: "2011",
    trackNumber: 1,
    discNumber: null,
    durationSeconds: 180,
    sampleRate: 44100,
    bitsPerSample: 16,
    channels: 2,
    hasLyrics: false,
    ...partial,
  };
}

function album(tracks: Track[], over: Partial<Album> = {}): Album {
  return { id: "a", artist: "Artista", title: "Disco", year: "2011", folder: "C:\\M\\Disco", coverPath: null, tracks, ...over };
}

const twoTracks = () =>
  album([
    track({ path: "C:\\M\\Disco\\01. Uno.flac", title: "Uno", trackNumber: 1 }),
    track({ path: "C:\\M\\Disco\\02. Dos.flac", title: "Dos", trackNumber: 2 }),
  ]);

// The real rip: the library fills the gaps with the file stem, the folder name
// and "Artista desconocido" because these files have no tags at all.
const STROKES_FOLDER = "C:\\Users\\kakas\\Music\\The Strokes\\2005 - First Impressions of Earth";
const STROKES_FILES = ["01. You Only Live Once", "02. Juicebox", "03. Heart in a Cage", "04. Razorblade", "05. On the Other Side", "06. Vision of Division", "07. Ask Me Anything", "08. Electricityscape", "09. Killing Lies", "10. Fear of Sleep", "11. 15 Minutes"];
const STROKES_IMAGE = `${STROKES_FOLDER}\\The Strokes - First Impressions of Earth.flac`;

const STROKES_CUE = `\uFEFFREM ACCURATERIPID 001a934e-011e5c44-c50c430e\r
REM DISCID C50C430E\r
PERFORMER "The Strokes"\r
TITLE "First Impressions of Earth"\r
CATALOG 0828767642024\r
REM DATE 2005\r
REM DISCNUMBER 1\r
REM TOTALDISCS 1\r
REM COMMENT "CUERipper v2.2.6 Copyright (C) 2008-2024 Grigory Chudov"\r
FILE "The Strokes - First Impressions of Earth.flac" WAVE\r
${[
  ["You Only Live Once", "00:00:00"],
  ["Juicebox", "03:09:17"],
  ["Heart in a Cage", "06:26:62"],
  ["Razorblade", "09:54:20"],
  ["On the Other Side", "13:23:37"],
  ["Vision of Division", "18:02:10"],
  ["Ask Me Anything", "22:22:32"],
  ["Electricityscape", "25:34:70"],
  ["Killing Lies", "29:08:10"],
  ["Fear of Sleep", "32:58:17"],
  ["15 Minutes", "36:58:52"],
  ["Ize of the World", "41:33:07"],
  ["Evening Sun", "46:02:20"],
  ["Red Light", "49:08:20"],
]
  .map(([t, at], i) => `  TRACK ${String(i + 1).padStart(2, "0")} AUDIO\r\n    PERFORMER "The Strokes"\r\n    TITLE "${t}"\r\n    INDEX 01 ${at}\r\n`)
  .join("")}`;

const strokesAlbum = (): Album =>
  album(
    [
      ...STROKES_FILES.map((name) =>
        track({ path: `${STROKES_FOLDER}\\${name}.flac`, title: name, artist: "Artista desconocido", album: "2005 - First Impressions of Earth", albumArtist: null, year: null, trackNumber: null, durationSeconds: 200 }),
      ),
      track({ path: STROKES_IMAGE, title: "The Strokes - First Impressions of Earth", artist: "Artista desconocido", album: "2005 - First Impressions of Earth", albumArtist: null, year: null, trackNumber: null, durationSeconds: 3139.96 }),
    ],
    { artist: "Artista desconocido", title: "2005 - First Impressions of Earth", year: "", folder: STROKES_FOLDER },
  );

const strokesInspection = (): AlbumInspection => ({
  folder: STROKES_FOLDER,
  cue: { fileName: "The Strokes - First Impressions of Earth.cue", text: STROKES_CUE },
  flacs: [
    ...STROKES_FILES.map((name) => ({ path: `${STROKES_FOLDER}\\${name}.flac`, sizeBytes: 25_000_000, declaredSeconds: 200, audioEndSeconds: 200, md5Unset: false })),
    { path: STROKES_IMAGE, sizeBytes: 304_461_736, declaredSeconds: 3139.96, audioEndSeconds: 2592, md5Unset: true },
  ],
});

// Real values of the R.E.M. rip: its .cue names 21 tracks, STREAMINFO says 4585.61 s (76:26).
const REM_FOLDER = "C:\\Users\\kakas\\Music\\R.E.M\\2011 - Part Lies, Part Heart, Part Truth, Part Garbage_ 1982–2011 (disc 1 of 2)";
const REM_NAME = "R.E.M. - Part Lies, Part Heart, Part Truth, Part Garbage_ 1982–2011";
const REM_INDEXES = ["00:00:00", "03:29:15", "07:33:35", "10:53:73", "14:11:05", "17:25:60", "21:57:63", "25:22:17", "29:29:42", "32:58:11", "35:49:12", "39:38:38", "43:46:22", "47:03:73", "50:15:47", "53:20:70", "56:00:58", "59:53:56", "64:22:20", "68:31:11", "72:17:64"];
const REM_CUE = `\uFEFFPERFORMER "R.E.M."\r\nTITLE "Part Lies, Part Heart, Part Truth, Part Garbage: 1982–2011"\r\nREM DATE 2011\r\nFILE "${REM_NAME}.flac" WAVE\r\n${REM_INDEXES.map((at, i) => `  TRACK ${String(i + 1).padStart(2, "0")} AUDIO\r\n    TITLE "Pista ${i + 1}"\r\n${i === 1 ? "    INDEX 00 03:29:00\r\n" : ""}    INDEX 01 ${at}\r\n`).join("")}`;
const remAlbum = (): Album => album([track({ path: `${REM_FOLDER}\\${REM_NAME}.flac`, title: "Part Lies", trackNumber: null, durationSeconds: 4585.61 })], { folder: REM_FOLDER, artist: "R.E.M.", title: "Part Lies" });
const remInspection = (over: Partial<AlbumInspection["flacs"][number]> = {}): AlbumInspection => ({
  folder: REM_FOLDER,
  cue: { fileName: `${REM_NAME}.cue`, text: REM_CUE },
  flacs: [{ path: `${REM_FOLDER}\\${REM_NAME}.flac`, sizeBytes: 590_259_118, declaredSeconds: 4585.613, audioEndSeconds: 4585.613, md5Unset: false, ...over }],
});

// Real response of /ws/2/release/8f4991ca-...?inc=recordings+artist-credits, keeping what the mapper reads.
const MUTANTES_TITLES: Array<[string, number]> = [["Ando meio desligado", 183266], ["Ave, Lúcifer", 139760], ["Dia 36", 242240], ["Baby (1971)", 220066], ["Fuga nº II", 221333], ["Cantor de mambo", 278693], ["Adeus Maria Fulô", 186266], ["Desculpe, babe", 171400], ["El justiciero", 234640], ["Panis et circenses", 218026], ["A minha menina", 281066], ["Bat macumba", 189706], ["Le premier bonheur du jour", 216293], ["Baby (1968)", 180533]];
const MUTANTES_CREDIT = [{ name: "Os Mutantes", joinphrase: "", artist: { name: "Os Mutantes", "sort-name": "Mutantes, Os" } }];
const MUTANTES_ID = "8f4991ca-76e7-480e-ae01-13fc13974b40";
const mutantesDetail = () => ({
  title: "Everything Is Possible! The Best of Os Mutantes",
  id: MUTANTES_ID,
  date: "1999",
  country: "US",
  status: "Official",
  barcode: "093624725121",
  "cover-art-archive": { back: true, front: true, count: 3, darkened: false, artwork: true },
  "artist-credit": MUTANTES_CREDIT,
  media: [
    {
      id: "233fc1eb-6cec-3725-bf81-356943942aef",
      title: "",
      format: "CD",
      "track-count": 14,
      position: 1,
      "track-offset": 0,
      tracks: MUTANTES_TITLES.map(([title, length], i) => ({ title, number: String(i + 1), id: "x", length, position: i + 1, "artist-credit": MUTANTES_CREDIT, recording: { title, length } })),
    },
  ],
});
// Real shape of a text search result: no tracks, only the count; no cover-art-archive.
const mutantesSearchHit = () => ({
  id: MUTANTES_ID,
  score: 100,
  count: 1,
  title: "Everything Is Possible! The Best of Os Mutantes",
  status: "Official",
  "artist-credit": [{ name: "Os Mutantes", artist: { id: "a3212186-5da5-4e84-a935-6952b3e14921", name: "Os Mutantes", "sort-name": "Mutantes, Os" } }],
  date: "1999",
  country: "US",
  "release-events": [{ date: "1999", area: { name: "United States", "iso-3166-1-codes": ["US"] } }],
  barcode: "093624725121",
  "track-count": 14,
  media: [{ format: "CD", "disc-count": 1, "track-count": 14 }],
});

// The example of the MusicBrainz API documentation. The TocDto values were
// produced by CUETools' own CDImageLayout, whose MusicBrainzId for them equals
// the documented disc ID I5l9cCSFccLKFEKS.7wqSZAorPU-.
const DOC_TOC_QUERY = "1+12+267257+150+22767+41887+58317+72102+91375+104652+115380+132165+143932+159870+174597";
function msf(sectors: number): string {
  const f = sectors % 75;
  const total = (sectors - f) / 75;
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}:${String(f).padStart(2, "0")}`;
}
const DOC_OFFSETS = [150, 22767, 41887, 58317, 72102, 91375, 104652, 115380, 132165, 143932, 159870, 174597];
const docToc = (): Pick<TocDto, "tracks"> => ({
  tracks: DOC_OFFSETS.map((o, i) => {
    const next = i + 1 < DOC_OFFSETS.length ? DOC_OFFSETS[i + 1] : 267257;
    return { number: i + 1, startMsf: msf(o - 150), lengthMsf: msf(next - o), seconds: (next - o) / 75, isAudio: true, preEmphasis: false };
  }),
});

// ---------------------------------------------------------------- edit: nombres de archivo y números

test("parseFileName entiende las tres formas pedidas y otras comunes", () => {
  eq(parseFileName("01. Título.flac"), { number: 1, title: "Título", loose: false });
  eq(parseFileName("01 - Título.flac"), { number: 1, title: "Título", loose: false });
  eq(parseFileName("01 Título.flac"), { number: 1, title: "Título", loose: true });
  eq(parseFileName("12-Otra cosa.flac"), { number: 12, title: "Otra cosa", loose: false });
  eq(parseFileName("C:\\M\\Disco\\03. Con ruta.flac")?.title, "Con ruta");
});

test("parseFileName conserva un título que empieza con cifras y rechaza lo que no es pista", () => {
  eq(parseFileName("11. 15 Minutes.flac"), { number: 11, title: "15 Minutes", loose: false });
  eq(parseFileName("The Strokes - First Impressions of Earth.flac"), null);
  eq(parseFileName("1979.flac"), null, "un número solo no tiene título");
  eq(parseFileName("00 Intro.flac"), null, "no hay pista cero");
  eq(parseFileName(""), null);
});

test("normalizeTrackNumber usa dos dígitos y rechaza basura", () => {
  eq(normalizeTrackNumber("7"), "07");
  eq(normalizeTrackNumber("07"), "07");
  eq(normalizeTrackNumber(" 12 "), "12");
  eq(normalizeTrackNumber("3/14"), "03");
  eq(normalizeTrackNumber("100"), "100");
  eq(normalizeTrackNumber("0"), null);
  eq(normalizeTrackNumber("x"), null);
  eq(normalizeTrackNumber(""), null);
  eq(normalizeTrackNumber("1.5"), null);
});

// ---------------------------------------------------------------- edit: diff

test("sin ediciones el diff está vacío y Guardar queda deshabilitado", () => {
  const edit = buildEdit(draftFromAlbum(twoTracks()), null, true);
  eq(edit.tracks, []);
  eq(editHasChanges(edit), false);
  eq(edit.writeFolderImage, false, "sin portada nueva no se crea imagen de carpeta");
  eq(edit.locked, [], "nada bloqueado");
  eq(summarizeEdit(edit), []);
});

test("un DATE con mes y día no se toca si nadie editó el año", () => {
  // La biblioteca recorta DATE=2011-03-14 a 2011: el borrador muestra 2011.
  const d = setTrackField(draftFromAlbum(twoTracks()), "C:\\M\\Disco\\01. Uno.flac", "title", "Uno bis");
  const edit = buildEdit(d, null, false);
  eq(edit.tracks, [{ path: "C:\\M\\Disco\\01. Uno.flac", set: { TITLE: "Uno bis" }, remove: [] }]);
});

test("reescribir el mismo año no cambia nada", () => {
  const d = setAlbumField(draftFromAlbum(twoTracks()), "year", "2011");
  eq(buildEdit(d, null, false).tracks, []);
});

test("solo entra el archivo que cambió y solo el campo que cambió", () => {
  const d = setTrackField(draftFromAlbum(twoTracks()), "C:\\M\\Disco\\02. Dos.flac", "artist", "Invitado");
  const edit = buildEdit(d, null, false);
  eq(edit.tracks.length, 1);
  eq(edit.tracks[0].path, "C:\\M\\Disco\\02. Dos.flac");
  eq(edit.tracks[0].set, { ARTIST: "Invitado" });
  eq(edit.tracks[0].remove, []);
  eq(editHasChanges(edit), true);
});

test("un campo vaciado va a remove", () => {
  const p = "C:\\M\\Disco\\01. Uno.flac";
  let d = setTrackField(draftFromAlbum(twoTracks()), p, "title", "   ");
  d = setTrackField(d, p, "artist", "");
  d = setTrackField(d, p, "number", "");
  const t = buildEdit(d, null, false).tracks[0];
  eq(t.set, {});
  eq(t.remove.slice().sort(), ["ARTIST", "TITLE", "TRACKNUMBER"]);
});

test("TRACKNUMBER va con dos dígitos y 1 equivale a 01", () => {
  const p = "C:\\M\\Disco\\01. Uno.flac";
  eq(buildEdit(setTrackField(draftFromAlbum(twoTracks()), p, "number", "1"), null, false).tracks, [], "mismo número, otra escritura");
  eq(buildEdit(setTrackField(draftFromAlbum(twoTracks()), p, "number", "7"), null, false).tracks[0].set, { TRACKNUMBER: "07" });
});

test("un número inválido se informa y nunca se escribe", () => {
  const p = "C:\\M\\Disco\\01. Uno.flac";
  const d = setTrackField(draftFromAlbum(twoTracks()), p, "number", "abc");
  eq(buildEdit(d, null, false).tracks, []);
  ok(validateDraft(d)[0].includes("abc"));
  eq(validateDraft(draftFromAlbum(twoTracks())), []);
});

test("validateDraft acepta año y fecha completa, rechaza otra cosa", () => {
  const base = draftFromAlbum(twoTracks());
  eq(validateDraft(setAlbumField(base, "year", "1999")), []);
  eq(validateDraft(setAlbumField(base, "year", "1999-03-14")), []);
  eq(validateDraft(setAlbumField(base, "year", "")), []);
  eq(validateDraft(setAlbumField(base, "year", "99")).length, 1);
});

test("fijar el año escribe DATE en todas las pistas y elimina YEAR", () => {
  const edit = buildEdit(setAlbumField(draftFromAlbum(twoTracks()), "year", "2012"), null, false);
  eq(edit.tracks.length, 2);
  for (const t of edit.tracks) {
    eq(t.set, { DATE: "2012" });
    eq(t.remove, ["YEAR"]);
  }
});

test("vaciar el año quita DATE y YEAR", () => {
  const t = buildEdit(setAlbumField(draftFromAlbum(twoTracks()), "year", ""), null, false).tracks[0];
  eq(t.set, {});
  eq(t.remove, ["DATE", "YEAR"]);
});

test("álbum y artista del álbum se aplican a todas las pistas", () => {
  let d = setAlbumField(draftFromAlbum(twoTracks()), "album", "Nuevo");
  d = setAlbumField(d, "albumArtist", "Otro");
  const edit = buildEdit(d, null, false);
  eq(edit.tracks.length, 2);
  for (const t of edit.tracks) eq(t.set, { ARTIST: "Otro", ALBUMARTIST: "Otro", ALBUM: "Nuevo" });
});

test("el álbum solo se escribe donde difiere, y una pista distinta queda quieta si nadie lo tocó", () => {
  const a = album([track({ path: "a.flac", album: "Disco" }), track({ path: "b.flac", album: "Otro nombre", trackNumber: 2 })]);
  eq(buildEdit(draftFromAlbum(a), null, false).tracks, [], "sin tocar, el valor distinto se respeta");
  const mixed = album([track({ path: "a.flac", year: "2011" }), track({ path: "b.flac", year: "1999", albumArtist: null, trackNumber: 2 })]);
  eq(buildEdit(draftFromAlbum(mixed), null, false).tracks, [], "tampoco el año ni un artista de álbum ausente");
  const edit = buildEdit(setAlbumField(draftFromAlbum(a), "album", "Disco"), null, false);
  eq(edit.tracks.map((t) => t.path), ["b.flac"]);
});

test("vaciar el artista del álbum quita también la variante ALBUM ARTIST", () => {
  const t = buildEdit(setAlbumField(draftFromAlbum(twoTracks()), "albumArtist", ""), null, false).tracks[0];
  ok(t.remove.includes("ALBUMARTIST"));
  ok(t.remove.includes("ALBUM ARTIST"));
});

test("el artista del álbum arrastra solo a las pistas que coincidían con el anterior", () => {
  const a = album([track({ path: "a.flac", artist: "Artista" }), track({ path: "b.flac", artist: "Invitado", trackNumber: 2 })]);
  const d = setAlbumField(draftFromAlbum(a), "albumArtist", "Nuevo");
  eq(d.tracks.map((t) => t.artist), ["Nuevo", "Invitado"]);
  const set = buildEdit(d, null, false).tracks.map((t) => t.set);
  eq(set[0], { ARTIST: "Nuevo", ALBUMARTIST: "Nuevo" });
  eq(set[1], { ALBUMARTIST: "Nuevo" });
});

test("cambiar otro campo del álbum no arrastra a los artistas", () => {
  const d = setAlbumField(draftFromAlbum(twoTracks()), "album", "Artista");
  eq(d.tracks.map((t) => t.artist), ["Artista", "Artista"]);
  eq(d.albumArtist, "Artista");
});

test("una portada nueva incluye todas las pistas aunque sus etiquetas no cambien", () => {
  const edit = buildEdit(draftFromAlbum(twoTracks()), { kind: "staged" }, true);
  eq(edit.tracks.map((t) => [t.set, t.remove]), [[{}, []], [{}, []]]);
  eq(edit.cover, { kind: "staged" });
  eq(edit.writeFolderImage, true);
  eq(editHasChanges(edit), true);
  eq(buildEdit(draftFromAlbum(twoTracks()), { kind: "file", path: "C:\\c.jpg" }, false).writeFolderImage, false);
});

test("una pista bloqueada no se escribe ni recibe propuestas", () => {
  const p = "C:\\M\\Disco\\01. Uno.flac";
  let d = setLockedPaths(draftFromAlbum(twoTracks()), [p]);
  d = setTrackField(d, p, "title", "No");
  eq(d.tracks[0].title, "Uno");
  d = setAlbumField(d, "album", "Nuevo");
  eq(buildEdit(d, { kind: "staged" }, false).tracks.map((t) => t.path), ["C:\\M\\Disco\\02. Dos.flac"]);
  eq(proposeFromFileNames(d).draft.tracks[0].number, "01");
  eq(setLockedPaths(d, [p]), d, "sin cambios devuelve el mismo objeto");
  eq(setLockedPaths(d, []).tracks[0].locked, false);
});

test("summarizeEdit dice qué cambia y en cuántos archivos", () => {
  let d = setAlbumField(draftFromAlbum(twoTracks()), "album", "Nuevo");
  d = setTrackField(d, "C:\\M\\Disco\\01. Uno.flac", "title", "");
  const lines = summarizeEdit(buildEdit(d, { kind: "staged" }, true));
  ok(lines.includes('Álbum: "Nuevo" en 2 archivos'), lines.join(" | "));
  ok(lines.includes("Título: se quita de 1 archivo"), lines.join(" | "));
  ok(lines.includes("Portada nueva en 2 archivos"), lines.join(" | "));
  ok(lines.includes("Crea la imagen de carpeta si no existe ninguna"), lines.join(" | "));
  ok(lines.includes("En total se reescriben 2 archivos; el audio no se toca."), lines.join(" | "));
  const titles = summarizeEdit(buildEdit(setTrackField(setTrackField(draftFromAlbum(twoTracks()), "C:\\M\\Disco\\01. Uno.flac", "title", "A"), "C:\\M\\Disco\\02. Dos.flac", "title", "B"), null, false));
  ok(titles.includes("Título: cambia en 2 archivos"), titles.join(" | "));
});

// ---------------------------------------------------------------- edit: propuestas

test("proposeFromFileNames completa número y título sin guardar", () => {
  const { draft, matched } = proposeFromFileNames(draftFromAlbum(strokesAlbum()));
  eq(matched, 11, "la imagen no tiene número en el nombre");
  eq(draft.tracks[0].number, "01");
  eq(draft.tracks[0].title, "You Only Live Once");
  eq(draft.tracks[10].title, "15 Minutes");
  eq(draft.tracks[11].number, "");
});

test("proposeFromFileNames no confunde un título numérico con un número de pista", () => {
  const a = album([track({ path: "99 Luftballons.flac", trackNumber: null, title: "99 Luftballons" }), track({ path: "02 Dos.flac", trackNumber: null, title: "02 Dos" })]);
  const r = proposeFromFileNames(draftFromAlbum(a));
  eq(r.matched, 1);
  const byPath = new Map(r.draft.tracks.map((t) => [t.path, t]));
  eq(byPath.get("99 Luftballons.flac")?.title, "99 Luftballons");
  eq(byPath.get("02 Dos.flac")?.number, "02");
});

test("applyInfo empareja por número etiquetado antes que por nombre", () => {
  const a = album([track({ path: "07. Nombre engañoso.flac", title: "x", trackNumber: 2 }), track({ path: "02. Otro.flac", title: "y", trackNumber: 7 })]);
  const r = applyInfo(draftFromAlbum(a), { tracks: [{ number: 2, title: "Dos", artist: "A" }, { number: 7, title: "Siete", artist: "B" }] });
  const byPath = new Map(r.draft.tracks.map((t) => [t.path, t]));
  eq(byPath.get("07. Nombre engañoso.flac")?.title, "Dos");
  eq(byPath.get("02. Otro.flac")?.title, "Siete");
  eq(r.matched, 2);
  eq(r.unmatched, []);
});

test("applyInfo sin número usa el archivo nombrado por el cue, el nombre y el título", () => {
  const a = album([
    track({ path: "pista suelta.flac", title: "pista suelta", trackNumber: null }),
    track({ path: "04 - Cuatro.flac", title: "04 - Cuatro", trackNumber: null }),
    track({ path: "Canción Ñandú!.flac", title: "x", trackNumber: null }),
  ]);
  const r = applyInfo(draftFromAlbum(a), {
    tracks: [
      { number: 1, title: "Uno", artist: "", fileName: "PISTA SUELTA.flac" },
      { number: 4, title: "Cuatro real", artist: "" },
      { number: 9, title: "cancion nandu", artist: "" },
      { number: 10, title: "Sin archivo", artist: "" },
    ],
  });
  const byPath = new Map(r.draft.tracks.map((t) => [t.path, t]));
  eq(byPath.get("pista suelta.flac")?.number, "01");
  eq(byPath.get("04 - Cuatro.flac")?.title, "Cuatro real");
  eq(byPath.get("Canción Ñandú!.flac")?.number, "09");
  eq(r.matched, 3);
  eq(r.unmatched.map((t) => t.number), [10]);
});

test("applyInfo no asigna la misma pista a dos archivos ni pisa con vacíos", () => {
  const a = album([track({ path: "a.flac", title: "A", artist: "Viejo", trackNumber: 1 }), track({ path: "b.flac", title: "B", trackNumber: 1 })]);
  const r = applyInfo(draftFromAlbum(a), { albumArtist: "  ", album: "", tracks: [{ number: 1, title: "Nuevo", artist: "" }] });
  eq(r.matched, 1);
  eq(r.draft.tracks.filter((t) => t.title === "Nuevo").length, 1);
  eq(r.draft.tracks[0].artist, "Viejo", "un artista vacío no borra");
  eq(r.draft.touched.album, false, "un valor vacío no cuenta como edición");
  eq(r.draft.touched.albumArtist, false);
});

test("rebaseDraft conserva lo no escrito y adopta lo que llegó al disco", () => {
  const p1 = "C:\\M\\Disco\\01. Uno.flac";
  const p2 = "C:\\M\\Disco\\02. Dos.flac";
  let d = setTrackField(setTrackField(draftFromAlbum(twoTracks()), p1, "title", "Uno bis"), p2, "title", "Dos bis");
  d = setAlbumField(d, "album", "Nuevo");
  // El guardado escribió p1 y falló p2.
  const after = album([track({ path: p1, title: "Uno bis", album: "Nuevo", trackNumber: 1 }), track({ path: p2, title: "Dos", trackNumber: 2 })], { title: "Nuevo" });
  const edit = buildEdit(rebaseDraft(d, after), null, false);
  eq(edit.tracks, [{ path: p2, set: { TITLE: "Dos bis", ALBUM: "Nuevo" }, remove: [] }]);
});

test("rebaseDraft olvida archivos que ya no están y conserva el bloqueo", () => {
  const p1 = "C:\\M\\Disco\\01. Uno.flac";
  const p2 = "C:\\M\\Disco\\02. Dos.flac";
  const d = setLockedPaths(draftFromAlbum(twoTracks()), [p2]);
  const r = rebaseDraft(d, album([track({ path: p1, title: "Uno" }), track({ path: p2, title: "Dos", trackNumber: 2 }), track({ path: "n.flac", title: "N", trackNumber: 3 })]));
  eq(r.tracks.map((t) => t.locked), [false, true, false]);
  const r2 = rebaseDraft(d, album([track({ path: p1, title: "Uno" })]));
  eq(r2.tracks.length, 1);
  eq(r2.album, "Disco", "un campo sin tocar se refresca del índice");
  const r3 = rebaseDraft(draftFromAlbum(twoTracks()), album([track({ path: p1, title: "Uno nuevo", artist: "Otro" })], { title: "Otro disco" }));
  eq(r3.tracks[0].title, "Uno nuevo", "lo que nadie editó adopta el valor del disco");
  eq(r3.tracks[0].artist, "Otro");
  eq(r3.album, "Otro disco");
});

test("rebaseDraft con un guardado que falló por completo no pierde lo escrito", () => {
  const p1 = "C:\\M\\Disco\\01. Uno.flac";
  let d = setAlbumField(draftFromAlbum(twoTracks()), "album", "Nuevo");
  d = setAlbumField(d, "year", "2020");
  d = setAlbumField(d, "albumArtist", "Otro");
  d = setTrackField(d, p1, "number", "9");
  d = setTrackField(d, p1, "artist", "Invitado");
  const r = rebaseDraft(d, twoTracks());
  eq([r.album, r.year, r.albumArtist], ["Nuevo", "2020", "Otro"]);
  eq(r.tracks[0].number, "9");
  eq(r.tracks[0].artist, "Invitado");
});

test("addTrackTags usa el cue, las decisiones del usuario y nunca los valores de relleno", () => {
  const sheet = parseCue(STROKES_CUE);
  const d = draftFromAlbum(strokesAlbum());
  eq(addTrackTags(d, { number: 12, title: "Ize of the World", artist: "The Strokes" }, sheet), { TRACKNUMBER: "12", TITLE: "Ize of the World", ARTIST: "The Strokes", ALBUMARTIST: "The Strokes", ALBUM: "First Impressions of Earth", DATE: "2005" });
  const edited = setAlbumField(d, "album", "Mi nombre");
  eq(addTrackTags(edited, { number: 12, title: "x", artist: "" }, sheet).ALBUM, "Mi nombre");
  const none = addTrackTags(d, { number: 3, title: "x", artist: "" }, { performer: "", title: "", date: "" });
  ok(!("ALBUMARTIST" in none), "sin datos no se escribe el relleno Artista desconocido");
  ok(!("ALBUM" in none), "ni el nombre de la carpeta");
  eq(addTrackTags(draftFromAlbum(twoTracks()), { number: 3, title: "x", artist: "" }, null).ALBUM, "Disco", "sin cue vale lo que muestra el borrador");
  ok(!("ALBUMARTIST" in addTrackTags(d, { number: 3, title: "x", artist: "" }, null)), "Artista desconocido nunca se escribe");
});

test("durationsByNumber sitúa cada duración en su posición y deja huecos", () => {
  const a = album([track({ path: "a.flac", trackNumber: 1, durationSeconds: 10 }), track({ path: "03. c.flac", trackNumber: null, durationSeconds: 30 })]);
  eq(durationsByNumber(draftFromAlbum(a)), [10, null, 30]);
  eq(durationsByNumber(setLockedPaths(draftFromAlbum(a), ["a.flac"])), [null, null, 30]);
});

test("searchDefaults prefiere el cue y limpia los rellenos de la biblioteca", () => {
  const d = draftFromAlbum(strokesAlbum());
  eq(searchDefaults(d, null), { artist: "", album: "First Impressions of Earth" });
  eq(searchDefaults(d, { performer: "The Strokes", title: "FIoE" }), { artist: "The Strokes", album: "FIoE" });
  eq(searchDefaults(draftFromAlbum(twoTracks()), null), { artist: "Artista", album: "Disco" });
  eq(baseName("C:\\a/b\\c.flac"), "c.flac");
});

// ---------------------------------------------------------------- cue

test("parseCue lee el cue real de The Strokes con BOM y CRLF", () => {
  const s = parseCue(STROKES_CUE);
  eq(s.performer, "The Strokes", "el BOM no se come la primera línea ni el rendimiento global");
  eq(s.title, "First Impressions of Earth");
  eq(s.date, "2005");
  eq(s.files, ["The Strokes - First Impressions of Earth.flac"]);
  eq(s.tracks.length, 14);
  eq(s.tracks[11].title, "Ize of the World");
  eq(s.tracks[11].performer, "The Strokes");
  near(s.tracks[11].index01!, 41 * 60 + 33 + 7 / 75, 1e-6);
});

test("parseCue no confunde PERFORMER y TITLE de pista con los globales", () => {
  const s = parseCue('PERFORMER "Global"\nTITLE "Disco"\nFILE "a.flac" WAVE\nTRACK 01 AUDIO\nTITLE "Uno"\nPERFORMER "Invitado"\nINDEX 01 00:00:00\nTRACK 02 AUDIO\nTITLE "Dos"\nINDEX 00 03:00:00\nINDEX 01 03:02:00\n');
  eq(s.title, "Disco");
  eq(s.performer, "Global");
  eq(s.tracks[0].performer, "Invitado");
  eq(s.tracks[1].performer, "Global", "sin PERFORMER propio hereda el global");
  eq(s.tracks[1].index00, 180);
  eq(s.tracks[1].index01, 182);
});

test("parseCue tolera comillas ausentes, minúsculas, CR solo, sangría y varios FILE", () => {
  const s = parseCue("performer Sin Comillas\rtitle \"Abierta\rREM DATE \"1999\"\rfile pista uno.flac wave\r\ttrack 1 audio\r\ttitle Uno sin\r\tindex 1 0:00:00\rFILE \"C:\\ruta\\dos.flac\" WAVE\rTRACK 02 AUDIO\rINDEX 01 00:00:00\r");
  eq(s.performer, "Sin Comillas");
  eq(s.title, "Abierta");
  eq(s.date, "1999");
  eq(s.files, ["pista uno.flac", "dos.flac"]);
  eq(s.tracks.map((t) => t.file), ["pista uno.flac", "dos.flac"]);
  eq(s.tracks[0].title, "Uno sin");
  eq(s.tracks[0].index01, 0);
});

test("parseCue quita también un BOM mal decodificado", () => {
  eq(parseCue('ï»¿PERFORMER "X"\n').performer, "X");
});

test("parseCue nunca lanza con entradas basura", () => {
  const empty = { performer: "", title: "", date: "", files: [], tracks: [] };
  eq(parseCue(""), empty);
  eq(parseCue(null), empty);
  eq(parseCue(42), empty);
  eq(parseCue("\uFEFF"), empty);
  const s = parseCue('TRACK\nTRACK x AUDIO\nTITLE "De nadie"\nINDEX\nINDEX 01\nINDEX 01 xx:yy:zz\nREM\nFILE\nTRACK 03 AUDIO\nINDEX 01 00:61:00\nINDEX 01 00:00:75\n');
  eq(s.title, "", "el título de una pista ilegible no pasa a ser el del disco");
  eq(s.tracks.length, 1);
  eq(s.tracks[0].index01, null, "un tiempo imposible se ignora");
  eq(s.files, []);
});

test("REM DATE de una pista no pisa el del disco", () => {
  eq(parseCue('REM DATE 2005\nTRACK 01 AUDIO\nREM DATE 1980\n').date, "2005");
});

test("msfToSeconds usa 75 cuadros y admite más de 99 minutos", () => {
  eq(msfToSeconds("00:00:75"), null);
  eq(msfToSeconds("00:60:00"), null);
  eq(msfToSeconds("100:00:00"), 6000);
  near(msfToSeconds("46:02:20")!, 2762.2667, 0.001);
  eq(msfToSeconds("basura"), null);
});

test("cueToInfo no identifica pistas por el archivo de una imagen", () => {
  const image = cueToInfo(parseCue(STROKES_CUE));
  eq(image.albumArtist, "The Strokes");
  eq(image.album, "First Impressions of Earth");
  eq(image.year, "2005");
  eq(image.tracks[0].fileName, undefined);
  const each = cueToInfo(parseCue('FILE "a.flac" WAVE\nTRACK 01 AUDIO\nTITLE "A"\nFILE "b.flac" WAVE\nTRACK 02 AUDIO\nTITLE "B"\n'));
  eq(each.tracks.map((t) => t.fileName), ["a.flac", "b.flac"]);
});

test("el cue de The Strokes completa las 11 pistas sueltas sin tocar la imagen", () => {
  const a = strokesAlbum();
  const info = cueToInfo(parseCue(STROKES_CUE));
  const locked = setLockedPaths(draftFromAlbum(a), [STROKES_IMAGE]);
  const r = applyInfo(locked, info);
  eq(r.matched, 11);
  eq(r.unmatched.map((t) => t.number), [12, 13, 14]);
  eq(r.draft.albumArtist, "The Strokes");
  const edit = buildEdit(r.draft, null, false);
  eq(edit.tracks.length, 11);
  ok(!edit.tracks.some((t) => t.path === STROKES_IMAGE), "la imagen rota no se reescribe");
  eq(edit.tracks[11 - 1].set, { TRACKNUMBER: "11", TITLE: "15 Minutes", ARTIST: "The Strokes", ALBUMARTIST: "The Strokes", ALBUM: "First Impressions of Earth", DATE: "2005" });
  eq(edit.tracks[0].remove, ["YEAR"]);
});

// ---------------------------------------------------------------- assess

test("The Strokes: imagen truncada, faltan 12, 13 y 14", () => {
  const r = assess(strokesAlbum(), strokesInspection());
  eq(r.image?.kind, "truncated");
  if (r.image?.kind !== "truncated") return;
  eq(r.image.path, STROKES_IMAGE);
  eq(r.image.completeTracks, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  eq(r.image.partial?.number, 12);
  eq(r.image.partial?.title, "Ize of the World");
  near(r.image.partial!.seconds, 98.9, 0.1, "1:39 de la pista 12");
  near(r.image.partial!.totalSeconds!, 269.17, 0.1, "4:29 según el cue");
  eq(r.missing, [
    { number: 12, title: "Ize of the World", artist: "The Strokes" },
    { number: 13, title: "Evening Sun", artist: "The Strokes" },
    { number: 14, title: "Red Light", artist: "The Strokes" },
  ]);
  eq(r.lockedPaths, [STROKES_IMAGE]);
  eq(r.cuePath, `${STROKES_FOLDER}\\The Strokes - First Impressions of Earth.cue`);
  eq(describeTruncated(r.image), "La imagen declara 52:20, pero su audio termina en 43:12 y no tiene suma MD5: es un ripeo interrumpido. Contiene completas las pistas 1 a 11 y 1:39 de los 4:29 de la pista 12. No se puede separar sin perder audio.");
});

test("R.E.M.: un FLAC de 76:26 con MD5 válido y 21 pistas en el cue es separable", () => {
  const r = assess(remAlbum(), remInspection());
  eq(r.image?.kind, "separable");
  if (r.image?.kind !== "separable") return;
  eq(r.image.trackCount, 21);
  eq(clock(r.image.seconds), "76:26");
  eq(r.missing, [], "la imagen contiene todo");
  eq(r.lockedPaths, [], "se puede editar hasta separarla");
});

test("una imagen sin medir: el MD5 válido basta, sin MD5 no se promete nada", () => {
  eq(assess(remAlbum(), remInspection({ audioEndSeconds: null })).image?.kind, "separable");
  const r = assess(remAlbum(), remInspection({ audioEndSeconds: null, md5Unset: true }));
  eq(r.image?.kind, "unverified");
  eq(r.lockedPaths.length, 1);
  eq(r.missing, []);
});

test("MD5 en ceros pero medida consistente con el cue: separable", () => {
  eq(assess(remAlbum(), remInspection({ md5Unset: true })).image?.kind, "separable");
});

test("la tolerancia de fin: 1 s es normal, más que eso es un corte", () => {
  eq(assess(remAlbum(), remInspection({ audioEndSeconds: 4585.613 - 0.9 })).image?.kind, "separable");
  eq(assess(remAlbum(), remInspection({ audioEndSeconds: 4585.613 - 1.5 })).image?.kind, "truncated");
});

test("un fin que no alcanza la última pista es truncado aunque coincida con lo declarado", () => {
  // La pista 21 empieza en 72:17:64 (4337.85 s); 4300 s caen dentro de la 20.
  const r = assess(remAlbum(), remInspection({ declaredSeconds: 4300, audioEndSeconds: 4300 }));
  eq(r.image?.kind, "truncated");
  if (r.image?.kind !== "truncated") return;
  eq(r.image.completeTracks.length, 19);
  eq(r.image.partial?.number, 20);
  ok(describeTruncated(r.image).startsWith("El audio de la imagen termina en 71:40, antes de la última pista"));
  // Sin medir, lo declarado es lo único que hay y tampoco alcanza.
  eq(assess(remAlbum(), remInspection({ declaredSeconds: 4300, audioEndSeconds: null })).image?.kind, "truncated");
});

test("imagen truncada sin pistas sueltas: todas faltan como archivo", () => {
  const r = assess(remAlbum(), remInspection({ audioEndSeconds: 100 }));
  eq(r.image?.kind, "truncated");
  eq(r.missing.length, 21);
  if (r.image?.kind !== "truncated") return;
  eq(r.image.completeTracks, [], "100 s no cubren la pista 1 de 209 s");
  eq(r.image.partial?.number, 1);
  ok(describeTruncated(r.image).includes("No contiene ninguna pista completa"));
});

test("el corte exacto en un límite de pista no inventa una parcial", () => {
  const cue = 'FILE "i.flac" WAVE\nTRACK 01 AUDIO\nINDEX 01 00:00:00\nTRACK 02 AUDIO\nINDEX 01 01:00:00\nTRACK 03 AUDIO\nINDEX 01 02:00:00\n';
  const insp: AlbumInspection = { folder: "C:\\x", cue: { fileName: "i.cue", text: cue }, flacs: [{ path: "C:\\x\\i.flac", sizeBytes: 1, declaredSeconds: 180, audioEndSeconds: 60, md5Unset: true }] };
  const r = assess(album([], { folder: "C:\\x" }), insp);
  if (r.image?.kind !== "truncated") throw new Error("debía ser truncada");
  eq(r.image.completeTracks, [1]);
  eq(r.image.partial, null);
  ok(describeTruncated(r.image).includes("Contiene completa la pista 1."));
});

test("la última pista parcial se mide contra lo declarado", () => {
  const cue = 'FILE "i.flac" WAVE\nTRACK 01 AUDIO\nINDEX 01 00:00:00\nTRACK 02 AUDIO\nINDEX 01 01:00:00\n';
  const insp: AlbumInspection = { folder: "C:\\x", cue: { fileName: "i.cue", text: cue }, flacs: [{ path: "C:\\x\\i.flac", sizeBytes: 1, declaredSeconds: 120, audioEndSeconds: 90, md5Unset: true }] };
  const r = assess(album([], { folder: "C:\\x" }), insp);
  if (r.image?.kind !== "truncated") throw new Error("debía ser truncada");
  eq(r.image.partial, { number: 2, title: "", seconds: 30, totalSeconds: 60 });
});

test("imagen completa junto a pistas sueltas: no se ofrece separar", () => {
  const insp = strokesInspection();
  insp.flacs[insp.flacs.length - 1] = { ...insp.flacs[insp.flacs.length - 1], audioEndSeconds: 3139.96, md5Unset: false };
  const r = assess(strokesAlbum(), insp);
  eq(r.image?.kind, "redundant");
  eq(r.lockedPaths, [STROKES_IMAGE]);
  eq(r.missing.map((t) => t.number), [12, 13, 14]);
});

test("sin cue no hay diagnóstico", () => {
  const r = assess(twoTracks(), { folder: "C:\\M\\Disco", cue: null, flacs: [] });
  eq(r, { sheet: null, cuePath: null, image: null, lockedPaths: [], missing: [] });
});

test("un cue por pista: faltan solo las pistas sin archivo, sea por etiqueta, nombre o título", () => {
  const cue = 'FILE "01.flac" WAVE\nTRACK 01 AUDIO\nTITLE "Uno"\nFILE "x.flac" WAVE\nTRACK 02 AUDIO\nTITLE "Dos"\nFILE "03 - Tres.flac" WAVE\nTRACK 03 AUDIO\nTITLE "Tres"\nFILE "k.flac" WAVE\nTRACK 04 AUDIO\nTITLE "Cuatro"\nFILE "c.flac" WAVE\nTRACK 05 AUDIO\nTITLE "Cinco"\nFILE "d.flac" WAVE\nTRACK 06 AUDIO\nTITLE "Seis"\nFILE "e.flac" WAVE\nTRACK 07 AUDIO\nTITLE "Siete"\n';
  const flac = (name: string) => ({ path: `C:\\x\\${name}`, sizeBytes: 1, declaredSeconds: 100, audioEndSeconds: 100, md5Unset: false });
  const a = album([track({ path: "C:\\X\\a.flac", title: "Sin relación", trackNumber: 1 })], { folder: "C:\\x" });
  const r = assess(a, { folder: "C:\\x", cue: { fileName: "d.cue", text: cue }, flacs: [flac("a.flac"), flac("x.flac"), flac("03 - Tres.flac"), flac("Cuatro.flac"), flac("05 - Otro nombre.flac")] });
  eq(r.image, null, "ningún FILE tiene varias pistas");
  eq(r.missing.map((t) => t.number), [6, 7]);
});

test("el cue que nombra un .wav encuentra su .flac", () => {
  const cue = 'FILE "imagen.wav" WAVE\nTRACK 01 AUDIO\nINDEX 01 00:00:00\nTRACK 02 AUDIO\nINDEX 01 01:00:00\n';
  const r = assess(album([], { folder: "C:\\x" }), { folder: "C:\\x", cue: { fileName: "i.cue", text: cue }, flacs: [{ path: "C:\\x\\Imagen.flac", sizeBytes: 1, declaredSeconds: 120, audioEndSeconds: 120, md5Unset: false }] });
  eq(r.image?.kind, "separable");
});

test("clock redondea al segundo más cercano", () => {
  eq(clock(3139.96), "52:20");
  eq(clock(0), "0:00");
  eq(clock(-4), "0:00");
  eq(clock(59.6), "1:00");
});

// ---------------------------------------------------------------- musicbrainz: consultas

test("escapeLucene escapa todos los caracteres especiales", () => {
  eq(escapeLucene("AC/DC"), "AC\\/DC");
  eq(escapeLucene('a+b-c!d(e)f{g}h[i]j^k"l~m*n?o:p\\q&r|s'), 'a\\+b\\-c\\!d\\(e\\)f\\{g\\}h\\[i\\]j\\^k\\"l\\~m\\*n\\?o\\:p\\\\q\\&r\\|s');
  eq(escapeLucene("Os Mutantes"), "Os Mutantes");
});

test("buildSearchUrl arma frases por campo y codifica la consulta", () => {
  const url = new URL(buildSearchUrl("Os Mutantes", "Everything Is Possible!")!);
  eq(url.origin + url.pathname, "https://musicbrainz.org/ws/2/release");
  eq(url.searchParams.get("query"), 'release:"Everything Is Possible\\!" AND artist:"Os Mutantes"');
  eq(url.searchParams.get("fmt"), "json");
  eq(url.searchParams.get("limit"), "15");
  eq(new URL(buildSearchUrl("", "Disco")!).searchParams.get("query"), 'release:"Disco"');
  eq(new URL(buildSearchUrl("A", "  ")!).searchParams.get("query"), 'artist:"A"');
  eq(new URL(buildSearchUrl("A", "B", true)!).searchParams.get("query"), "release:(B) AND artist:(A)");
  eq(buildSearchUrl(" ", ""), null);
  const raw = buildSearchUrl("Simon & Garfunkel", "Bridge")!;
  ok(!/[ "]/.test(raw), "ni espacios ni comillas en la URL: " + raw);
  eq(new URL(raw).searchParams.get("fmt"), "json", "un & del usuario no parte la consulta");
});

test("una comilla del usuario no rompe la frase ni inyecta campos", () => {
  const q = new URL(buildSearchUrl("", 'x" OR artist:"y')!).searchParams.get("query");
  eq(q, 'release:"x\\" OR artist\\:\\"y"');
});

test("buildReleaseUrl pide grabaciones y créditos y valida el identificador", () => {
  eq(buildReleaseUrl(MUTANTES_ID), `https://musicbrainz.org/ws/2/release/${MUTANTES_ID}?inc=recordings+artist-credits&fmt=json`);
  let threw = false;
  try {
    buildReleaseUrl("../../admin");
  } catch {
    threw = true;
  }
  ok(threw);
  eq(isMbid(MUTANTES_ID), true);
  eq(isMbid("x"), false);
  eq(isMbid(null), false);
});

test("tocQuery reproduce el ejemplo de la documentación desde un TocDto", () => {
  eq(tocQuery(docToc()), DOC_TOC_QUERY);
  eq(buildTocUrl(DOC_TOC_QUERY), `https://musicbrainz.org/ws/2/discid/-?toc=${DOC_TOC_QUERY}&inc=recordings+artist-credits&cdstubs=no&fmt=json`);
});

test("tocQuery ignora la pista de datos de un CD Extra y rechaza lo ilegible", () => {
  const toc = docToc();
  const withData = { tracks: [...toc.tracks, { number: 13, startMsf: "60:00:00", lengthMsf: "01:00:00", seconds: 60, isAudio: false, preEmphasis: false }] };
  eq(tocQuery(withData), DOC_TOC_QUERY);
  const leading = { tracks: [{ ...toc.tracks[0], number: 1, isAudio: false }, { ...toc.tracks[1], number: 2 }] };
  eq(tocQuery(leading), `2+2+${22767 + 19120}+22767`);
  eq(tocQuery({ tracks: [] }), null);
  eq(tocQuery({ tracks: [{ ...toc.tracks[0], startMsf: "x" }] }), null);
  eq(tocQuery({ tracks: [{ ...toc.tracks[0], lengthMsf: "x" }] }), null);
});

test("coverUrl apunta a Cover Art Archive con el tamaño pedido", () => {
  eq(coverUrl(MUTANTES_ID, 250), `https://coverartarchive.org/release/${MUTANTES_ID}/front-250`);
  eq(coverUrl(MUTANTES_ID, 1200), `https://coverartarchive.org/release/${MUTANTES_ID}/front-1200`);
});

// ---------------------------------------------------------------- musicbrainz: respuestas

test("mapRelease interpreta la respuesta real de Os Mutantes", () => {
  const c = mapRelease(mutantesDetail())!;
  eq(c.id, MUTANTES_ID);
  eq(c.title, "Everything Is Possible! The Best of Os Mutantes");
  eq(c.artist, "Os Mutantes");
  eq(c.year, "1999");
  eq(c.country, "US");
  eq(c.barcode, "093624725121");
  eq(c.hasFront, true);
  eq(c.trackCount, 14);
  eq(c.media.length, 1);
  eq(c.media[0].tracks.length, 14);
  eq(c.media[0].tracks[0], { number: 1, title: "Ando meio desligado", artist: "Os Mutantes", seconds: 183.266 });
  eq(c.media[0].tracks[13].title, "Baby (1968)");
});

test("mapRelease interpreta un resultado de búsqueda, sin pistas ni dato de portada", () => {
  const c = mapRelease(mutantesSearchHit())!;
  eq(c.hasFront, null);
  eq(c.trackCount, 14);
  eq(c.searchScore, 100);
  eq(c.media[0].tracks, []);
  eq(c.media[0].trackCount, 14);
  eq(c.media[0].format, "CD");
});

test("mapRelease tolera campos ausentes, respuestas raras y credita con la frase de unión", () => {
  eq(mapRelease(null), null);
  eq(mapRelease({}), null);
  eq(mapRelease({ id: "no-es-un-mbid" }), null);
  const c = mapRelease({ id: MUTANTES_ID, "release-events": [{ date: "2001-05-02", area: { "iso-3166-1-codes": ["BR"] } }], media: [{ tracks: [{ number: "A2" }, { recording: { title: "De grabación", length: 5000, "artist-credit": [{ name: "Otro" }] } }, { position: 7, title: "x", length: 0 }] }] })!;
  eq(c.title, "");
  eq(c.year, "2001", "la fecha sale del evento si falta en la raíz");
  eq(c.country, "BR");
  eq(c.hasFront, null);
  eq(c.media[0].position, 1);
  eq(c.media[0].trackCount, 3);
  eq(c.media[0].tracks.map((t) => t.number), [1, 2, 7], "sin posición usa number o el orden");
  eq(c.media[0].tracks[1].title, "De grabación");
  eq(c.media[0].tracks[1].artist, "Otro");
  eq(c.media[0].tracks[1].seconds, 5);
  eq(c.media[0].tracks[2].seconds, null, "duración 0 es desconocida");
  eq(creditName([{ name: "A", joinphrase: " feat. " }, { artist: { name: "B" } }]), "A feat. B");
  eq(creditName(undefined), "");
  eq(mapRelease({ id: MUTANTES_ID, "cover-art-archive": { front: false } })!.hasFront, false);
  eq(mapRelease({ id: MUTANTES_ID, "label-info": [{ label: { name: "Luaka Bop" } }] })!.label, "Luaka Bop");
});

test("mapReleaseList quita duplicados y descarta lo inválido", () => {
  eq(mapReleaseList({ releases: [mutantesSearchHit(), mutantesSearchHit(), { id: "x" }, null] }).length, 1);
  eq(mapReleaseList({}), []);
  eq(mapReleaseList(null), []);
  eq(mapReleaseList({ releases: "x" }), []);
});

function medium(position: number, seconds: number[], over: Partial<MbMedium> = {}): MbMedium {
  return { position, format: "CD", title: "", trackCount: seconds.length, tracks: seconds.map((s, i) => ({ number: i + 1, title: `T${position}.${i + 1}`, artist: "", seconds: s })), ...over };
}

function candidate(id: string, media: MbMedium[], over: Partial<MbCandidate> = {}): MbCandidate {
  return { id, title: id, artist: "A", date: "", year: "", country: "", barcode: "", label: "", hasFront: null, trackCount: 0, searchScore: 0, media, ...over };
}

test("scoreMedium premia el conteo y las duraciones por posición", () => {
  const m = medium(1, [100, 200, 300]);
  eq(scoreMedium(m, 3, [100, 200, 300]), 1);
  near(scoreMedium(m, 3, [100, 200, 301.9]), 1, 1e-9, "hasta 2 s de diferencia es coincidencia plena");
  eq(scoreMedium(m, 3, [400, 500, 600]), 0.5, "duraciones lejanas solo conservan el conteo");
  eq(scoreMedium(m, 3, [150, 250, 350]), 0.5, "desde 30 s la pista no suma nada ni resta");
  near(scoreMedium(m, 6, [100, 200, 300]), 0.75, 1e-9, "la mitad de las pistas puntúa la mitad en conteo");
  near(scoreMedium(m, 3, [116]) , 0.5 + 0.5 * (1 - 14 / 28), 1e-9, "disminuye de forma lineal entre 2 y 30 s");
  eq(scoreMedium(medium(1, []), 3, [100]), 0, "sin pistas ni conteo");
  eq(scoreMedium(medium(1, [], { trackCount: 3 }), 3, [100]), 0.5, "un resultado de búsqueda no llega a superar una coincidencia comprobada");
});

test("scoreMedium compara por número: una pista faltante no desplaza las demás", () => {
  const m = medium(1, [100, 200, 300, 400]);
  eq(scoreMedium(m, 4, [100, null, 300, 400]), 1);
  eq(scoreMedium({ ...m, tracks: m.tracks.map((t) => ({ ...t, seconds: null })) }, 4, [100]), 0.5, "sin duración no se compara");
});

test("pickMedium elige el disco por número de pistas y desempata por duraciones", () => {
  const set = candidate("s", [medium(1, [10, 20]), medium(2, [10, 20, 30]), medium(3, [100, 200, 300])]);
  eq(pickMedium(set, 2, [])?.position, 1);
  eq(pickMedium(set, 3, [100, 200, 300])?.position, 3, "mismo conteo, gana la duración");
  eq(pickMedium(set, 3, [])?.position, 2, "sin duraciones, el primero con ese conteo");
  eq(pickMedium(candidate("e", []), 3, []), null);
});

test("rankCandidates ordena por coincidencia, relevancia y portada, sin mutar la entrada", () => {
  const bad = candidate("bad", [medium(1, [999, 999])], { searchScore: 100 });
  const good = candidate("good", [medium(1, [100, 200])], { searchScore: 50 });
  const list = [bad, good];
  eq(rankCandidates(list, 2, [100, 200]).map((c) => c.id), ["good", "bad"]);
  eq(list.map((c) => c.id), ["bad", "good"]);
  const a = candidate("a", [medium(1, [], { trackCount: 2 })], { searchScore: 80 });
  const b = candidate("b", [medium(1, [], { trackCount: 2 })], { searchScore: 90 });
  eq(rankCandidates([a, b], 2, []).map((c) => c.id), ["b", "a"]);
  const noCover = candidate("n", [medium(1, [], { trackCount: 2 })], { hasFront: false });
  const cover = candidate("c", [medium(1, [], { trackCount: 2 })], { hasFront: true });
  eq(rankCandidates([noCover, cover], 2, []).map((c) => c.id), ["c", "n"]);
  eq(candidateScore(candidate("e", []), 2, []), 0);
});

test("mediumToInfo propone título, artista, año y las pistas", () => {
  const c = mapRelease(mutantesDetail())!;
  const info = mediumToInfo(c, c.media[0]);
  eq(info.album, c.title);
  eq(info.albumArtist, "Os Mutantes");
  eq(info.year, "1999");
  eq(info.tracks[1], { number: 2, title: "Ave, Lúcifer", artist: "Os Mutantes" });
});

test("toReleaseDto solo acepta un disco con exactamente las pistas del CD", () => {
  const c = mapRelease(mutantesDetail())!;
  const dto = toReleaseDto(c, 14, [])!;
  eq(dto.source, "musicbrainz");
  eq(dto.id, MUTANTES_ID);
  eq(dto.artist, "Os Mutantes");
  eq(dto.album, c.title);
  eq(dto.year, "1999");
  eq(dto.releaseDate, "1999");
  eq(dto.country, "US");
  eq(dto.tracks.length, 14);
  eq(dto.tracks[0], { title: "Ando meio desligado", artist: "Os Mutantes" });
  eq(dto.coverUrl, `https://coverartarchive.org/release/${MUTANTES_ID}/front-1200`);
  eq(dto.coverThumbUrl, `https://coverartarchive.org/release/${MUTANTES_ID}/front-250`);
  eq(dto.discNumber, undefined, "un solo disco no se numera");
  eq(toReleaseDto(c, 13, []), null);
  eq(toReleaseDto(mapRelease(mutantesSearchHit())!, 14, []), null, "un resultado sin pistas no alcanza");
});

test("toReleaseDto numera el disco elegido y omite la portada que no existe", () => {
  const set = candidate("s", [medium(1, [10, 20]), medium(2, [100, 200])], { hasFront: false });
  const dto = toReleaseDto(set, 2, [100, 200])!;
  eq(dto.discNumber, "2");
  eq(dto.totalDiscs, "2");
  eq(dto.tracks[0].title, "T2.1");
  eq(dto.coverUrl, undefined);
  eq(dto.coverThumbUrl, undefined);
  eq(toReleaseDto({ ...set, hasFront: null, media: [{ ...set.media[0], tracks: [{ number: 1, title: "x", artist: "", seconds: 1 }, { number: 2, title: "y", artist: "", seconds: 1 }] }] }, 2, [])?.tracks[0].artist, "A", "pista sin artista hereda el del lanzamiento");
});

test("sniffImage reconoce JPEG y PNG por su firma, no por la extensión", () => {
  const buf = (...b: number[]) => new Uint8Array(b).buffer;
  eq(sniffImage(buf(0xff, 0xd8, 0xff, 0xe0)), "image/jpeg");
  eq(sniffImage(buf(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0)), "image/png");
  eq(sniffImage(buf(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0b)), null);
  eq(sniffImage(buf(0x3c, 0x68, 0x74, 0x6d)), null, "una página de error HTML");
  eq(sniffImage(buf(0xff, 0xd8)), null);
  eq(sniffImage(buf(0xff, 0xd8, 0x00, 0xe0)), null, "los tres bytes cuentan");
  eq(sniffImage(buf()), null);
});

// ---------------------------------------------------------------- musicbrainz: cliente

interface FakeAnswer {
  status?: number;
  json?: unknown;
  bytes?: ArrayBuffer;
  headers?: Record<string, string>;
}

function fakeClient(answers: FakeAnswer[]) {
  const calls: Array<{ url: string; at: number }> = [];
  const sleeps: number[] = [];
  let time = 1000;
  let inFlight = 0;
  let maxInFlight = 0;
  const clock: MbClock = {
    now: () => time,
    sleep: async (ms) => {
      sleeps.push(ms);
      time += ms;
    },
  };
  const http: MbHttp = {
    get: async (url) => {
      calls.push({ url, at: time });
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await Promise.resolve();
      inFlight--;
      const a = answers.shift() ?? {};
      const res: MbResponse = {
        status: a.status ?? 200,
        headers: { get: (name) => a.headers?.[name] ?? null },
        json: async () => a.json ?? {},
        arrayBuffer: async () => a.bytes ?? new ArrayBuffer(0),
      };
      return res;
    },
  };
  return { client: createMusicBrainzClient(http, clock), calls, sleeps, maxInFlight: () => maxInFlight };
}

test("nextAllowedAt impone el segundo entre peticiones", () => {
  eq(nextAllowedAt(null, 500), 500);
  eq(nextAllowedAt(1000, 1200), 1000 + MIN_GAP_MS);
  eq(nextAllowedAt(1000, 5000), 5000);
  eq(MIN_GAP_MS, 1000);
});

test("el cliente serializa y separa las peticiones al menos un segundo", async () => {
  const f = fakeClient([{ json: { releases: [mutantesSearchHit()] } }, { json: mutantesDetail() }, { json: { releases: [] } }]);
  const [a, b, c] = await Promise.all([f.client.search("Os Mutantes", "Everything"), f.client.release(MUTANTES_ID), f.client.byToc(DOC_TOC_QUERY)]);
  eq(a.length, 1);
  eq(b.media[0].tracks.length, 14);
  eq(c, []);
  eq(f.calls.length, 3);
  eq(f.maxInFlight(), 1, "nunca dos a la vez");
  ok(f.calls[1].at - f.calls[0].at >= MIN_GAP_MS, "segunda a tiempo");
  ok(f.calls[2].at - f.calls[1].at >= MIN_GAP_MS, "tercera a tiempo");
  ok(f.calls[2].url.includes("/discid/-?toc="));
});

test("una petición fallida no atasca la cola", async () => {
  const f = fakeClient([{ status: 500 }, { json: mutantesDetail() }]);
  const first = f.client.release(MUTANTES_ID);
  const second = f.client.release(MUTANTES_ID);
  await rejects(first, /respondió 500/);
  eq((await second).id, MUTANTES_ID);
});

test("un servidor ocupado se reintenta respetando Retry-After y luego se informa", async () => {
  const retry = fakeClient([{ status: 503, headers: { "retry-after": "5" } }, { json: mutantesDetail() }]);
  eq((await retry.client.release(MUTANTES_ID)).id, MUTANTES_ID);
  eq(retry.calls.length, 2);
  ok(retry.sleeps.includes(5000), "espera lo pedido: " + retry.sleeps.join(","));
  const fallback = fakeClient([{ status: 429 }, { json: mutantesDetail() }]);
  await fallback.client.release(MUTANTES_ID);
  ok(fallback.sleeps.includes(2000), "sin cabecera usa la espera por defecto: " + fallback.sleeps.join(","));
  const busy = fakeClient([{ status: 503 }, { status: 503 }, { status: 503 }, { json: mutantesDetail() }]);
  await rejects(busy.client.release(MUTANTES_ID), /ocupado/);
  eq(busy.calls.length, 3, "dos reintentos y se rinde");
});

test("search intenta frases exactas y luego términos sueltos; sin consulta no sale nada", async () => {
  const f = fakeClient([{ json: { releases: [] } }, { json: { releases: [mutantesSearchHit()] } }]);
  eq((await f.client.search("Os Mutantes", "Possible")).length, 1);
  eq(f.calls.length, 2);
  ok(decodeURIComponent(f.calls[0].url).includes('release:"Possible"'));
  ok(decodeURIComponent(f.calls[1].url).includes("release:(Possible)"));
  const direct = fakeClient([{ json: { releases: [mutantesSearchHit()] } }]);
  await direct.client.search("A", "B");
  eq(direct.calls.length, 1, "con resultados no hay segunda consulta");
  const none = fakeClient([]);
  eq(await none.client.search(" ", ""), []);
  eq(none.calls.length, 0, "nada sale del PC sin términos");
});

test("byToc trata 404 y 400 como sin resultados, pero 500 es un error", async () => {
  eq(await fakeClient([{ status: 404 }]).client.byToc(DOC_TOC_QUERY), []);
  eq(await fakeClient([{ status: 400 }]).client.byToc(DOC_TOC_QUERY), []);
  await rejects(fakeClient([{ status: 500 }]).client.byToc(DOC_TOC_QUERY), /500/);
});

test("release rechaza identificadores malos y respuestas vacías", async () => {
  await rejects(fakeClient([]).client.release("nope"), /inválido/);
  await rejects(fakeClient([{ json: { error: "x" } }]).client.release(MUTANTES_ID), /sin datos/);
  await rejects(fakeClient([{ status: 404 }]).client.release(MUTANTES_ID), /404/);
});

const jpeg = () => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2]).buffer;

test("cover pide 1200, recurre a 500 y comprueba la firma", async () => {
  const f = fakeClient([{ bytes: jpeg() }]);
  const c = await f.client.cover(MUTANTES_ID);
  eq(c.mime, "image/jpeg");
  eq(c.bytes.byteLength, 6);
  eq(f.calls[0].url, coverUrl(MUTANTES_ID, 1200));
  const fallback = fakeClient([{ status: 404 }, { bytes: jpeg() }]);
  await fallback.client.cover(MUTANTES_ID);
  eq(fallback.calls.map((x) => x.url), [coverUrl(MUTANTES_ID, 1200), coverUrl(MUTANTES_ID, 500)]);
  await rejects(fakeClient([{ status: 404 }, { status: 404 }]).client.cover(MUTANTES_ID), /no tiene portada/);
  await rejects(fakeClient([{ bytes: new Uint8Array([60, 104, 116, 109]).buffer }]).client.cover(MUTANTES_ID), /no es una imagen/);
  await rejects(fakeClient([{ status: 500 }]).client.cover(MUTANTES_ID), /500/);
  await rejects(fakeClient([]).client.cover("../x"), /inválido/);
});

test("cover rechaza lo que supera el máximo, anunciado o real", async () => {
  await rejects(fakeClient([{ headers: { "content-length": String(MAX_COVER_BYTES + 1) }, bytes: jpeg() }]).client.cover(MUTANTES_ID), /12 MB/);
  const big = new Uint8Array(MAX_COVER_BYTES + 1);
  big.set([0xff, 0xd8, 0xff]);
  await rejects(fakeClient([{ bytes: big.buffer }]).client.cover(MUTANTES_ID), /12 MB/);
  const exact = new Uint8Array(MAX_COVER_BYTES);
  exact.set([0xff, 0xd8, 0xff]);
  eq((await fakeClient([{ bytes: exact.buffer }]).client.cover(MUTANTES_ID)).bytes.byteLength, MAX_COVER_BYTES);
});

// ---------------------------------------------------------------- portadas y menú

// Tal como lo escribe un ripeo por pistas con los silencios al final de la anterior.
const GAPS_APPENDED_CUE = `PERFORMER "R.E.M."
TITLE "Part Lies"
FILE "01. Gardening at Night.flac" WAVE
  TRACK 01 AUDIO
    TITLE "Gardening at Night"
    INDEX 01 00:00:00
  TRACK 02 AUDIO
    TITLE "Radio Free Europe"
    INDEX 00 03:29:00
FILE "02. Radio Free Europe.flac" WAVE
    INDEX 01 00:00:00
FILE "03. Talk About the Passion.flac" WAVE
  TRACK 03 AUDIO
    TITLE "Talk About the Passion"
    INDEX 01 00:00:00
  TRACK 04 AUDIO
    TITLE "Sitting Still"
    INDEX 00 03:19:70
FILE "04. Sitting Still.flac" WAVE
    INDEX 01 00:00:00
`;

function piecesInspection(names: string[]): AlbumInspection {
  return { folder: "C:\\x", cue: { fileName: "a.cue", text: GAPS_APPENDED_CUE }, flacs: names.map((n) => ({ path: "C:\\x\\" + n, sizeBytes: 1, declaredSeconds: 200, audioEndSeconds: 200, md5Unset: false })) };
}

const PIECES = ["01. Gardening at Night.flac", "02. Radio Free Europe.flac", "03. Talk About the Passion.flac", "04. Sitting Still.flac"];

test("parseCue asigna cada pista al archivo de su INDEX 01, no al de su línea TRACK", () => {
  const sheet = parseCue(GAPS_APPENDED_CUE);
  eq(sheet.tracks.map((t) => t.file), PIECES);
  eq(sheet.tracks[1].index00, 3 * 60 + 29, "el silencio sigue siendo suyo");
});

test("assess no toma por imagen las pistas de un disco ya separado", () => {
  const r = assess({ ...remAlbum(), tracks: [] }, piecesInspection(PIECES));
  eq(r.image, null, "ninguna se ofrece para apartar");
  eq(r.lockedPaths, []);
  eq(r.missing, [], "están todas");
});

test("assess reporta solo la pista que de verdad falta en un disco separado", () => {
  const r = assess({ ...remAlbum(), tracks: [] }, piecesInspection(PIECES.filter((n) => !n.startsWith("03"))));
  eq(r.image, null);
  eq(r.missing.map((t) => t.number), [3]);
});

test("assess no ve una imagen en un cue con más de un FILE, aunque uno tenga varias pistas", () => {
  const cue = `FILE "a.flac" WAVE
  TRACK 01 AUDIO
    INDEX 01 00:00:00
  TRACK 02 AUDIO
    INDEX 01 01:00:00
FILE "b.flac" WAVE
  TRACK 03 AUDIO
    INDEX 01 00:00:00
`;
  const flacs = ["a.flac", "b.flac"].map((n) => ({ path: "C:\\x\\" + n, sizeBytes: 1, declaredSeconds: 200, audioEndSeconds: 200, md5Unset: false }));
  eq(assess({ ...remAlbum(), tracks: [] }, { folder: "C:\\x", cue: { fileName: "a.cue", text: cue }, flacs }).image, null);
});

test("buildEdit avisa qué archivos no debe tocar la portada", () => {
  const base = draftFromAlbum(twoTracks());
  const path = base.tracks[1].path;
  const edit = buildEdit(setLockedPaths(base, [path]), { kind: "staged" }, false);
  eq(edit.locked, [path]);
  eq(edit.tracks.some((t) => t.path === path), false, "tampoco va en la lista de pistas");
});

test("assess no promete nada de una imagen con STREAMINFO sin terminar", () => {
  const r = assess(remAlbum(), remInspection({ declaredSeconds: 0, md5Unset: true }));
  eq(r.image?.kind, "unverified");
  eq(r.lockedPaths.length, 1);
  // Sin largo declarado pero con MD5, el motor puede comprobarla.
  eq(assess(remAlbum(), remInspection({ declaredSeconds: 0, md5Unset: false })).image?.kind, "separable");
});

test("coverSrc versiona la URL para que el webview no muestre la portada anterior", () => {
  const toUrl = (p: string) => "http://asset.localhost/" + p;
  eq(coverSrc({ coverPath: "c.jpg", coverVersion: "a/b" }, toUrl), "http://asset.localhost/c.jpg?v=a%2Fb");
  eq(coverSrc({ coverPath: "c.jpg" }, toUrl), "http://asset.localhost/c.jpg");
  eq(coverSrc({ coverPath: "c.jpg", coverVersion: null }, toUrl), "http://asset.localhost/c.jpg");
  eq(coverSrc({ coverPath: null, coverVersion: "v" }, toUrl), null);
});

test("toWebampTracks acepta la versión de portada sin cambiar las URL de audio", () => {
  const toUrl = (p: string) => "u:" + p;
  const [t] = toWebampTracks([track({ path: "a.flac" })], toUrl, "c.jpg", "v1");
  eq(t.url, "u:a.flac");
  eq(t.metaData.albumArtUrl, "u:c.jpg?v=v1");
  eq(toWebampTracks([track({ path: "a.flac" })], toUrl, "c.jpg")[0].metaData.albumArtUrl, "u:c.jpg");
  eq(toWebampTracks([track({ path: "a.flac" })], toUrl)[0].metaData.albumArtUrl, undefined);
});

test("contextMenuPoint usa el puntero, o el centro del elemento con el teclado", () => {
  const rect = { left: 10, top: 20, width: 100, height: 40 };
  eq(contextMenuPoint(55, 66, rect), { x: 55, y: 66 });
  eq(contextMenuPoint(0, 0, rect), { x: 60, y: 40 });
});

// ---------------------------------------------------------------- CSP (ADR-0013)

test("la CSP permite MusicBrainz y Cover Art Archive en conexiones e imágenes", () => {
  const conf = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));
  const { csp, devCsp } = conf.app.security;
  for (const policy of [csp, devCsp] as string[]) {
    const directive = (name: string) => policy.split(";").map((d) => d.trim()).find((d) => d.startsWith(name + " ")) ?? "";
    for (const name of ["connect-src", "img-src"]) {
      const d = directive(name).split(/\s+/);
      for (const host of ["https://musicbrainz.org", "https://coverartarchive.org", "https://archive.org", "https://*.archive.org"]) ok(d.includes(host), `${name} sin ${host}`);
    }
  }
});

Promise.all(pending).then(() => {
  console.log(`\n${passed} pruebas ok, ${failed} fallidas`);
  if (failed > 0) process.exit(1);
});
