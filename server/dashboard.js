define([], function () {
    'use strict';

    return function (view) {
        var page = view.matches('.multiWindowLauncher') ? view : view.querySelector('.multiWindowLauncher');
        if (!page) return;
        var link = page.querySelector('.mwLaunch');
        var address = page.querySelector('.mwAddress');
        var hint = page.querySelector('.mwHint');
        var web = page.querySelector('.mwWebFallback');
        var webLabel = link.textContent;
        var webHint = hint.textContent;

        function updateMode() {
            // Only an enabled userscript exposes this hook. The extension shares its DOM markers.
            var prepare = window.__embyMultiWindowPrepareWindow;
            var enabled = typeof prepare === 'function';
            link.textContent = enabled ? '打开油猴播放器' : webLabel;
            hint.textContent = enabled
                ? '已启用油猴版。在影片详情页点击「加入更多画面」即可添加影片。按住 Shift 点击下方按钮可新建窗口。'
                : webHint;
            // Emby Web's .emby-button display rule overrides the HTML hidden attribute.
            web.style.display = enabled ? '' : 'none';
            return enabled ? prepare : null;
        }

        try {
            var client = typeof this.getApiClient === 'function'
                ? this.getApiClient()
                : window.ApiClient || window.ConnectionManager.currentApiClient();
            var url = new URL(client.getUrl('MultiWindow/index.html'), window.location.href);
            if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Invalid server URL');
            url.username = url.password = url.search = url.hash = '';
            link.href = web.href = address.value = url.href;
            updateMode();
            view.addEventListener('viewshow', updateMode);
            link.addEventListener('click', function (event) {
                if (event.defaultPrevented) return;
                // Check again on the user gesture. Do not open the web player as well.
                var prepare = updateMode();
                if (!prepare) {
                    if (!window.EmbyMultiWindowBridge || client !== window.ApiClient || url.origin !== location.origin) return;
                    event.preventDefault();
                    event.stopPropagation();
                    window.EmbyMultiWindowBridge.send({client: client, newWindow: event.shiftKey === true})
                        .catch(function (error) {
                            hint.textContent = error.message || '无法打开多画面窗口。';
                            web.style.display = '';
                        });
                    return;
                }
                event.preventDefault();
                event.stopPropagation();
                try {
                    if (prepare.call(window, event.shiftKey === true)) return;
                } catch (_) {
                    // The browser may have blocked the popup, or it may already be open.
                }
                hint.textContent = '未能确认油猴播放器已打开。请允许此网站弹出窗口后重试，或在此页使用网页版。';
            });
            link.style.display = '';
            address.addEventListener('click', function () { address.select(); });
        } catch (error) {
            page.querySelector('.mwError').hidden = false;
        }
    };
});
