// Tolerant .cue parser: real sheets come with BOMs, CRLF, missing quotes and
// lowercase keywords. It never throws; what it cannot read it leaves out.

import type { AlbumInfo } from "./edit.ts";

export interface CueTrack {
  number: number;
  title: string;
  /** Falls back to the sheet's PERFORMER. */
  performer: string;
  /**
   * File that holds the track's audio: the one in force at its INDEX 01. A rip with
   * gaps appended opens the next TRACK inside the previous FILE, for its INDEX 00,
   * and names the track's own file only after that.
   */
  file: string | null;
  /** Seconds from the start of `file`; null when the sheet does not say. */
  index00: number | null;
  index01: number | null;
}

export interface CueSheet {
  performer: string;
  title: string;
  date: string;
  files: string[];
  tracks: CueTrack[];
}

/** mm:ss:ff (75 frames per second) to seconds; minutes may exceed two digits. */
export function msfToSeconds(msf: string): number | null {
  const m = /^(\d+):(\d{1,2}):(\d{1,2})$/.exec(msf.trim());
  if (!m) return null;
  const seconds = Number(m[2]);
  const frames = Number(m[3]);
  if (seconds >= 60 || frames >= 75) return null;
  return Number(m[1]) * 60 + seconds + frames / 75;
}

function unquote(raw: string): string {
  let s = raw.trim();
  if (s.startsWith('"')) {
    s = s.slice(1);
    if (s.endsWith('"')) s = s.slice(0, -1);
  }
  return s.trim();
}

const FILE_TYPES = /\s+(WAVE|MP3|AIFF|BINARY|MOTOROLA|FLAC)\s*$/i;

function fileReference(rest: string): string {
  const quoted = /^"([^"]*)"?/.exec(rest);
  const name = quoted ? quoted[1] : rest.replace(FILE_TYPES, "");
  return (name.trim().split(/[\\/]/).pop() ?? "").trim();
}

export function parseCue(text: unknown): CueSheet {
  const sheet: CueSheet = { performer: "", title: "", date: "", files: [], tracks: [] };
  if (typeof text !== "string") return sheet;
  let file: string | null = null;
  let track: CueTrack | null = null;
  // A TRACK line we could not read still owns the lines below it.
  let inBadTrack = false;
  for (const raw of text.replace(/^(﻿|ï»¿)/, "").split(/\r\n|\r|\n/)) {
    const m = /^\s*(\S+)(?:\s+(.*?))?\s*$/.exec(raw);
    if (!m) continue;
    const key = m[1].toUpperCase();
    const rest = m[2] ?? "";
    switch (key) {
      case "REM": {
        const rem = /^(\S+)\s+(.*)$/.exec(rest);
        if (rem && rem[1].toUpperCase() === "DATE" && !track && !inBadTrack) sheet.date = unquote(rem[2]);
        break;
      }
      case "PERFORMER":
        if (track) track.performer = unquote(rest);
        else if (!inBadTrack) sheet.performer = unquote(rest);
        break;
      case "TITLE":
        if (track) track.title = unquote(rest);
        else if (!inBadTrack) sheet.title = unquote(rest);
        break;
      case "FILE": {
        const name = fileReference(rest);
        if (name) {
          file = name;
          if (!sheet.files.includes(name)) sheet.files.push(name);
        }
        break;
      }
      case "TRACK": {
        const t = /^(\d+)(?:\s|$)/.exec(rest);
        const number = t ? Number(t[1]) : 0;
        if (number >= 1) {
          track = { number, title: "", performer: "", file, index00: null, index01: null };
          sheet.tracks.push(track);
          inBadTrack = false;
        } else {
          track = null;
          inBadTrack = true;
        }
        break;
      }
      case "INDEX": {
        const idx = /^(\d+)\s+(\S+)/.exec(rest);
        if (!idx || !track) break;
        if (Number(idx[1]) === 1) track.file = file;
        const at = msfToSeconds(idx[2]);
        if (at === null) break;
        if (Number(idx[1]) === 0) track.index00 = at;
        else if (Number(idx[1]) === 1) track.index01 = at;
        break;
      }
    }
  }
  for (const t of sheet.tracks) if (!t.performer) t.performer = sheet.performer;
  return sheet;
}

/** What the cue says about the album, ready for applyInfo. */
export function cueToInfo(sheet: CueSheet): AlbumInfo {
  const perFile = new Map<string, number>();
  for (const t of sheet.tracks) if (t.file) perFile.set(t.file, (perFile.get(t.file) ?? 0) + 1);
  return {
    albumArtist: sheet.performer,
    album: sheet.title,
    year: sheet.date,
    tracks: sheet.tracks.map((t) => ({
      number: t.number,
      title: t.title,
      artist: t.performer,
      // An image names one file for every track: it identifies none of them.
      fileName: t.file && perFile.get(t.file) === 1 ? t.file : undefined,
    })),
  };
}
