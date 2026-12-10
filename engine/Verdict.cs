// What may be said about a copy, and on whose word.
//
// Two sources can confirm a rip. AccurateRip is fetched over https, so its answer is
// authenticated. CUETools DB (CTDB) is only reachable over plain http: anyone on the path
// can forge its answers, including the parity used for repair. A match against CTDB alone
// is therefore reported as such and is never "accurate". A rip with sectors the drive could
// not read is never accurate either; only a repair re-verified by AccurateRip lifts that.
//
// "verification" values (the protocol field of `done`, `repair-done`):
//   accuraterip           AccurateRip has the disc and every track matches.
//   ctdb-only             Only CTDB matches (AccurateRip has no entry, or does not match): unauthenticated.
//   unverified            Nothing matches or no database answered.
//   failed-sectors        The drive could not read some sectors and nothing repaired them.
//   repaired-accuraterip  Repaired from CTDB parity and the repaired files match AccurateRip.
//   repaired-ctdb-only    Repaired from CTDB parity; AccurateRip has no entry, so only CTDB vouches for it.
//   repaired-unconfirmed  Repaired, but AccurateRip knows the disc and the result does not match it (or could not be asked).
//   not-repaired          `repair` ran and changed nothing.

using System;
using System.Collections.Generic;

namespace Rayao.Engine
{
    /// <summary>What AccurateRip said about the audio that was checked.</summary>
    public enum ArState { Match, Mismatch, NoEntry, Unreachable }

    internal static class Verdict
    {
        public const string AccurateRip = "accuraterip";
        public const string CtdbOnly = "ctdb-only";
        public const string FailedSectors = "failed-sectors";
        public const string Unverified = "unverified";
        public const string RepairedAccurateRip = "repaired-accuraterip";
        public const string RepairedCtdbOnly = "repaired-ctdb-only";
        public const string RepairedUnconfirmed = "repaired-unconfirmed";
        public const string NotRepaired = "not-repaired";

        /// <summary>
        /// AccurateRipVerify.ARStatus is null when the disc was found, and otherwise the CUETools
        /// message: "disk not present in database", or "database access error: ..." when it could not ask.
        /// </summary>
        internal static ArState ArStateFrom(string arStatus, bool allTracksMatch)
        {
            if (arStatus == null) return allTracksMatch ? ArState.Match : ArState.Mismatch;
            if (arStatus.StartsWith("database access error", StringComparison.OrdinalIgnoreCase)) return ArState.Unreachable;
            return ArState.NoEntry;
        }

        /// <param name="failedSectors">Sectors the drive could not read (before any repair).</param>
        /// <param name="ctdbMatch">CTDB found the disc and every track matches.</param>
        /// <param name="repaired">The audio was rebuilt from CTDB parity; <paramref name="ar"/> is then the re-check of the repaired files.</param>
        internal static string Compute(int failedSectors, ArState ar, bool ctdbMatch, bool repaired)
        {
            if (repaired)
            {
                if (ar == ArState.Match) return RepairedAccurateRip;
                return ar == ArState.NoEntry ? RepairedCtdbOnly : RepairedUnconfirmed;
            }
            if (failedSectors > 0) return FailedSectors;
            if (ar == ArState.Match) return AccurateRip;
            return ctdbMatch ? CtdbOnly : Unverified;
        }

        /// <summary>Only an authenticated source makes a copy "accurate".</summary>
        internal static bool IsAccurate(string verdict)
        {
            return verdict == AccurateRip || verdict == RepairedAccurateRip;
        }

        /// <summary>Fills the verdict fields of a finished rip or verify (before any repair).</summary>
        internal static void ApplyRip(RipDone done, ArState ar, bool ctdbMatch)
        {
            done.verification = Compute(done.failedSectors, ar, ctdbMatch, false);
            done.accurate = IsAccurate(done.verification);
        }

        /// <summary>Folds in the verdict of a repair; null (nothing repaired) leaves the rip's own verdict.</summary>
        internal static void ApplyRepair(RipDone done, string repairVerdict)
        {
            if (repairVerdict == null) return;
            done.verification = repairVerdict;
            done.accurate = IsAccurate(repairVerdict);
        }

        /// <summary>The line appended to the rip's .log (and embedded in its tags): in the user's language.</summary>
        internal static string LogNote(string verdict, int failedSectors, IList<int> failedTracks)
        {
            string tracks = failedTracks != null && failedTracks.Count > 0 ? " (pistas: " + string.Join(", ", failedTracks) + ")" : "";
            switch (verdict)
            {
                case FailedSectors:
                    return "RAYAO: ADVERTENCIA. La unidad no pudo leer " + failedSectors + " sectores" + tracks +
                        ". Esta copia NO está completa ni verificada: el audio de esos sectores es incorrecto.";
                case AccurateRip:
                    return "RAYAO: verificado con AccurateRip (fuente autenticada por https).";
                case CtdbOnly:
                    return "RAYAO: coincide solo con CUETools DB, una fuente sin autenticar (http). AccurateRip no lo confirma.";
                case RepairedAccurateRip:
                    return "RAYAO: reparado con la paridad de CUETools DB y comprobado de nuevo con AccurateRip (fuente autenticada por https).";
                case RepairedCtdbOnly:
                    return "RAYAO: reparado con la paridad de CUETools DB, una fuente sin autenticar (http). AccurateRip no tiene este disco, así que nada independiente lo confirma.";
                case RepairedUnconfirmed:
                    return "RAYAO: reparado con la paridad de CUETools DB, pero el resultado NO coincide con AccurateRip (o no se pudo consultar). No lo des por bueno.";
                default:
                    return "RAYAO: sin verificación en ninguna base de datos.";
            }
        }
    }
}
