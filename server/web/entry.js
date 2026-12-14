// Runs in Emby Web. The separate player page never loads this entry point.
(() => {
    'use strict';

    function hasOtherEntry() {
        return typeof window.__embyMultiWindowPrepareWindow === 'function' ||
            document.getElementById('emby-multiwindow-launcher') ||
            document.getElementsByClassName('emby-multiwindow-detail-button').length > 0;
    }

    if (window !== window.top || window.__embyMultiWindowServerEntry || hasOtherEntry() ||
        (document.currentScript?.src && new URL(document.currentScript.src).origin !== location.origin) ||
        new URLSearchParams(location.search).has('embyMultiWindow') ||
        typeof window.EmbyMultiWindowBridge?.send !== 'function') return;
    window.__embyMultiWindowServerEntry = true;

    const events = new AbortController();
    const details = new WeakMap();
    const launcher = makeButton('加入多画面', true);
    const detail = makeButton('加入更多画面', false);
    const toast = document.createElement('div');
    toast.id = 'emby-mw-server-toast';
    toast.setAttribute('role', 'status');
    let manager, loadingManager, selected, refreshTimer, toastTimer;

    function makeButton(label, playing) {
        const button = document.createElement('button');
        button.type = 'button';
        if (playing) button.id = 'emby-mw-server-launcher';
        else button.className = 'emby-mw-server-detail-button raised detailButton';
        button.textContent = label;
        button.title = label + '，满四路自动新建窗口，按住 Shift 可随时新建';
        button.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();
            send(button, playing, event.shiftKey);
        });
        return button;
    }

    function overlay() {
        const full = document.fullscreenElement || document.webkitFullscreenElement;
        return full?.localName === 'video' ? null : full || document.body;
    }

    function notify(message) {
        if (events.signal.aborted) return;
        toast.textContent = message;
        overlay()?.appendChild(toast);
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => toast.remove(), 4000);
    }

    function visible(element) {
        return element.isConnected && element.getClientRects().length &&
            getComputedStyle(element).visibility === 'visible';
    }

    function playingVideo() {
        return Array.from(overlay()?.querySelectorAll('video') || []).find(video =>
            (video.currentSrc || video.src || video.readyState > 0) && visible(video));
    }

    function isVideo(item) {
        return item?.Id != null && !item.IsFolder && item.PlayAccess !== 'None' && item.Type !== 'TvChannel' &&
            (item.MediaType === 'Video' || ['Movie', 'Episode', 'Video', 'MusicVideo', 'Trailer'].includes(item.Type));
    }

    // Emby 4.9 exposes both of these values in ticks, including the transcode offset.
    function currentTicks(player, video) {
        for (const method of ['getCurrentTicks', 'currentTime']) {
            try {
                const value = manager[method]?.(player);
                if (Number.isFinite(value) && value >= 0) return Math.round(value);
            } catch (_) { /* Some players have no position while loading. */ }
        }
        return Math.max(0, Math.round(video.currentTime * 10000000) || 0);
    }

    async function send(button, playing, newWindow) {
        if (hasOtherEntry()) return stop();
        if (events.signal.aborted || button.disabled) return;
        button.disabled = true;
        try {
            const client = window.ApiClient;
            let player, itemId, positionTicks = null;
            if (playing) {
                const video = playingVideo();
                player = manager?.getCurrentPlayer?.();
                const item = manager?.currentItem?.(player);
                if (!video || !isVideo(item)) throw new Error('请等影片开始播放后再试。');
                itemId = String(item.Id);
                positionTicks = currentTicks(player, video);
            } else {
                const host = detail.parentElement;
                if (!selected || !host || !visible(host) || selected !== lookup(host, client)) {
                    throw new Error('影片已切换，请稍后重试。');
                }
                itemId = selected.id;
            }
            // No await before send. Mobile browsers require the original user gesture.
            await window.EmbyMultiWindowBridge.send({client, itemId, positionTicks, newWindow});
            if (player && window.ApiClient === client) {
                try {
                    if (manager.getCurrentPlayer() === player && String(manager.currentItem(player)?.Id) === itemId &&
                        manager.isPlaying(player)) await manager.pause(player);
                } catch (_) { /* The original player may already have closed. */ }
            }
            notify('已发送到多画面窗口。');
        } catch (error) {
            notify(error?.message || '加入多画面失败，请重试。');
        } finally {
            button.disabled = false;
        }
    }

    function routeId() {
        const match = /[?&](?:id|itemid)=([^&#]+)/i.exec(location.hash) ||
            /[?&](?:id|itemid)=([^&#]+)/i.exec(location.search);
        try { return match && decodeURIComponent(match[1]); } catch (_) { return null; }
    }

    function remember(event) {
        const item = event.detail?.item;
        const view = event.target.closest?.('.itemView') || event.target;
        if (item?.Id == null || event.detail.signal?.aborted) return;
        const id = String(item.Id);
        const current = routeId();
        if (current && current !== id) return;
        const client = window.ApiClient;
        details.set(view, {id, route: location.href, client, user: client?.getCurrentUserId?.(), video: isVideo(item)});
        schedule();
    }

    // itemshow can run before the loader or be skipped when restoring a cached view.
    function lookup(host, client) {
        const view = host.closest('.itemView') || host.parentElement;
        const id = routeId() || view.getAttribute('data-itemid');
        const user = client?.getCurrentUserId?.();
        const previous = details.get(view);
        if (previous && previous.client === client && previous.user === user && previous.route === location.href &&
            (!id || previous.id === id) && (!previous.retryAt || previous.retryAt > Date.now())) return previous;
        if (!user || !id || !/^[\w-]+$/.test(id) || typeof client.getItem !== 'function') return null;
        const request = {id, route: location.href, client, user, video: false};
        details.set(view, request);
        Promise.resolve().then(() => client.getItem(user, id)).then(item => {
            if (details.get(view) !== request || events.signal.aborted) return;
            if (request.route !== location.href || client !== window.ApiClient) {
                details.delete(view);
                return;
            }
            request.video = String(item?.Id) === id && isVideo(item);
            schedule();
        }).catch(() => { request.retryAt = Date.now() + 10000; });
        return request;
    }

    async function preloadManager() {
        if (manager || loadingManager || typeof window.Emby?.importModule !== 'function') return;
        loadingManager = true;
        try {
            const module = await Promise.resolve().then(() => window.Emby.importModule('playbackManager'))
                .catch(() => window.Emby.importModule('./modules/common/playback/playbackmanager.js'));
            manager = module?.default || module;
        } catch (_) { /* Emby may still be starting. */ }
        finally { loadingManager = false; }
    }

    function mount(node, parent) {
        if (!parent) node.remove();
        else if (node.parentElement !== parent) parent.appendChild(node);
    }

    function updateLauncher(client) {
        const parent = client && playingVideo() ? overlay() : null;
        mount(launcher, parent);
        if (!parent) return;
        // Leave the seek bar, subtitles and fullscreen controls reachable.
        const controls = parent.querySelector('.videoOsdBottom:not(.hide):not(.videoOsdBottom-hidden)');
        const inset = controls && visible(controls) ?
            Math.min(innerHeight / 2, innerHeight - controls.getBoundingClientRect().top + 8) : 0;
        launcher.style.setProperty('--mw-controls', Math.max(0, Math.ceil(inset)) + 'px');
    }

    function refresh() {
        refreshTimer = null;
        if (hasOtherEntry()) return stop();
        const client = window.ApiClient;
        let host;
        selected = null;
        if (client && document.body) {
            preloadManager();
            host = Array.from(document.querySelectorAll('.mainDetailButtons')).find(visible);
            if (host) selected = lookup(host, client);
        }
        mount(detail, selected?.video ? host : null);
        updateLauncher(client);
    }

    function schedule() {
        if (!events.signal.aborted && !refreshTimer) refreshTimer = setTimeout(refresh, 80);
    }

    function stop() {
        events.abort();
        observer.disconnect();
        clearInterval(poll);
        clearTimeout(refreshTimer);
        clearTimeout(toastTimer);
        for (const node of [launcher, detail, toast]) node.remove();
    }

    // Yield before the next paint even to older userscripts and the Chrome extension.
    const observer = new MutationObserver(() => hasOtherEntry() ? stop() : schedule());
    observer.observe(document, {
        subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'hidden', 'src']
    });
    const poll = setInterval(schedule, 2000);
    window.addEventListener('emby-multiwindow-userscript-ready', stop, {signal: events.signal});
    for (const event of ['hashchange', 'popstate', 'pageshow', 'resize']) {
        window.addEventListener(event, schedule, {signal: events.signal});
    }
    document.addEventListener('itemshow', remember, {capture: true, signal: events.signal});
    for (const event of ['viewshow', 'loadedmetadata', 'play', 'emptied', 'fullscreenchange', 'webkitfullscreenchange']) {
        document.addEventListener(event, schedule, {capture: true, signal: events.signal});
    }
    schedule();
})();
