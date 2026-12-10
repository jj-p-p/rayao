// The only way the engine downloads a cover.
//
// The cover URL comes from the CTDB answer (served over plain HTTP, so forgeable on
// the path) or from the UI. It is therefore treated as hostile: https only, an explicit
// host allowlist, no redirect followed without validating every hop, a hard size cap
// counted as bytes are read, an overall deadline, and a check of the image signature.

using System;
using System.Diagnostics;
using System.IO;
using System.Net;

namespace Rayao.Engine
{
    /// <summary>A download the engine refuses. Nothing from it is used.</summary>
    public sealed class FetchRefusedException : Exception
    {
        public FetchRefusedException(string message) : base(message) { }
    }

    internal static class CoverFetch
    {
        public const int MaxBytes = 12 * 1024 * 1024;
        public const int DeadlineMs = 30000;
        private const int MaxHops = 5;

        /// <summary>
        /// Hosts a cover may come from: Cover Art Archive and the Internet Archive it
        /// redirects to (ADR-0013). Both serve HTTPS, so http:// URLs are upgraded.
        /// </summary>
        private static bool HostAllowed(string host)
        {
            return host == "coverartarchive.org" || host == "archive.org" || host.EndsWith(".archive.org", StringComparison.Ordinal);
        }

        /// <summary>The https URL to fetch, or a FetchRefusedException.</summary>
        internal static Uri ValidateCoverUrl(string url)
        {
            Uri u;
            if (string.IsNullOrWhiteSpace(url) || !Uri.TryCreate(url.Trim(), UriKind.Absolute, out u))
                throw new FetchRefusedException("La URL de la carátula no es válida.");
            if (u.Scheme != Uri.UriSchemeHttps && u.Scheme != Uri.UriSchemeHttp)
                throw new FetchRefusedException("La carátula solo puede venir por https (esquema recibido: " + u.Scheme + ").");
            if (!string.IsNullOrEmpty(u.UserInfo))
                throw new FetchRefusedException("La URL de la carátula no puede llevar usuario ni clave.");
            if (u.HostNameType != UriHostNameType.Dns)
                throw new FetchRefusedException("La URL de la carátula apunta a una dirección IP, no a un host permitido.");
            string host = u.Host;
            if (!HostAllowed(host))
                throw new FetchRefusedException("La carátula viene de un host que Rayao no usa: " + host + ".");
            int port = u.Scheme == Uri.UriSchemeHttps ? u.Port : (u.IsDefaultPort ? 443 : -1);
            if (port != 443)
                throw new FetchRefusedException("La URL de la carátula usa un puerto no estándar.");
            return new UriBuilder(Uri.UriSchemeHttps, host, 443, u.AbsolutePath, u.Query).Uri;
        }

        internal static string MimeOf(byte[] b)
        {
            if (b != null && b.Length > 3 && b[0] == 0xFF) return "image/jpeg";
            if (b != null && b.Length > 3 && b[0] == 0x89) return "image/png";
            return "image/webp";
        }

        internal static bool LooksLikeImage(byte[] b)
        {
            if (b == null || b.Length < 12) return false;
            bool jpeg = b[0] == 0xFF && b[1] == 0xD8 && b[2] == 0xFF;
            bool png = b[0] == 0x89 && b[1] == 'P' && b[2] == 'N' && b[3] == 'G' && b[4] == 0x0D && b[5] == 0x0A && b[6] == 0x1A && b[7] == 0x0A;
            bool webp = b[0] == 'R' && b[1] == 'I' && b[2] == 'F' && b[3] == 'F' && b[8] == 'W' && b[9] == 'E' && b[10] == 'B' && b[11] == 'P';
            return jpeg || png || webp;
        }

        /// <summary>
        /// Downloads an image. <paramref name="validate"/> is the allowlist (production's by
        /// default; the self-test injects a loopback one for its fake server).
        /// </summary>
        internal static byte[] Fetch(string url, Func<string, Uri> validate = null, int maxBytes = MaxBytes, int deadlineMs = DeadlineMs)
        {
            validate = validate ?? ValidateCoverUrl;
            var clock = Stopwatch.StartNew();
            Uri current = validate(url);
            for (int hop = 0; hop <= MaxHops; hop++)
            {
                int left = deadlineMs - (int)clock.ElapsedMilliseconds;
                if (left <= 0) throw new FetchRefusedException("La descarga de la carátula tardó demasiado.");
                var req = (HttpWebRequest)WebRequest.Create(current);
                req.AllowAutoRedirect = false;
                req.UserAgent = Session.UserAgent;
                req.Timeout = Math.Min(10000, left);
                req.ReadWriteTimeout = Math.Min(10000, left);
                req.AutomaticDecompression = DecompressionMethods.None;
                HttpWebResponse res;
                try { res = (HttpWebResponse)req.GetResponse(); }
                catch (WebException ex) when (ex.Response is HttpWebResponse)
                {
                    res = (HttpWebResponse)ex.Response; // 3xx/4xx handled below
                }
                catch (WebException ex)
                {
                    throw new FetchRefusedException("No se pudo descargar la carátula: " + ex.Message);
                }
                using (res)
                {
                    int code = (int)res.StatusCode;
                    if (code >= 300 && code < 400)
                    {
                        string location = res.Headers["Location"];
                        if (string.IsNullOrEmpty(location))
                            throw new FetchRefusedException("Redirección sin destino al descargar la carátula.");
                        Uri next;
                        if (!Uri.TryCreate(current, location, out next))
                            throw new FetchRefusedException("Redirección inválida al descargar la carátula.");
                        current = validate(next.AbsoluteUri);
                        continue;
                    }
                    if (code != 200)
                        throw new FetchRefusedException("La descarga de la carátula respondió " + code + ".");
                    if (res.ContentLength > maxBytes)
                        throw new FetchRefusedException("La carátula supera el máximo de " + (maxBytes / (1024 * 1024)) + " MiB.");
                    var body = ReadCapped(res.GetResponseStream(), maxBytes, clock, deadlineMs);
                    if (!LooksLikeImage(body))
                        throw new FetchRefusedException("Lo descargado no es una imagen JPEG, PNG ni WebP.");
                    return body;
                }
            }
            throw new FetchRefusedException("Demasiadas redirecciones al descargar la carátula.");
        }

        private static byte[] ReadCapped(Stream stream, int maxBytes, Stopwatch clock, int deadlineMs)
        {
            using (var ms = new MemoryStream())
            {
                var buffer = new byte[32 * 1024];
                int n;
                while ((n = ReadWithin(stream, buffer, clock, deadlineMs)) > 0)
                {
                    if (ms.Length + n > maxBytes)
                        throw new FetchRefusedException("La carátula supera el máximo de " + (maxBytes / (1024 * 1024)) + " MiB.");
                    ms.Write(buffer, 0, n);
                    if (clock.ElapsedMilliseconds > deadlineMs)
                        throw new FetchRefusedException("La descarga de la carátula tardó demasiado.");
                }
                return ms.ToArray();
            }
        }

        private static int ReadWithin(Stream stream, byte[] buffer, Stopwatch clock, int deadlineMs)
        {
            try { return stream.Read(buffer, 0, buffer.Length); }
            catch (IOException ex)
            {
                throw new FetchRefusedException("Se cortó la descarga de la carátula: " + ex.Message);
            }
        }
    }
}
