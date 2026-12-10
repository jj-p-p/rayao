// Transport security of the network traffic that CUETools' DLLs generate.
//
// AccurateRip answers are the only authenticated reference data the engine has, and the
// vendored CUETools.AccurateRip.dll asks for them over plain http://. The DLL builds its
// requests with WebRequest.Create, so registering a longer URL prefix makes the framework
// hand those requests to a creator that upgrades them to https, with no rebuild of the DLL.
// Certificate validation is never touched: nothing in the engine may assign
// ServicePointManager.ServerCertificateValidationCallback (the self-test checks it).
//
// CTDB (db.cuetools.net) does not accept TLS connections, so nothing can protect it here;
// its answers are never presented as verified on their own (see Verdict.cs).

using System;
using System.Net;

namespace Rayao.Engine
{
    internal static class NetSecurity
    {
        private const string AccurateRipHost = "www.accuraterip.com";
        private static bool _done;

        /// <summary>Idempotent; call once at startup, before any CUETools code runs.</summary>
        internal static void Initialize()
        {
            if (_done) return;
            _done = true;

            // Never SSL 3, TLS 1.0 or 1.1. The OS default would also be fine on current Windows, but
            // an explicit floor survives a machine with legacy protocols enabled.
            var protocols = SecurityProtocolType.Tls12;
            try
            {
                // Tls13 exists from .NET Framework 4.8; the net472 reference assemblies lack the name.
                ServicePointManager.SecurityProtocol = protocols | (SecurityProtocolType)12288;
            }
            catch (NotSupportedException)
            {
                ServicePointManager.SecurityProtocol = protocols;
            }

            WebRequest.RegisterPrefix("http://" + AccurateRipHost + "/", new AccurateRipHttps());
        }

        /// <summary>http://www.accuraterip.com/... becomes https://...; any other URL is returned as is.</summary>
        internal static Uri UpgradeAccurateRip(Uri uri)
        {
            if (uri.Scheme != Uri.UriSchemeHttp || !uri.IsDefaultPort ||
                !string.Equals(uri.Host, AccurateRipHost, StringComparison.OrdinalIgnoreCase))
                return uri;
            return new UriBuilder(uri) { Scheme = Uri.UriSchemeHttps, Port = 443 }.Uri;
        }

        /// <summary>Every URI the creator handed out, after the upgrade (the self-test reads it).</summary>
        internal static readonly System.Collections.Generic.List<Uri> Upgraded = new System.Collections.Generic.List<Uri>();

        /// <summary>Test seam: answers the upgraded request instead of the network. Null in production.</summary>
        internal static Func<Uri, WebRequest> TestRequestFactory;

        private sealed class AccurateRipHttps : IWebRequestCreate
        {
            public WebRequest Create(Uri uri)
            {
                var upgraded = UpgradeAccurateRip(uri);
                lock (Upgraded) Upgraded.Add(upgraded);
                var factory = TestRequestFactory;
                if (factory != null) return factory(upgraded);
                // The https prefix is the framework's own HttpWebRequest, which validates the certificate.
                return WebRequest.Create(upgraded);
            }
        }
    }
}
