// Emby Web opens the player synchronously on the original click. Only a live,
// same-origin player can receive the current user's session, directly in memory.
(() => {
    'use strict';
    if (window !== window.top || window.EmbyMultiWindowBridge ||
        new URLSearchParams(location.search).has('embyMultiWindow')) return;

    const handles = new Map();
    const waiters = new Set();
    const randomName = () => 'mw-' + Array.from(crypto.getRandomValues(new Uint32Array(4)),
        value => value.toString(16).padStart(8, '0')).join('');

    // Decide before any await. Opening a popup after an asynchronous "full"
    // reply loses the original tap on browsers with strict popup blocking.
    function needsWindow(handle, itemId) {
        const items = handle.target.EmbyMultiWindowPlayer?.items() || [];
        const ids = new Set(items.map(slot => String(slot.item.Id)));
        for (const request of handle.pending) ids.add(String(request.itemId));
        // Let the receiving player reject duplicates even if all panes are full.
        return ids.size >= 4 && (itemId == null || !ids.has(String(itemId)));
    }

    function openPlayer(options, fresh) {
        const {url, key, itemId, fromPicker, standalone} = options;
        const last = handles.get(key);
        let name = last?.name;
        // Returning to the full picker focuses its own window. Keep sending
        // subsequent picks to its child, not back to the four original panes.
        if (!fromPicker) {
            try { name = localStorage.getItem(key) || name; } catch (_) { /* Private mode. */ }
        }
        if (fresh || !/^mw-[a-f0-9]{32}$/.test(name)) name = randomName();
        const handle = last?.name === name && !last.target.closed ? last :
            {name, target: window.open('', name), pending: new Set(), extraWindow: !!(fresh || fromPicker || last?.extraWindow)};
        const {target} = handle;
        if (!target) throw new Error('请允许此 Emby 网站打开弹窗后重试。');
        let replace = false;
        try {
            if (target.location.href === 'about:blank') {
                if (!handle.opening) {
                    target.location.replace(url.href + (standalone ? '#from-player' : '#from-emby'));
                    handle.opening = true;
                }
            } else if (target.location.origin !== url.origin || target.location.pathname !== url.pathname) {
                replace = true;
            }
            replace ||= target === window || needsWindow(handle, itemId);
        } catch (_) {
            replace = true;
        }
        if (replace) {
            if (!fresh) return openPlayer(options, true);
            throw new Error('无法打开同一服务器的多画面播放器。');
        }
        handles.set(key, handle);
        if (!standalone) {
            try { localStorage.setItem(key, name); } catch (_) { /* The tab still has its own handle. */ }
        }
        try { target.focus(); } catch (_) { /* Some mobile browsers handle focus themselves. */ }
        return handle;
    }

    // A foreground player can wake the opener even when mobile background
    // timers are throttled. Messages carry no credentials or playback data.
    window.addEventListener('message', event => {
        if (event.origin !== location.origin || event.data !== 'emby-multiwindow-ready') return;
        for (const waiter of waiters) if (event.source === waiter.target) waiter.wake();
    });

    function waitForPlayer(target) {
        return new Promise(resolve => {
            const waiter = {target, wake() {
                clearTimeout(timer);
                waiters.delete(waiter);
                resolve();
            }};
            const timer = setTimeout(waiter.wake, 150);
            waiters.add(waiter);
        });
    }

    async function deliver({url, userId, serverId, getToken, itemId, positionTicks, newWindow, fromPicker, standalone}) {
        const token = getToken();
        if (!userId || !serverId || !token) throw new Error('请先登录 Emby。');
        if (url.origin !== location.origin || !/\/MultiWindow\/index\.html$/i.test(url.pathname)) {
            throw new Error('请在当前 Emby 服务器的网页中使用多画面。');
        }
        url.search = url.hash = url.username = url.password = '';
        const key = 'multiwindow:target:' + url.pathname + ':' + serverId + ':' + userId;
        const handle = openPlayer({url, key, itemId, fromPicker, standalone}, newWindow);
        const {target} = handle;
        const request = {itemId};
        if (itemId != null) handle.pending.add(request);
        const started = Date.now();
        try {
            while (!target.closed) {
                if (target.location.origin === url.origin && target.location.pathname === url.pathname &&
                    typeof target.EmbyMultiWindowReceive === 'function') {
                    handle.opening = false;
                    if (getToken() !== token) throw new Error('Emby 账号已切换，请重试。');
                    return await target.EmbyMultiWindowReceive({
                        serverId, userId, token, itemId, positionTicks, extraWindow: handle.extraWindow
                    });
                }
                if (Date.now() - started > 20000) throw new Error('连接多画面窗口超时，请刷新后重试。');
                await waitForPlayer(target);
            }
            throw new Error('多画面窗口已关闭。');
        } finally {
            handle.pending.delete(request);
        }
    }

    async function send({client, itemId = null, positionTicks = null, newWindow = false}) {
        const userId = client?.getCurrentUserId?.();
        const serverId = client?.serverId?.();
        if (!userId || !serverId) throw new Error('请先登录 Emby。');
        return deliver({
            url: new URL(client.getUrl('MultiWindow/index.html'), location.href),
            userId, serverId, itemId, positionTicks, newWindow,
            getToken: () => client === window.ApiClient && client.getCurrentUserId() === userId &&
                client.serverId() === serverId && client.accessToken()
        });
    }

    function sendFromPicker({userId, serverId, getToken, standalone, itemId = null}) {
        return deliver({
            url: new URL(location.href), userId, serverId, getToken, standalone,
            itemId, fromPicker: true, newWindow: itemId == null
        });
    }

    window.EmbyMultiWindowBridge = {send, sendFromPicker};
})();
