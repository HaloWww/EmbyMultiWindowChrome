using MediaBrowser.Controller.Api;
using MediaBrowser.Controller.Net;
using MediaBrowser.Model.Services;

namespace Emby.Plugins.MultiWindow;

[Route("/MultiWindow/{ResourceName}", "GET")]
[Unauthenticated]
public sealed class GetMultiWindowAsset
{
    public string ResourceName { get; set; } = string.Empty;
}

public sealed class MultiWindowService : BaseApiService
{
    // Only the bundled client is public. All library and playback calls go to Emby.
    public object? Get(GetMultiWindowAsset request)
    {
        var contentType = request.ResourceName switch
        {
            "index.html" => "text/html; charset=utf-8",
            "landscape.svg" => "image/svg+xml",
            "app.css" or "player.css" or "entry.css" => "text/css; charset=utf-8",
            "app.js" or "cache.js" or "guard.js" or "playback.js" or "player.js" or "portraitfit.js" or "original-clip.js"
                or "hls.js" or "hls.worker.js" or "entry.js" or "bridge.js"
                => "text/javascript; charset=utf-8",
            "HLS-LICENSE.txt" => "text/plain; charset=utf-8",
            _ => null
        };
        if (contentType is null)
        {
            Request.Response.StatusCode = 404;
            return null;
        }

        var resource = typeof(Plugin).Assembly.GetManifestResourceStream("MultiWindow.Web." + request.ResourceName)
            ?? throw new InvalidOperationException("Missing bundled asset: " + request.ResourceName);
        // GetResult adds no-store headers so a DLL upgrade cannot mix client versions.
        return ResultFactory.GetResult(Request, resource, contentType, new Dictionary<string, string>
        {
            ["X-Content-Type-Options"] = "nosniff",
            ["Referrer-Policy"] = "no-referrer"
        });
    }
}
