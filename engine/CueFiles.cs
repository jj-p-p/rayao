// Which files a cue sheet may name.
//
// A cue sheet is untrusted input: repair moves the files its FILE lines name, and
// verify --retag writes tags into them. A FILE line that points outside the album
// folder (an absolute path, "..", an alternate data stream, a junction) would turn
// those operations into "move or rewrite any file the user can write". The engine
// therefore resolves every name against the cue's own folder and refuses the rest,
// before CUETools opens anything.

using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Win32.SafeHandles;

namespace Rayao.Engine
{
    /// <summary>A FILE line the engine refuses to follow. Nothing was touched.</summary>
    public sealed class UnsafeCueFileException : Exception
    {
        public UnsafeCueFileException(string message) : base(message) { }
    }

    internal static class CueFiles
    {
        private static readonly Regex FileLine =
            new Regex("^FILE\\s+(?:\"(.+?)\"|(\\S+))\\s+\\w+$", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
        private static readonly Regex FileKeyword =
            new Regex("^FILE(\\s|$)", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

        /// <summary>
        /// The name a FILE line carries, or null when the line is something else. A line
        /// that starts with FILE but that this parser cannot read is refused: the engine
        /// and CUETools must never disagree about which files a cue names.
        /// </summary>
        internal static string ParseFileLine(string rawLine)
        {
            string line = (rawLine ?? "").Trim();
            if (!FileKeyword.IsMatch(line)) return null;
            var m = FileLine.Match(line);
            if (!m.Success)
                throw new UnsafeCueFileException("El cue tiene una línea FILE que Rayao no puede interpretar: " + line +
                    ". No se tocó nada.");
            return m.Groups[1].Success ? m.Groups[1].Value : m.Groups[2].Value;
        }

        /// <summary>
        /// Lexical checks that need no file system access (probing a UNC name already opens
        /// a connection to that machine, so these run before any File.Exists).
        /// </summary>
        internal static void RequireRelativeName(string name)
        {
            if (string.IsNullOrWhiteSpace(name))
                throw Refuse(name, "el nombre está vacío");
            if (Path.IsPathRooted(name) || name.StartsWith("\\") || name.StartsWith("/"))
                throw Refuse(name, "es una ruta absoluta");
            var invalid = Path.GetInvalidFileNameChars();
            foreach (var segment in name.Split('\\', '/'))
            {
                if (segment.Length == 0)
                    throw Refuse(name, "tiene segmentos vacíos");
                if (segment == "..")
                    throw Refuse(name, "sale de la carpeta del cue (..)");
                if (segment.IndexOfAny(invalid) >= 0)
                    throw Refuse(name, "contiene caracteres no permitidos (por ejemplo ':', que abre flujos alternativos)");
            }
        }

        /// <summary>True when <paramref name="path"/> is strictly inside <paramref name="dir"/>.</summary>
        internal static bool IsInside(string dir, string path)
        {
            dir = dir.TrimEnd('\\', '/');
            return path.StartsWith(dir + "\\", StringComparison.OrdinalIgnoreCase);
        }

        /// <summary>
        /// The full path of a file the cue names, guaranteed to be inside the cue's folder
        /// even after following junctions and symbolic links. Does not require it to exist.
        /// </summary>
        internal static string ResolveInside(string cueDir, string name)
        {
            RequireRelativeName(name);
            string dir = Path.GetFullPath(cueDir).TrimEnd('\\', '/');
            string full = Path.GetFullPath(Path.Combine(dir, name));
            if (!IsInside(dir, full))
                throw Refuse(name, "resuelve fuera de la carpeta del cue");
            if (File.Exists(full) || Directory.Exists(full))
            {
                string realDir = RealPath(dir);
                string realFile = RealPath(full);
                if (realDir == null || realFile == null)
                    throw Refuse(name, "no se pudo comprobar a dónde apunta realmente");
                if (!IsInside(realDir, realFile))
                    throw Refuse(name, "es un enlace (junction o vínculo simbólico) que sale de la carpeta del cue");
            }
            return full;
        }

        private static UnsafeCueFileException Refuse(string name, string why)
        {
            return new UnsafeCueFileException("El cue nombra un archivo que Rayao no sigue: \"" + name + "\" (" + why +
                "). Solo se usan archivos dentro de la carpeta del cue. No se tocó nada.");
        }

        // ---- the path a name really leads to, after junctions and symbolic links

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr security,
            uint disposition, uint flags, IntPtr template);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern uint GetFinalPathNameByHandleW(SafeFileHandle handle, StringBuilder buffer, uint length, uint flags);

        /// <summary>The final path of an existing file or folder, or null when it cannot be resolved.</summary>
        internal static string RealPath(string path)
        {
            // Access 0 reads attributes only: it neither recalls a cloud placeholder nor locks anything.
            const uint ShareAll = 7, OpenExisting = 3, BackupSemantics = 0x02000000;
            using (var handle = CreateFileW(path, 0, ShareAll, IntPtr.Zero, OpenExisting, BackupSemantics, IntPtr.Zero))
            {
                if (handle.IsInvalid) return null;
                var sb = new StringBuilder(1024);
                uint n = GetFinalPathNameByHandleW(handle, sb, (uint)sb.Capacity, 0);
                if (n == 0) return null;
                if (n > sb.Capacity)
                {
                    sb = new StringBuilder((int)n + 1);
                    n = GetFinalPathNameByHandleW(handle, sb, (uint)sb.Capacity, 0);
                    if (n == 0) return null;
                }
                string real = sb.ToString();
                if (real.StartsWith("\\\\?\\UNC\\", StringComparison.Ordinal)) return "\\\\" + real.Substring(8);
                if (real.StartsWith("\\\\?\\", StringComparison.Ordinal)) return real.Substring(4);
                return real;
            }
        }
    }
}
