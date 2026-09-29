// Read-speed control through the SCSI SET CD SPEED command (MMC 0xBB).
//
// CUETools' own ripper has this call commented out, so a damaged disc would
// otherwise spin at the drive's maximum. We issue the command ourselves with
// the Bwg.Scsi library that ships with CUETools, before the ripper opens the
// drive; the setting stays in effect until the disc is changed or the drive
// is reset.

using System;
using Bwg.Logging;
using Bwg.Scsi;

namespace Rayao.Engine
{
    public static class DriveSpeed
    {
        /// <summary>Audio CD 1x data rate in KB/s, the unit SET CD SPEED expects.</summary>
        private const int OneX = 176;

        /// <param name="letter">Drive letter, e.g. 'I'.</param>
        /// <param name="multiplier">Requested speed (4 = 4x). 0 or negative = drive maximum.</param>
        /// <returns>Null on success, otherwise a short human-readable reason.</returns>
        public static string Apply(char letter, int multiplier)
        {
            ushort kbps = multiplier <= 0 ? (ushort)0xFFFF : (ushort)Math.Min(0xFFFE, multiplier * OneX);
            try
            {
                using (var device = new Device(new Logger()))
                {
                    if (!device.Open(letter))
                        return "no se pudo abrir la unidad para fijar velocidad";
                    var st = device.SetCdSpeed(Device.RotationalControl.CLVandNonPureCav, kbps, 0xFFFF);
                    if (st != Device.CommandStatus.Success)
                        return "la unidad rechazó el cambio de velocidad (" + st + ")";
                    return null;
                }
            }
            catch (Exception ex)
            {
                return ex.Message;
            }
        }
    }
}
