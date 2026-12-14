using MediaBrowser.Common.Plugins;
using MediaBrowser.Model.Plugins;

namespace Emby.Plugins.MultiWindow;

public sealed class Plugin : BasePlugin, IHasWebPages
{
    public override Guid Id { get; } = new("76066e7c-6b6d-408e-8ce8-9afd7b6a2d02");
    public override string Name => "Emby Multi Window";
    public override string Description => "每个窗口同时播放最多四路 Emby 视频，满四路后自动新建窗口。";

    public IEnumerable<PluginPageInfo> GetPages()
    {
        // Emby Web excludes user-menu pages from its installed plugins screen.
        foreach (var userMenu in new[] { false, true })
        {
            yield return new PluginPageInfo
            {
                Name = userMenu ? "multiwindowuser" : "multiwindow",
                EmbeddedResourcePath = "Emby.Plugins.MultiWindow.dashboard.html",
                DisplayName = "多画面播放",
                MenuIcon = "view_module",
                EnableInMainMenu = !userMenu,
                EnableInUserMenu = userMenu,
                MenuSection = "server"
            };
        }
        yield return new PluginPageInfo
        {
            Name = "multiwindowlauncher",
            EmbeddedResourcePath = "Emby.Plugins.MultiWindow.dashboard.js",
            IsMainConfigPage = false
        };
    }
}
