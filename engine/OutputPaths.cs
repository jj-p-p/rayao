// Where a rip may write.
//
// The folder and track templates reach the engine from the UI settings, and they are
// expanded with metadata that came from the network (an artist named "..", a title
// holding "\"). Both the template text and the expanded paths are therefore checked:
// everything a rip creates must stay inside the destination folder the user chose.
// Checked before any folder or file of the rip is created.

using System;
using System.IO;
using CUETools.Codecs;
using CUETools.Processor;

namespace Rayao.Engine
{
    /// <summary>A template or an expanded output path that would leave the destination folder.</summary>
    public sealed class UnsafeOutputException : Exception
    {
        public UnsafeOutputException(string message) : base(message) { }
    }

    internal static class OutputPaths
    {
        internal const string DefaultTrackTemplate = "%tracknumber%. %title%";

        /// <summary>The track file name template, defaulted; it must name a file, never a path.</summary>
        internal static string SafeTrackTemplate(string template)
        {
            if (string.IsNullOrWhiteSpace(template)) return DefaultTrackTemplate;
            if (template.IndexOfAny(new[] { '\\', '/' }) >= 0 || template.Contains("..") ||
                template.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0)
                throw new UnsafeOutputException("La plantilla de pistas solo puede nombrar archivos, sin carpetas, '..' ni ':': " + template);
            return template;
        }

        /// <summary>The folder template, defaulted and trimmed; it must stay relative to the destination.</summary>
        internal static string SafeFolderTemplate(string template)
        {
            if (string.IsNullOrWhiteSpace(template)) return RipRequest.DefaultFolderTemplate;
            string t = template.Trim().TrimEnd('\\', '/');
            RequireRelative(t, "La plantilla de carpeta");
            return t;
        }

        private static void RequireRelative(string text, string what)
        {
            try { CueFiles.RequireRelativeName(text); }
            catch (UnsafeCueFileException)
            {
                throw new UnsafeOutputException(what + " debe ser una ruta relativa dentro de la carpeta de destino, " +
                    "sin '..', unidad, ':' ni segmentos vacíos: " + text);
            }
        }

        /// <summary>
        /// Expands the templates for this sheet and returns the cue (or image) path, refusing
        /// the plan when any path it implies leaves <paramref name="outDir"/>.
        /// </summary>
        internal static string Plan(CUESheet sheet, string outDir, string folderTemplate, bool image)
        {
            string template = Commands.EscapeTemplate(outDir) + "\\" + folderTemplate + ".cue";
            string pathOut = sheet.GenerateUniqueOutputPath(template, image ? ".flac" : ".cue", CUEAction.Encode, null);
            if (string.IsNullOrEmpty(pathOut))
                throw new Exception("No se pudo generar la ruta de salida.");
            sheet.GenerateFilenames(AudioEncoderType.Lossless, "flac", pathOut);

            string root = Path.GetFullPath(outDir).TrimEnd('\\', '/');
            RequireInside(root, pathOut);
            // What the expansion added after the destination must be a clean relative path as well
            // (an artist "a:b" would otherwise open an alternate data stream).
            string rootPrefix = root + "\\";
            string full = Path.GetFullPath(pathOut);
            if (full.StartsWith(rootPrefix, StringComparison.OrdinalIgnoreCase))
                RequireRelative(full.Substring(rootPrefix.Length), "La ruta de salida expandida");
            string dir = sheet.OutputDir;
            if (!string.IsNullOrEmpty(dir)) RequireInside(root, dir);
            foreach (var name in sheet.TrackFilenames)
                RequireTrackName(root, dir, name);
            if (!image && sheet.TOC.Pregap > 0) RequireTrackName(root, dir, sheet.HTOAFilename);
            return pathOut;
        }

        private static void RequireTrackName(string root, string dir, string name)
        {
            if (string.IsNullOrWhiteSpace(name) || Path.GetFileName(name) != name ||
                name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 || name == "." || name == "..")
                throw new UnsafeOutputException("El nombre de pista expandido no es un nombre de archivo válido: \"" + name + "\".");
            RequireInside(root, Path.Combine(dir ?? root, name));
        }

        private static void RequireInside(string root, string path)
        {
            if (!CueFiles.IsInside(root, Path.GetFullPath(path)))
                throw new UnsafeOutputException("La ruta de salida sale de la carpeta de destino: " + path +
                    ". Revisa la plantilla de carpeta y los metadatos. No se creó nada.");
        }
    }
}
