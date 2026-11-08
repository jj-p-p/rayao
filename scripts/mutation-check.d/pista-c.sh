# Phase 7, track C: `RayaoEngine split`. Sourced by scripts/mutation-check.sh.
# Quick run:  MUTATION_FILTER='^split:' bash scripts/mutation-check.sh

echo "== C#: split (engine/Commands.cs, engine/Program.cs)"

# Refusing bad images
run_mutation "split: truncated image not refused" engine/Commands.cs \
  'if (decodedSamples < declaredSamples)' 'if (false)' "$CS"
run_mutation "split: last track may start at the very end" engine/Commands.cs \
  'if (decodedSamples <= lastIndexSample)' 'if (decodedSamples < lastIndexSample)' "$CS"
run_mutation "split: declared length ignored" engine/Commands.cs \
  'ImageProblem(pcm.Samples, Math.Max(pcm.Declared, info?.TotalSamples ?? 0), layout' 'ImageProblem(pcm.Samples, 0, layout' "$CS"
run_mutation "split: cue end ignored" engine/Commands.cs \
  'layout.LastIndexSectors * SamplesPerSector)' '0)' "$CS"
run_mutation "split: STREAMINFO MD5 not compared" engine/Commands.cs \
  '
                ?? StreamInfoProblem(pcm, info);' ';' "$CS"
run_mutation "split: zeroed MD5 counts as set" engine/Commands.cs \
  'return Md5.Any(b => b != 0);' 'return true;' "$CS"
run_mutation "split: per-track cue accepted" engine/Commands.cs \
  '            RequireImageCue(layout);
' '' "$CS"
run_mutation "split: single-track cue accepted" engine/Commands.cs \
  'if (layout.Tracks < 2)' 'if (false)' "$CS"
run_mutation "split: image outside the cue folder accepted" engine/Commands.cs \
  'if (!string.Equals(Path.GetDirectoryName(Path.GetFullPath(image)), srcDir, StringComparison.OrdinalIgnoreCase))' 'if (false)' "$CS"

# Parsing
run_mutation "split: STREAMINFO count keeps neighbor bits" engine/Commands.cs \
  '(long)(b[21] & 0x0F) << 32' '(long)b[21] << 32' "$CS"
run_mutation "split: ID3 footer not skipped" engine/Commands.cs \
  'if ((id3[5] & 0x10) != 0) start += 10;' '' "$CS"
run_mutation "split: last index is the last seen, not the largest" engine/Commands.cs \
  'layout.LastIndexSectors = Math.Max(layout.LastIndexSectors, sectors);' 'layout.LastIndexSectors = sectors;' "$CS"

# Identity
run_mutation "split: identity mismatch ignored" engine/Commands.cs \
  'if (identityProblem != null) throw new Exception(identityProblem);' '' "$CS"
run_mutation "split: identity ignores the sample count" engine/Commands.cs \
  'if (image.Samples == tracks.Samples && image.Md5.SequenceEqual(tracks.Md5)) return null;' 'if (image.Md5.SequenceEqual(tracks.Md5)) return null;' "$CS"
run_mutation "split: hash covers part of each buffer" engine/Commands.cs \
  'md5.TransformBlock(buffer.Bytes, 0, buffer.ByteLength, null, 0);' 'md5.TransformBlock(buffer.Bytes, 0, buffer.Length, null, 0);' "$CS"
run_mutation "split: hash skips the last buffer" engine/Commands.cs \
  'if (read <= 0) break;' 'if (read < 0x10000) break;' "$CS"

# Output
run_mutation "split: track template ignored" engine/Commands.cs \
  'config.trackFilenameFormat = template;' '' "$CS"
run_mutation "split: short pregap dropped" engine/Commands.cs \
  'config.useHTOALengthThreshold = false;' 'config.useHTOALengthThreshold = true;' "$CS"
run_mutation "split: rip log written next to the tracks" engine/Commands.cs \
  'config.extractLog = false;' 'config.extractLog = true;' "$CS"
run_mutation "split: fake rip log" engine/Commands.cs \
  'config.createEACLOG = false;    // don'"'"'t pretend the split' 'config.createEACLOG = true;    // don'"'"'t pretend the split' "$CS"
run_mutation "split: album art extracted over folder.jpg" engine/Commands.cs \
  'config.extractAlbumArt = false;' 'config.extractAlbumArt = true;' "$CS"
run_mutation "split: folder.jpg embedded as the cover" engine/Commands.cs \
  'config.embedAlbumArt = false;' 'config.embedAlbumArt = true;' "$CS"
run_mutation "split: cover embedded despite --no-cover" engine/Commands.cs \
  'if (embedCover) sheet.AlbumArt.AddRange' 'if (true) sheet.AlbumArt.AddRange' "$CS"
run_mutation "split: cover lost" engine/Commands.cs \
  'if (embedCover) sheet.AlbumArt.AddRange' 'if (false) sheet.AlbumArt.AddRange' "$CS"
run_mutation "split: untagged tracks accepted" engine/Commands.cs \
  'if (untagged.Count > 0)' 'if (false)' "$CS"
run_mutation "split: repeated track names accepted" engine/Commands.cs \
  'if (namesProblem != null) throw new Exception(namesProblem);' '' "$CS"
run_mutation "split: template may name folders" engine/Commands.cs \
  'if (template.IndexOfAny(new[] { '"'"'\\'"'"', '"'"'/'"'"' }) >= 0 || template.Contains(".."))' 'if (false)' "$CS"

# Staging, collisions, swap
run_mutation "split: occupied staging folder accepted" engine/Commands.cs \
  'if (Directory.EnumerateFileSystemEntries(staging).Any())' 'if (false)' "$CS"
run_mutation "split: staging left behind on failure" engine/Commands.cs \
  'if (stagingTouched) CleanStaging(staging, createStaging);' '' "$CS"
run_mutation "split: cleanup removes a folder it did not create" engine/Commands.cs \
  'if (createdByThisRun) TryDeleteEmptyDir(staging);' 'TryDeleteEmptyDir(staging);' "$CS"
run_mutation "split: no collision check before encoding" engine/Commands.cs \
  '                RequireNoCollision(srcDir, names, albumFiles);
' '' "$CS"
run_mutation "split: no collision check before moving" engine/Commands.cs \
  '                RequireNoCollision(srcDir, Directory.GetFiles(staging).Select(Path.GetFileName), albumFiles);
' '' "$CS"
run_mutation "split: collision check is case sensitive" engine/Commands.cs \
  'if (albumFiles.Contains(target, StringComparer.OrdinalIgnoreCase)) continue;' 'if (albumFiles.Contains(target)) continue;' "$CS"
run_mutation "split: collision check misses folders" engine/Commands.cs \
  'if (File.Exists(target) || Directory.Exists(target))' 'if (File.Exists(target))' "$CS"
run_mutation "split: abandoned cue reader blocks the swap" engine/Commands.cs \
  '                ReleaseLeakedCueReaders();
' '' "$CS"
run_mutation "split: originals go to the repair keep folder" engine/Commands.cs \
  'SwapInPlace(srcDir, staging, albumFiles, SplitKeepDirName, move)' 'SwapInPlace(srcDir, staging, albumFiles, KeepDirName, move)' "$CS"
run_mutation "repair: keep folder default changed" engine/Commands.cs \
  'string keepDirName = KeepDirName, Action<string, string> move = null' 'string keepDirName = SplitKeepDirName, Action<string, string> move = null' "$CS"
run_mutation "split: swap does not roll back" engine/Commands.cs \
  'try { move(moved[i].Value, moved[i].Key); }' 'try { }' "$CS"
run_mutation "split: failed rollback goes unreported" engine/Commands.cs \
  'if (stranded.Count > 0)' 'if (false)' "$CS"
run_mutation "split: locked file aborts the swap" engine/Commands.cs \
  'hooks?.move ?? ((from, to) => Tagger.RetryWhileLocked(() => File.Move(from, to), 10000))' 'hooks?.move ?? File.Move' "$CS"

# Stop
run_mutation "split: stop ignored while hashing" engine/Commands.cs \
  '                            CheckStopRequested();
                            int read = source.Read(buffer, -1);' '                            int read = source.Read(buffer, -1);' "$CS"
run_mutation "split: stop ignored before encoding" engine/Commands.cs \
  '                sheet.Open(cuePath);
                Activate(sheet);
                sheet.Action = CUEAction.Encode;
                sheet.OutputStyle = CUEStyle.GapsAppended;' '                sheet.Open(cuePath);
                _active = sheet;
                sheet.Action = CUEAction.Encode;
                sheet.OutputStyle = CUEStyle.GapsAppended;' "$CS"
run_mutation "split: stop ignored before the swap" engine/Commands.cs \
  'force: true);
                CheckStopRequested();
                RequireNoCollision' 'force: true);
                RequireNoCollision' "$CS"

# Protocol and CLI
run_mutation "split: progress may go backwards" engine/Commands.cs \
  '_max = Math.Max(_max, Math.Min(100, percent));' '_max = Math.Min(100, percent);' "$CS"
run_mutation "split: progress may pass 100" engine/Commands.cs \
  '_max = Math.Max(_max, Math.Min(100, percent));' '_max = Math.Max(_max, percent);' "$CS"
run_mutation "split: split-done says unverified" engine/Commands.cs \
  'pcmVerified = true,' 'pcmVerified = false,' "$CS"
run_mutation "split: stop reported as nothing" engine/Commands.cs \
  '                    streamInfoMd5 = outcome.streamInfoMd5,
                });
            }
            catch (StopException)
            {
                Out.Emit(new StoppedEvent());' '                    streamInfoMd5 = outcome.streamInfoMd5,
                });
            }
            catch (StopException)
            {' "$CS"
run_mutation "split: --no-cover not read" engine/Program.cs \
  'embedCover: !opts.ContainsKey("no-cover")' 'embedCover: true' "$CS"
run_mutation "split: --track-template not read" engine/Program.cs \
  'opts.ContainsKey("track-template") ? opts["track-template"] : null' 'null' "$CS"
run_mutation "split: stdin not read" engine/Program.cs \
  'case "split":
                        StartControlThread();' 'case "split":' "$CS"
run_mutation "split: an image without length or MD5 is accepted" engine/Commands.cs \
  'if (info.TotalSamples == 0 && !info.Md5IsSet)' 'if (false)' "$CS"
run_mutation "split: a cue naming the WAV is refused" engine/Commands.cs \
  'if (File.Exists(flac)) return flac;' '' "$CS"
run_mutation "split: the FLAC wins over the exact name" engine/Commands.cs \
  'if (File.Exists(path)) return path;
            string flac' 'string flac' "$CS"
run_mutation "split: unquoted cue names are not read" engine/Commands.cs \
  '"^FILE\\s+(?:\"(.+?)\"|(\\S+))\\s+\\w+$", RegexOptions.IgnoreCase);
                    if (!m.Success) continue;
                    string path = ResolveCueFile' '"^FILE\\s+\"(.+?)\"\\s+\\w+$", RegexOptions.IgnoreCase);
                    if (!m.Success) continue;
                    string path = ResolveCueFile' "$CS"
