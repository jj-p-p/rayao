// `RayaoEngine selftest`: checks that need no drive and no network, so the
// build pipeline can run them on any machine. They cover the pieces of the
// engine that are pure logic: template escaping, protocol serialization and
// request parsing. Everything else is exercised by docs/03-verificacion-manual.md
// against real hardware.
//
// No test framework on purpose: adding xunit would be a new dependency to vet,
// and these checks are small enough for a hand-rolled runner.

using System;
using System.Collections.Generic;
using Newtonsoft.Json;

namespace Rayao.Engine
{
    internal static class SelfTest
    {
        private static int _failed;
        private static int _passed;

        public static int Run()
        {
            Check("EscapeTemplate deja rutas simples intactas",
                () => Commands.EscapeTemplate(@"C:\Users\kakas\Music\") == @"C:\Users\kakas\Music");

            Check("EscapeTemplate entrecomilla rutas con corchetes",
                () => Commands.EscapeTemplate(@"D:\Musica [FLAC]") == @"'D:\Musica [FLAC]'");

            Check("EscapeTemplate duplica comillas simples",
                () => Commands.EscapeTemplate(@"D:\Juan's Music") == @"'D:\Juan''s Music'");

            Check("EscapeTemplate entrecomilla rutas con porcentaje",
                () => Commands.EscapeTemplate(@"D:\100%") == @"'D:\100%'");

            Check("RipRequest se deserializa con valores por defecto",
                () =>
                {
                    var req = JsonConvert.DeserializeObject<RipRequest>("{\"drive\":\"I\",\"outDir\":\"D:\\\\x\",\"meta\":{\"artist\":\"A\",\"album\":\"B\",\"tracks\":[]}}");
                    return req.drive == "I" && req.mode == 1 && req.speed == 0 && req.autoRepair && req.submitToCtdb
                        && req.flacLevel == 5 && req.style == "tracks" && req.meta.artist == "A" && req.meta.tracks.Count == 0;
                });

            Check("RipRequest respeta valores explícitos",
                () =>
                {
                    var req = JsonConvert.DeserializeObject<RipRequest>("{\"drive\":\"I\",\"outDir\":\"D:\\\\x\",\"mode\":2,\"speed\":4,\"flacLevel\":8,\"style\":\"image\",\"autoRepair\":false,\"meta\":{\"tracks\":[{\"title\":\"t\",\"artist\":\"a\"}]}}");
                    return req.mode == 2 && req.speed == 4 && req.flacLevel == 8 && req.style == "image" && !req.autoRepair
                        && req.meta.tracks[0].title == "t";
                });

            Check("Los DTO se serializan con el discriminador ev",
                () =>
                {
                    var done = new RipDone { status = "ok", failedSectors = 0, accurate = true };
                    string json = JsonConvert.SerializeObject(done);
                    var back = JsonConvert.DeserializeObject<Dictionary<string, object>>(json);
                    return (string)back["ev"] == "done" && (bool)back["accurate"] && back.ContainsKey("tracks");
                });

            Check("ParseDrive normaliza la letra",
                () => Session.ParseDrive(" i: ") == 'I' && Session.ParseDrive("E") == 'E');

            Check("ParseDrive rechaza vacío con el mensaje esperado",
                () =>
                {
                    foreach (var bad in new[] { "", "   ", null })
                    {
                        try { Session.ParseDrive(bad); return false; }
                        catch (Exception ex)
                        {
                            // Any other exception (index out of range, null reference) means
                            // the input validation is gone, not that it works.
                            if (ex.Message != "Falta la letra de la unidad.") return false;
                        }
                    }
                    return true;
                });

            Console.Error.WriteLine("selftest: {0} ok, {1} fallidas", _passed, _failed);
            Out.Emit(new { ev = "result", passed = _passed, failed = _failed });
            return _failed == 0 ? 0 : 1;
        }

        private static void Check(string name, Func<bool> test)
        {
            bool ok;
            string detail = null;
            try { ok = test(); }
            catch (Exception ex) { ok = false; detail = ex.Message; }
            if (ok) _passed++; else _failed++;
            Console.Error.WriteLine("  [{0}] {1}{2}", ok ? "ok" : "FALLA", name, detail == null ? "" : " -> " + detail);
        }
    }
}
