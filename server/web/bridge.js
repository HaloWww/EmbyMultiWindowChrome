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

    function openPlayer(url, key, fresh) {
        let name = handles.get(key);
        try { name = localStorage.getItem(key) || name; } catch (_) { /* Private mode. */ }
        if (fresh || !/^mw-[a-f0-9]{32}$/.test(name)) name = randomName();
        const target = window.open('', name);
        if (!target) throw new Error('请允许此 Emby 网站打开弹窗后重试。');
        try {
            if (target.location.href === 'about:blank') {
                target.location.replace(url.href + '#from-emby');
            } else if (target.location.origin !== url.origin || target.location.pathname !== url.pathname) {
                throw new Error();
            }
        } catch (_) {
            if (!fresh) return openPlayer(url, key, true);
            throw new Error('无法打开同一服务器的多画面播放器。');
        }
        handles.set(key, name);
        try { localStorage.setItem(key, name); } catch (_) { /* The tab still has its own handle. */ }
        try { target.focus(); } catch (_) { /* Some mobile browsers handle focus themselves. */ }
        return target;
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

    async function send({client, itemId = null, positionTicks = null, newWindow = false}) {
        const userId = client?.getCurrentUserId?.();
        const serverId = client?.serverId?.();
        if (!userId || !serverId || !client.accessToken()) throw new Error('请先登录 Emby。');
        const url = new URL(client.getUrl('MultiWindow/index.html'), location.href);
        if (url.origin !== location.origin || !/\/MultiWindow\/index\.html$/i.test(url.pathname)) {
            throw new Error('请在当前 Emby 服务器的网页中使用多画面。');
        }
        url.search = url.hash = url.username = url.password = '';
        const key = 'multiwindow:target:' + url.pathname + ':' + serverId + ':' + userId;
        const target = openPlayer(url, key, newWindow);
        const started = Date.now();
        while (!target.closed) {
            if (target.location.origin === url.origin && target.location.pathname === url.pathname &&
                typeof target.EmbyMultiWindowReceive === 'function') {
                if (client !== window.ApiClient || client.getCurrentUserId() !== userId ||
                    client.serverId() !== serverId || !client.accessToken()) {
                    throw new Error('Emby 账号已切换，请重试。');
                }
                return target.EmbyMultiWindowReceive({
                    serverId, userId, token: client.accessToken(), itemId, positionTicks
                });
            }
            if (Date.now() - started > 20000) throw new Error('连接多画面窗口超时，请刷新后重试。');
            await waitForPlayer(target);
        }
        throw new Error('多画面窗口已关闭。');
    }

    window.EmbyMultiWindowBridge = {send};
})();
