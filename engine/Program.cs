// RayaoEngine entry point.
//
//   RayaoEngine drives
//   RayaoEngine lookup --drive I
//   RayaoEngine rip --request <json file>      (streams events; reads "stop"/"pause" on stdin)
//   RayaoEngine repair --cue <path> [--out <dir>]
//   RayaoEngine verify --cue <path> [--retag]   (re-check an existing rip, optionally rewrite its tags)
//   RayaoEngine split --cue <path> [--track-template "%tracknumber%. %title%"] [--no-cover]
//       (one image plus cue to one FLAC per track, proven identical by PCM MD5; offline;
//        streams split-progress and ends in split-done; reads "stop" on stdin)
//
// Everything on stdout is JSON lines (see Protocol.cs). Anything CUETools
// might print goes to stderr so it can never corrupt the protocol stream.

using System;
using System.IO;
using System.Text;
using System.Threading;
using Newtonsoft.Json;

namespace Rayao.Engine
{
    internal static class Program
    {
        private static int Main(string[] args)
        {
            // Diagnostics go to stderr in UTF-8; stdout is reserved for the JSON protocol.
            Console.SetError(new StreamWriter(Console.OpenStandardError(), new UTF8Encoding(false)) { AutoFlush = true });
            Console.SetOut(Console.Error);
            AppDomain.CurrentDomain.UnhandledException += (s, e) =>
            {
                var ex = e.ExceptionObject as Exception;
                Out.Error(ex?.Message ?? "error desconocido", ex?.ToString());
            };

            if (args.Length == 0)
            {
                Out.Error("uso: RayaoEngine drives | lookup --drive X | rip --request file.json | repair --cue file.cue | verify --cue file.cue | split --cue file.cue");
                return 2;
            }

            // Before any CUETools code can open a connection: AccurateRip over https, TLS 1.2 or newer.
            NetSecurity.Initialize();

            var opts = ParseOptions(args, 1);
            try
            {
                switch (args[0])
                {
                    case "selftest":
                        return SelfTest.Run();
                    case "drives":
                        Commands.Drives();
                        return 0;
                    case "lookup":
                        Commands.Lookup(Get(opts, "drive"));
                        return 0;
                    case "rip":
                    {
                        string json = opts.ContainsKey("request-json")
                            ? opts["request-json"]
                            : File.ReadAllText(Get(opts, "request"), Encoding.UTF8);
                        var req = ParseRipRequest(json);
                        StartControlThread();
                        Commands.Rip(req);
                        return 0;
                    }
                    case "repair":
                        StartControlThread();
                        Commands.Repair(Get(opts, "cue"), opts.ContainsKey("out") ? opts["out"] : null, emitDone: true);
                        return 0;
                    case "verify":
                        StartControlThread();
                        Commands.Verify(Get(opts, "cue"), opts.ContainsKey("retag"));
                        return 0;
                    case "split":
                        StartControlThread();
                        Commands.SplitCommand(Get(opts, "cue"),
                            opts.ContainsKey("track-template") ? opts["track-template"] : null,
                            embedCover: !opts.ContainsKey("no-cover"));
                        return 0;
                    default:
                        Out.Error("comando desconocido: " + args[0]);
                        return 2;
                }
            }
            catch (Exception ex)
            {
                string msg = ex.Message;
                for (var inner = ex.InnerException; inner != null; inner = inner.InnerException)
                    msg += ": " + inner.Message;
                Out.Error(msg, ex.ToString());
                return 1;
            }
        }

        /// <summary>
        /// The request comes from a file the shell writes, but it carries text that came from the
        /// network (metadata). Type names in the JSON must never choose what gets instantiated.
        /// </summary>
        internal static RipRequest ParseRipRequest(string json)
        {
            return JsonConvert.DeserializeObject<RipRequest>(json, new JsonSerializerSettings { TypeNameHandling = TypeNameHandling.None });
        }

        private static void StartControlThread()
        {
            var t = new Thread(() =>
            {
                try
                {
                    string line;
                    while ((line = Console.In.ReadLine()) != null)
                        Commands.Control(line.Trim().ToLowerInvariant());
                }
                catch { }
            }) { IsBackground = true, Name = "stdin-control" };
            t.Start();
        }

        private static System.Collections.Generic.Dictionary<string, string> ParseOptions(string[] args, int from)
        {
            var d = new System.Collections.Generic.Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            for (int i = from; i < args.Length; i++)
            {
                if (!args[i].StartsWith("--")) continue;
                string key = args[i].Substring(2);
                string val = i + 1 < args.Length && !args[i + 1].StartsWith("--") ? args[++i] : "true";
                d[key] = val;
            }
            return d;
        }

        private static string Get(System.Collections.Generic.Dictionary<string, string> opts, string key)
        {
            string v;
            if (!opts.TryGetValue(key, out v)) throw new Exception("falta --" + key);
            return v;
        }
    }
}
