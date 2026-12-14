// Bundled by tools/build-userscript.cjs inside a private userscript scope.
const namespace = 'embyMultiWindow.userscript.';
const listeners = [];
const runtimeListeners = [];
function newId() {
    if (typeof crypto.randomUUID === 'function') { return crypto.randomUUID(); }
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}
const playerId = new URL(location.href).searchParams.get('embyMultiWindowId') || newId();
const mode = new URL(location.href).searchParams.get('embyMultiWindow');
const localWindows = new Map();
const pendingJoins = new Map();
const joinTimeoutMs = 25000;
const requestKey = id => namespace + 'request.embyMultiWindow.pending.' + id;
let workerUrl = null;
let entryActivated = false;
let panes = [];
const extraWindow = mode === 'player' && !!getStored('window.' + playerId, null)?.extraWindow;

function getStored(key, fallback) { return GM_getValue(namespace + key, fallback); }
function setStored(key, value) { GM_setValue(namespace + key, value); }
function readSettings() { return getStored('settings', {}); }
function siteAllowed(url) {
    const defaults = ['http://localhost', 'https://localhost', 'http://127.0.0.1', 'https://127.0.0.1', 'http://192.168.8.10:8096'];
    return (readSettings().allowedSites || defaults).some(site => {
        try {
            const configured = new URL(site), page = new URL(url);
            return configured.protocol === page.protocol && (!configured.port || configured.port === page.port) &&
                (configured.hostname === page.hostname || configured.hostname.startsWith('*.') &&
                    (page.hostname === configured.hostname.slice(2) || page.hostname.endsWith(configured.hostname.slice(1))));
        } catch (_) { return false; }
    });
}

function popupUrl(kind, id) {
    const url = new URL(location.href);
    url.searchParams.set('embyMultiWindow', kind);
    url.searchParams.set('embyMultiWindowId', id);
    url.hash = '';
    return url.href;
}

function playerAvailable(id) {
    if (!id) { return false; }
    const popup = localWindows.get(id);
    if (popup && popup.closed) {
        localWindows.delete(id);
        GM_deleteValue(namespace + 'window.' + id);
        return false;
    }
    const entry = getStored('window.' + id, null);
    // An open local tab can have its heartbeat throttled in the background.
    // A missing record means pagehide ran (e.g. the player navigated away).
    return !!entry && ((popup && !entry.opening) || Date.now() - entry.seen < 15000);
}

function needsWindow(id, itemId) {
    const occupied = getStored('window.' + id, null)?.panes || [];
    if (itemId != null && occupied.some(pane =>
        pane.origin === location.origin && pane.itemId === String(itemId))) return false;
    const requests = new Set(occupied.map(pane => pane.requestId));
    for (const key of GM_listValues()) {
        if (!key.startsWith(namespace + 'request.')) continue;
        const request = GM_getValue(key);
        if (request?.targetWindowId !== id) continue;
        if (Date.now() - request.created <= (request.payload?.confirmJoin ? joinTimeoutMs : 120000)) {
            requests.add(request.payload.requestId);
        }
    }
    return requests.size >= 4;
}

function prepareWindow(newWindow, kind = 'player', itemId) {
    const active = getStored('activePlayer', null);
    const hasPlayer = kind === 'player' && playerAvailable(active);
    if (hasPlayer && !newWindow && !needsWindow(active, itemId)) {
        const popup = localWindows.get(active);
        if (popup) { popup.focus(); }
        else { setStored('focusSignal', {id: active, nonce: newId()}); }
        return active;
    }
    const id = newId();
    const settings = readSettings();
    // Called synchronously by the click handler, before PlaybackInfo awaits.
    const popup = window.open(popupUrl(kind, id), 'emby-multiwindow-' + id,
        'popup=yes,width=' + (settings.windowWidth || 1100) + ',height=' + (settings.windowHeight || 720));
    if (!popup) { throw new Error('弹窗被拦截，请允许此 Emby 网站打开弹窗。'); }
    if (kind === 'player') {
        // Reserve the id before the first heartbeat, including for other tabs.
        localWindows.set(id, popup);
        setStored('window.' + id, {seen: Date.now(), origin: location.origin, opening: true, extraWindow: hasPlayer});
        setStored('activePlayer', id);
    }
    popup.focus();
    return id;
}

// GM exposes the raw header block, including headers a fetch Response would
// normally hide. Only copy metadata used to identify and validate media.
function gmMediaHeaders(raw) {
    const headers = new Headers();
    for (const line of (raw || '').split(/\r?\n/)) {
        const match = /^(accept-ranges|content-(?:range|length|type|encoding)|etag|last-modified):\s*(.*)$/i.exec(line);
        if (match) headers.set(match[1], match[2]);
    }
    return headers;
}

function gmFetch(url, options = {}) {
    return new Promise((resolve, reject) => {
        const headers = new Headers(options.headers || {});
        const ranged = headers.has('range');
        const limit = options.maxResponseBytes;
        if (limit != null && (!Number.isSafeInteger(limit) || limit < 0)) {
            throw new RangeError('无效的下载大小上限');
        }
        let request, done = false, cancelled = false;
        const signal = options.signal;
        function finish(error, response) {
            if (done) return;
            done = true;
            signal?.removeEventListener('abort', abort);
            if (error) reject(error);
            else resolve(response);
        }
        function cancel(error) {
            if (done) return;
            cancelled = true;
            // GM can synchronously fire onabort. Preserve the reason for rejecting.
            finish(error);
            request?.abort();
        }
        function abort() { cancel(new DOMException('Aborted', 'AbortError')); }
        if (signal?.aborted) return abort();

        // Abort at HEADERS_RECEIVED when possible, or at the first progress
        // event over budget if the server omitted Content-Length.
        function checkSize(event) {
            if (done) return false;
            if (ranged && Number(event.status) === 200) {
                cancel(new Error('服务器没有返回指定的字节范围'));
                return false;
            }
            if (limit != null) {
                const raw = event.responseHeaders || '';
                const length = /^content-length:[ \t]*(\d+)/im.exec(raw);
                const part = /^content-range:[ \t]*bytes[ \t]+(\d+)-(\d+)\//im.exec(raw);
                if (event.loaded > limit || event.total > limit ||
                    (length && Number(length[1]) > limit) ||
                    (part && Number(part[2]) - Number(part[1]) + 1 > limit)) {
                    cancel(new RangeError('下载内容超过当前内存上限'));
                    return false;
                }
            }
            return true;
        }
        request = GM_xmlhttpRequest({
            method: options.method || 'GET', url: String(url),
            headers: Object.fromEntries(headers.entries()),
            data: options.body, responseType: 'arraybuffer', anonymous: options.credentials === 'omit',
            timeout: 30000,
            ...(ranged || limit != null ? {onreadystatechange: checkSize, onprogress: checkSize} : {}),
            onload(response) {
                if (!checkSize(response)) return;
                try {
                    const body = response.response;
                    if (limit != null && body?.byteLength > limit) {
                        cancel(new RangeError('下载内容超过当前内存上限'));
                        return;
                    }
                    const result = new Response(body?.byteLength ? body : null, {
                        status: response.status || 502, headers: gmMediaHeaders(response.responseHeaders)
                    });
                    Object.defineProperty(result, 'url', {value: response.finalUrl || String(url)});
                    finish(null, result);
                } catch (error) { finish(error); }
            },
            onerror() { finish(new TypeError('网络请求失败')); },
            ontimeout() { finish(new TypeError('网络请求超时')); },
            onabort() { finish(new DOMException('Aborted', 'AbortError')); }
        });
        if (cancelled) request?.abort();
        if (!done && signal) {
            if (signal.aborted) abort();
            else signal.addEventListener('abort', abort, {once: true});
        }
    });
}

function createGmLoaderClass() {
    return class GmLoader {
        constructor() {
            this.stats = {aborted: false, loaded: 0, total: 0, retry: 0, chunkCount: 0,
                loading: {start: 0, first: 0, end: 0}, parsing: {start: 0, end: 0}, buffering: {start: 0, end: 0}};
        }
        load(context, config, callbacks) {
            this.context = context;
            this.callbacks = callbacks;
            this.controller = new AbortController();
            this.stats.loading.start = performance.now();
            const headers = {};
            if (context.rangeEnd > context.rangeStart) { headers.Range = 'bytes=' + context.rangeStart + '-' + (context.rangeEnd - 1); }
            gmFetch(context.url, {headers, signal: this.controller.signal, credentials: 'omit'})
                .then(async response => {
                    if (!response.ok) { throw {code: response.status, text: 'HTTP ' + response.status}; }
                    const data = context.responseType === 'arraybuffer' ? await response.arrayBuffer() : await response.text();
                    if (this.stats.aborted || !this.callbacks) { return; }
                    this.stats.loading.first = this.stats.loading.end = performance.now();
                    this.stats.loaded = this.stats.total = data.byteLength || data.length;
                    callbacks.onSuccess({url: response.url, data, code: response.status}, this.stats, context, null);
                }).catch(error => {
                    if (!this.stats.aborted && this.callbacks) {
                        callbacks.onError({code: error.code || 0, text: error.text || error.message}, context, null, this.stats);
                    }
                });
        }
        abort() {
            this.stats.aborted = true;
            if (this.controller) { this.controller.abort(); }
            if (this.callbacks && this.callbacks.onAbort) { this.callbacks.onAbort(this.stats, this.context, null); }
        }
        destroy() { this.abort(); this.callbacks = null; }
        getCacheAge() { return null; }
        getResponseHeader() { return null; }
    };
}

function storageArea(kind) {
    return {
        async get(defaults) {
            const values = kind === 'sync' ? readSettings() : getStored('queue.' + playerId, {});
            return defaults === null ? values : Object.assign({}, defaults, values);
        },
        async set(values) {
            const key = 'embyMultiWindow.panes.' + playerId;
            if (kind === 'session' && mode === 'player' && Array.isArray(values[key])) {
                panes = values[key];
                announcePlayer();
                return;
            }
            if (kind !== 'sync') { throw new Error('会话队列只由窗口通信层写入'); }
            setStored('settings', Object.assign({}, readSettings(), values));
        },
        async remove(keys) {
            const names = Array.isArray(keys) ? keys : [keys];
            if (kind === 'sync') {
                const settings = Object.assign({}, readSettings());
                for (const key of names) { delete settings[key]; }
                setStored('settings', settings);
                return;
            }
            for (const key of names) {
                // Every queued request is a distinct GM key, avoiding read/modify/write races.
                GM_deleteValue(namespace + 'request.' + key);
            }
        }
    };
}
const chrome = {
    windows: {getCurrent: async () => ({id: playerId})},
    storage: {sync: storageArea('sync'), session: storageArea('session'),
        onChanged: {addListener: callback => listeners.push(callback)}},
    runtime: {
        getManifest: () => ({version: VERSION}),
        getURL(name) {
            if (name !== 'hls.worker.js') { throw new Error('未知内置资源'); }
            if (!workerUrl) { workerUrl = URL.createObjectURL(new Blob([WORKER_SOURCE], {type: 'text/javascript'})); }
            return workerUrl;
        },
        onMessage: {addListener: callback => runtimeListeners.push(callback)},
        async sendMessage(message) {
            if (message.type === 'EMBY_MULTIWINDOW_NEW_PLAYER') {
                return {ok: true, windowId: prepareWindow(true)};
            }
            if (message.type === 'EMBY_MULTIWINDOW_JOIN_RESULT' && mode === 'player') {
                const requestId = message.requestId;
                const request = GM_getValue(requestKey(requestId));
                // Only the assigned player may acknowledge a still-queued handoff.
                if (request?.targetWindowId !== playerId || request.payload?.confirmJoin !== true) return;
                const ok = message.ok === true;
                const reason = typeof message.error === 'string' ? message.error : '';
                const error = ok ? '' : reason && !/https?:\/\/|api[_-]?key|token|bearer\s/i.test(reason)
                    ? reason : '多画面窗口未能加入影片。';
                setStored('joinResult', {requestId, ok, error});
                return;
            }
            throw new Error('未知窗口消息');
        }
    }
};

// Queue snapshots are synthesized from independent keys for safe concurrent adds.
chrome.storage.session.get = async () => {
    const queue = {};
    for (const key of GM_listValues()) {
        if (!key.startsWith(namespace + 'request.')) { continue; }
        const envelope = GM_getValue(key);
        const maxAge = envelope?.payload?.confirmJoin === true ? joinTimeoutMs : 120000;
        if (!envelope || Date.now() - envelope.created > maxAge) {
            const stopUrl = envelope && envelope.payload && envelope.payload.endpoints && envelope.payload.endpoints.stopEncoding;
            if (stopUrl) { gmFetch(stopUrl, {method: 'POST'}).catch(() => {}); }
            GM_deleteValue(key); continue;
        }
        if (envelope.targetWindowId === playerId) { queue[key.slice((namespace + 'request.').length)] = envelope; }
    }
    return queue;
};
GM_addValueChangeListener(namespace + 'settings', (_, oldValue = {}, newValue = {}) => {
    const changes = {};
    for (const key of new Set([...Object.keys(oldValue), ...Object.keys(newValue)])) {
        if (JSON.stringify(oldValue[key]) !== JSON.stringify(newValue[key])) {
            changes[key] = {oldValue: oldValue[key], newValue: newValue[key]};
        }
    }
    listeners.forEach(callback => callback(changes, 'sync'));
    if (changes.allowedSites) { activateEntry(); }
});

function reportJoin(requestId, ok, error) {
    window.postMessage({source: 'emby-multiwindow-extension', type: 'ADD_VIDEO_RESULT',
        requestId, ok, error}, location.origin);
}

function finishJoin(requestId, ok, error) {
    if (!pendingJoins.has(requestId)) return;
    clearTimeout(pendingJoins.get(requestId));
    pendingJoins.delete(requestId);
    GM_deleteValue(requestKey(requestId));
    if (getStored('joinResult', null)?.requestId === requestId) GM_deleteValue(namespace + 'joinResult');
    reportJoin(requestId, ok, error);
}

// One listener per page, regardless of the number of transfers. An enqueue is
// enough for detail-page requests, but the original player must wait for addPayload.
GM_addValueChangeListener(namespace + 'joinResult', (_, oldValue, result) => {
    if (result) finishJoin(result.requestId, result.ok === true, result.error);
});

function queuePayload(payload) {
    const id = payload.targetPlayerId || prepareWindow(!!payload.openInNewWindow, 'player', payload.item?.Id);
    // PlaybackInfo may finish after the reserved window was closed. Returning
    // success here would incorrectly pause the original Emby video.
    if (!playerAvailable(id)) { throw new Error('多画面窗口已关闭或连接超时，请重新添加。'); }
    payload.extraWindow = !!getStored('window.' + id, null)?.extraWindow;
    const requestId = payload.requestId;
    if (payload.confirmJoin === true) {
        if (pendingJoins.has(requestId)) return;
        pendingJoins.set(requestId, setTimeout(() => {
            finishJoin(requestId, false, '等待多画面窗口确认超时，请重试。');
        }, joinTimeoutMs));
    }
    GM_setValue(requestKey(requestId), {targetWindowId: id, payload, created: Date.now()});
    GM_setValue(namespace + 'queueSignal', {id, nonce: newId()});
}
GM_addValueChangeListener(namespace + 'queueSignal', (_, oldValue, signal) => {
    if (signal && signal.id === playerId) {
        runtimeListeners.forEach(callback => callback({type: 'EMBY_MULTIWINDOW_QUEUE_UPDATED', targetWindowId: playerId}));
    }
});

function announcePlayer() {
    for (const key of GM_listValues()) {
        if (key.startsWith(namespace + 'window.')) {
            const entry = GM_getValue(key);
            if (!entry || Date.now() - entry.seen > 60000) { GM_deleteValue(key); }
        }
    }
    setStored('window.' + playerId, {seen: Date.now(), origin: location.origin, panes, extraWindow});
}
GM_addValueChangeListener(namespace + 'focusSignal', (_, oldValue, signal) => {
    if (mode === 'player' && signal && signal.id === playerId) { window.focus(); }
});

function showSettings() { prepareWindow(true, 'options'); }
GM_registerMenuCommand('Emby 多画面：设置', showSettings);
GM_registerMenuCommand('启用此 Emby 网站', () => {
    const settings = readSettings();
    setStored('settings', Object.assign({}, settings, {allowedSites: [...new Set([...(settings.allowedSites || []), location.origin])]}));
    location.reload();
});

function mountPage(html, css) {
    const parsed = new DOMParser().parseFromString(html.replace(/<script\b[\s\S]*?<\/script>/gi, '')
        .replace(/<link\b[^>]*>/gi, ''), 'text/html');
    const element = document.importNode(parsed.documentElement, true);
    if (document.documentElement) { document.documentElement.replaceWith(element); }
    else { document.appendChild(element); }
    GM_addStyle(css);
}

function whenDocumentReady(callback) {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', callback, {once: true});
    } else { callback(); }
}

if (mode === 'player' || mode === 'options') {
    // Prevent the host application's deferred/module bootstrap from sharing the player DOM.
    const blocker = new MutationObserver(records => records.forEach(record => record.addedNodes.forEach(node => {
        if (node.nodeType !== 1) { return; }
        if (node.tagName === 'SCRIPT') { node.remove(); }
        else { node.querySelectorAll('script').forEach(script => script.remove()); }
    })));
    blocker.observe(document, {childList: true, subtree: true});
    whenDocumentReady(() => blocker.disconnect());
}

if (mode === 'player') { whenDocumentReady(() => {
    mountPage(PLAYER_HTML, PLAYER_CSS);
    // mountPage replaces documentElement; initialize against the final player
    // document so the independent video controllers observe its tile lifetime.
    runPortraitFit();
    if (window.EmbyPortraitFit) { window.EmbyPortraitFit.attach(document); }
    announcePlayer();
    const heartbeat = setInterval(() => {
        announcePlayer();
        runtimeListeners.forEach(callback => callback({type: 'EMBY_MULTIWINDOW_QUEUE_UPDATED', targetWindowId: playerId}));
    }, 3000);
    window.addEventListener('focus', () => { setStored('activePlayer', playerId); announcePlayer(); });
    window.addEventListener('resize', () => {
        setStored('settings', Object.assign({}, readSettings(), {windowWidth: window.outerWidth, windowHeight: window.outerHeight}));
    });
    window.addEventListener('pagehide', () => {
        clearInterval(heartbeat);
        GM_deleteValue(namespace + 'window.' + playerId);
        if (workerUrl) { URL.revokeObjectURL(workerUrl); }
    });
    Hls.DefaultConfig.loader = createGmLoaderClass();
    runPlayer();
}); } else if (mode === 'options') { whenDocumentReady(() => {
    mountPage(OPTIONS_HTML, OPTIONS_CSS);
    runOptions();
}); } else { activateEntry(); }

function activateEntry() {
    if (mode === 'player' || mode === 'options' || !siteAllowed(location.href) || entryActivated) { return; }
    // A direct link explicitly selects the server player. A second installed
    // userscript must not process the first script's ADD_VIDEO messages again.
    if (/\/MultiWindow\/index\.html$/i.test(location.pathname) ||
        typeof window.__embyMultiWindowPrepareWindow === 'function') { return; }
    entryActivated = true;
    window.__embyMultiWindowPrepareWindow = (newWindow, itemId) => prepareWindow(newWindow, 'player', itemId);
    // The server entry checks the hook at startup and listens for late activation.
    window.dispatchEvent(new window.Event('emby-multiwindow-userscript-ready'));
    window.addEventListener('message', event => {
        const data = event.data;
        if (event.source !== window || event.origin !== location.origin || !data ||
            data.source !== 'emby-multiwindow-page' || data.type !== 'ADD_VIDEO' || !data.payload) { return; }
        try {
            queuePayload(data.payload);
            if (data.payload.confirmJoin !== true) reportJoin(data.payload.requestId, true);
        } catch (error) {
            const requestId = data.payload.requestId;
            if (pendingJoins.has(requestId)) finishJoin(requestId, false, error.message);
            else reportJoin(requestId, false, error.message);
        }
    });
    GM_addStyle(ENTRY_CSS);
    runEntry();
}
