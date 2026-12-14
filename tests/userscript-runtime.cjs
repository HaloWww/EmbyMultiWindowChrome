'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const {webcrypto} = require('node:crypto');
const runtime = fs.readFileSync(path.join(__dirname, '..', 'userscript', 'runtime.js'), 'utf8');
const bridge = fs.readFileSync(path.join(__dirname, '..', 'bridge.js'), 'utf8');
const version = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'manifest.json'), 'utf8')).version;
const values = new Map(), watchers = new Map();
function createContext(href) {
    const opened = [], messages = [], pageListeners = new Map(), events = [];
    const timers = new Map();
    const document = {readyState: 'complete', documentElement: {replaceWith() {}}, importNode: node => node};
    const window = {document, Event, dispatchEvent(event) {
        assert.equal(typeof window.__embyMultiWindowPrepareWindow, 'function');
        events.push(event.type);
    }, stop() {}, addEventListener: (name, callback) => {
        pageListeners.set(name, [...(pageListeners.get(name) || []), callback]);
    }, postMessage: data => messages.push(data), outerWidth: 1100, outerHeight: 720,
        open(url) { const popup = {url, closed: false, focus() {}}; opened.push(popup); return popup; }, focus() {}};
    const location = new URL(href);
    location.reload = () => {};
    const sandbox = {window, document, location, URL, Map, Set, Date, JSON, Object, Promise, VERSION: version,
        Headers, Response, ArrayBuffer, AbortController, DOMException, performance, Blob,
        // HTTP LAN pages expose getRandomValues but have no native randomUUID at document-start.
        crypto: {getRandomValues: webcrypto.getRandomValues.bind(webcrypto)}, WORKER_SOURCE: '', PLAYER_HTML: '', PLAYER_CSS: '', OPTIONS_HTML: '',
        OPTIONS_CSS: '', ENTRY_CSS: '', Hls: {DefaultConfig: {}},
        DOMParser: class { parseFromString() { return {documentElement: {}}; } },
        MutationObserver: class { observe() {} disconnect() {} },
        setInterval: () => 1, clearInterval() {},
        setTimeout(callback, delay) { timers.set(callback, delay); return callback; },
        clearTimeout(callback) { timers.delete(callback); },
        GM_getValue: (key, fallback) => values.has(key) ? structuredClone(values.get(key)) : fallback,
        GM_setValue: (key, value) => {
            const old = values.get(key); values.set(key, structuredClone(value));
            for (const callback of watchers.get(key) || []) { callback(key, old, value, true); }
        },
        GM_deleteValue: key => values.delete(key), GM_listValues: () => [...values.keys()],
        GM_addValueChangeListener: (key, callback) => watchers.set(key, [...(watchers.get(key) || []), callback]),
        GM_addStyle() {}, GM_registerMenuCommand() {}, GM_xmlhttpRequest() { throw new Error('Unexpected network'); },
        portraitStarts: 0, portraitAttaches: 0,
        runPortraitFit() {
            sandbox.portraitStarts++;
            window.EmbyPortraitFit = {attach(doc) {
                assert.equal(doc, document, 'Portrait controls must attach to the mounted player document');
                sandbox.portraitAttaches++;
            }};
        },
        runPlayer() {}, runOptions() {}, entryStarts: 0, runEntry() { sandbox.entryStarts++; }};
    vm.createContext(sandbox);
    vm.runInContext(runtime, sandbox);
    function send(payload) {
        const event = {source: window, origin: location.origin,
            data: {source: 'emby-multiwindow-page', type: 'ADD_VIDEO', payload}};
        for (const callback of pageListeners.get('message') || []) callback(event);
    }
    return {sandbox, opened, messages, pageListeners, events, send, timers};
}

// Extension content scripts have separate globals but receive the same page messages.
async function attachExtension(context) {
    const adds = [];
    const chrome = {runtime: {async sendMessage(message) {
        if (message.type === 'EMBY_MULTIWINDOW_INIT') return {ok: true, enabled: true};
        assert.equal(message.type, 'EMBY_MULTIWINDOW_ADD');
        adds.push(message.payload);
        return {ok: true};
    }}};
    const {window, location} = context.sandbox;
    vm.runInNewContext(bridge, {window, location, chrome});
    await new Promise(resolve => setImmediate(resolve));
    return adds;
}

async function checkJoinResults(entry, other, player, target) {
    const signal = 'embyMultiWindow.userscript.joinResult';
    const key = id => 'embyMultiWindow.userscript.request.embyMultiWindow.pending.' + id;
    const send = (context, requestId) => context.send({
        requestId, targetPlayerId: target, confirmJoin: true, item: {Id: requestId},
        stream: {url: 'https://media.invalid/?api_key=test-only'}
    });
    const result = (requestId, ok, error, sender = player) => {
        sender.sandbox.result = {type: 'EMBY_MULTIWINDOW_JOIN_RESULT', requestId, ok, error, token: 'test-only'};
        return vm.runInContext('chrome.runtime.sendMessage(result)', sender.sandbox);
    };
    const unrelated = createContext('http://127.0.0.1/web/index.html?embyMultiWindow=player&embyMultiWindowId=other');
    const sent = [];
    watchers.get(signal).push((_, old, value) => { if (value) sent.push(structuredClone(value)); });
    const listenerCount = watchers.get(signal).length;
    const initial = entry.messages.length;
    send(entry, 'accepted');
    send(other, 'rejected');
    assert.equal(entry.messages.length, initial, 'Enqueue alone must not pause the original player');
    assert.equal(other.messages.length, 0);
    assert.equal(entry.timers.size, 1);
    assert.equal(other.timers.size, 1);
    await result('accepted', true, '', unrelated);
    assert.equal(sent.length, 0, 'A different player cannot confirm this request');
    assert.ok(values.has(key('accepted')));
    await result('rejected', false, 'Window full');
    assert.deepEqual(sent[0], {requestId: 'rejected', ok: false, error: 'Window full'});
    assert.equal(other.messages.at(-1).ok, false);
    assert.equal(other.messages.at(-1).error, 'Window full');
    assert.equal(other.timers.size, 0);
    assert.ok(!values.has(key('rejected')) && !values.has(signal));
    assert.equal(entry.messages.length, initial, 'A different tab’s result must not complete this handoff');
    await result('accepted', true);
    assert.deepEqual(sent[1], {requestId: 'accepted', ok: true, error: ''});
    assert.equal(entry.messages.at(-1).ok, true);
    assert.equal(entry.messages.at(-1).requestId, 'accepted');
    assert.equal(entry.timers.size, 0);
    assert.ok(!values.has(key('accepted')) && !values.has(signal));
    send(entry, 'unsafe-error');
    await result('unsafe-error', false, 'Failure https://media.invalid/?api_key=test-only');
    assert.equal(sent[2].ok, false);
    assert.ok(!JSON.stringify(sent).includes('test-only'), 'Join signals never include media URLs or tokens');
    send(entry, 'expired');
    const [[fire, delay]] = entry.timers;
    assert.equal(delay, 25000);
    fire();
    assert.equal(entry.messages.at(-1).requestId, 'expired');
    assert.equal(entry.messages.at(-1).ok, false);
    assert.equal(entry.timers.size, 0);
    assert.ok(!values.has(key('expired')));
    await result('expired', true);
    assert.equal(entry.messages.length, initial + 3, 'A late reply must not report success after timeout');
    assert.equal(sent.length, 3);
    assert.ok(!values.has(signal));
    assert.equal(watchers.get(signal).length, listenerCount);
}

async function checkGmMediaFetch() {
    const {sandbox} = createContext('http://127.0.0.1/web/index.html');
    const bounded = {headers: {Range: 'bytes=12-123'}, maxResponseBytes: 112, credentials: 'omit'};
    function start(options = bounded, immediately) {
        const mock = {aborts: 0};
        sandbox.GM_xmlhttpRequest = callbacks => {
            mock.callbacks = callbacks;
            immediately?.(callbacks);
            return {abort() {
                mock.aborts++;
                callbacks.onabort();
            }};
        };
        sandbox.options = options;
        mock.result = vm.runInContext('gmFetch("https://media.invalid/video.mp4", options)', sandbox);
        return mock;
    }
    const media = start();
    assert.equal(media.callbacks.headers.range, 'bytes=12-123');
    assert.equal(media.callbacks.anonymous, true);
    const responseHeaders = [
        'Content-Range: bytes 12-123/8589934592', 'CONTENT-LENGTH: 112',
        'Content-Type: video/mp4', 'Accept-Ranges: bytes', 'Content-Encoding: identity',
        'ETag: "a:b"', 'Last-Modified: Wed, 01 Jan 2025 00:00:00 GMT',
        'Set-Cookie: private', 'X-Emby-Token: private', 'Location: /file?api_key=private'
    ].join('\r\n');
    media.callbacks.onreadystatechange({readyState: 2, status: 206, responseHeaders});
    media.callbacks.onprogress({loaded: 112, total: 112});
    media.callbacks.onload({status: 206, responseHeaders, finalUrl: 'https://media.invalid/data',
        response: new Uint8Array(112).fill(42).buffer});
    const response = await media.result;
    assert.equal(response.status, 206);
    assert.equal(response.url, 'https://media.invalid/data');
    assert.deepEqual(Object.fromEntries(response.headers), {
        'accept-ranges': 'bytes', 'content-encoding': 'identity', 'content-length': '112',
        'content-range': 'bytes 12-123/8589934592', 'content-type': 'video/mp4',
        etag: '"a:b"', 'last-modified': 'Wed, 01 Jan 2025 00:00:00 GMT'
    });
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), new Uint8Array(112).fill(42));
    assert.equal(media.aborts, 0);

    for (const [handler, event] of [
        ['onreadystatechange', {readyState: 2, status: 200}],
        ['onreadystatechange', {readyState: 2, status: 206, responseHeaders: 'content-length: 8589934592'}],
        ['onreadystatechange', {readyState: 2, status: 206, responseHeaders: 'Content-Range: bytes 12-124/8589934592'}],
        ['onprogress', {status: 200, loaded: 1}],
        ['onprogress', {loaded: 113}],
        ['onprogress', {loaded: 1, total: 113}],
        ['onload', {status: 206, response: new ArrayBuffer(113)}],
        ['onload', {status: 200, response: new ArrayBuffer(112)}]
    ]) {
        const download = start();
        download.callbacks[handler](event);
        assert.equal(download.aborts, 1, handler + ' must immediately stop an invalid response');
        // A manager might still deliver the final callback after abort.
        download.callbacks.onload({status: 206, response: new ArrayBuffer(112)});
        await assert.rejects(download.result, event.status === 200 ? /字节范围/ : /内存上限/);
    }
    const sync = start(bounded, callbacks => callbacks.onreadystatechange({readyState: 2, status: 200}));
    assert.equal(sync.aborts, 1, 'Stop even if headers arrive before the GM handle');
    await assert.rejects(sync.result, /字节范围/);
    const controller = new AbortController();
    const stopped = start({...bounded, signal: controller.signal});
    controller.abort();
    assert.equal(stopped.aborts, 1);
    await assert.rejects(stopped.result, {name: 'AbortError'});
    const preCancelled = start({...bounded, signal: controller.signal});
    await assert.rejects(preCancelled.result, {name: 'AbortError'});
    assert.equal(preCancelled.callbacks, undefined, 'No GM request for a pre-cancelled signal');
    const manifest = start({});
    manifest.callbacks.onload({status: 200, response: new TextEncoder().encode('#EXTM3U').buffer});
    assert.equal(await (await manifest.result).text(), '#EXTM3U', 'Ordinary manifests still accept HTTP 200');
    const post = start({method: 'POST', body: 'mock'});
    assert.equal(post.callbacks.method, 'POST');
    assert.equal(post.callbacks.data, 'mock');
    post.callbacks.onload({status: 204});
    assert.equal((await post.result).status, 204);
}
(async () => {
    await checkGmMediaFetch();
    console.log('GM range headers, download limits, cancellation and ordinary responses: OK');
    const entry = createContext('http://127.0.0.1/web/index.html');
    assert.deepEqual(entry.events, ['emby-multiwindow-userscript-ready']);
    const serverPlayer = createContext('http://127.0.0.1/proxy/emby/MultiWindow/index.html');
    assert.equal(serverPlayer.sandbox.entryStarts, 0, 'Direct links retain the server player');
    assert.deepEqual(serverPlayer.events, []);
    const target = entry.sandbox.window.__embyMultiWindowPrepareWindow(false);
    assert.equal(entry.opened.length, 1);
    assert.equal(entry.sandbox.window.__embyMultiWindowPrepareWindow(false), target,
        'Two ordinary launches before DOMContentLoaded must reuse the opening player');
    const anotherTab = createContext('http://127.0.0.1/web/index.html');
    assert.equal(anotherTab.sandbox.window.__embyMultiWindowPrepareWindow(false), target);
    assert.equal(anotherTab.opened.length, 0, 'The reservation also works across tabs');
    assert.equal(entry.opened.length, 1);
    const player = createContext(entry.opened[0].url);
    assert.deepEqual(player.events, []);
    assert.equal(vm.runInContext('chrome.runtime.getManifest().version', player.sandbox), version);
    assert.equal(player.sandbox.portraitStarts, 1, 'Player windows initialize portrait fill support');
    assert.equal(player.sandbox.portraitAttaches, 1, 'Player windows reattach after replacing documentElement');
    assert.equal(entry.sandbox.portraitStarts, 0, 'Entry pages must not duplicate server-injected player controls');
    assert.equal(await vm.runInContext('chrome.windows.getCurrent()', player.sandbox).then(value => value.id), target);
    const notifications = [];
    player.sandbox.notifications = notifications;
    vm.runInContext('chrome.runtime.onMessage.addListener(message => notifications.push(message))', player.sandbox);
    const reused = entry.sandbox.window.__embyMultiWindowPrepareWindow(false);
    assert.equal(reused, target);
    assert.equal(entry.opened.length, 1, 'Adding to active window must not reopen or navigate it');
    const extensionAdds = await attachExtension(entry);
    for (const requestId of ['one', 'two']) {
        entry.send({requestId, targetPlayerId: target, item: {Id: requestId}});
    }
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(extensionAdds.length, 0, 'Only the userscript handles requests reserved for its player');
    assert.deepEqual(entry.messages.map(result => [result.requestId, result.ok]), [['one', true], ['two', true]]);
    assert.equal(notifications.length, 2);
    const queue = await vm.runInContext('chrome.storage.session.get(null)', player.sandbox);
    assert.equal(Object.keys(queue).length, 2);
    assert.ok(Object.values(queue).every(envelope => envelope.targetWindowId === target));
    await vm.runInContext('chrome.storage.session.remove("embyMultiWindow.pending.one")', player.sandbox);
    assert.equal(Object.keys(await vm.runInContext('chrome.storage.session.get(null)', player.sandbox)).length, 1);
    assert.ok(!values.has('embyMultiWindow.userscript.request.embyMultiWindow.pending.one'));
    const settingsKey = 'embyMultiWindow.userscript.settings';
    const preserved = {allowedSites: ['http://127.0.0.1'], previewWidth: 320, mediaCacheMode: 'off'};
    values.set(settingsKey, {...preserved, clipCacheQuality: '720'});
    const queueKey = 'embyMultiWindow.userscript.request.embyMultiWindow.pending.two';
    await vm.runInContext('chrome.storage.sync.remove("clipCacheQuality")', player.sandbox);
    assert.deepEqual(values.get(settingsKey), preserved, 'Remove a retired setting without resetting other options');
    await vm.runInContext('chrome.storage.sync.remove(["mediaCacheMode", "embyMultiWindow.pending.two"])', player.sandbox);
    assert.ok(values.has(queueKey), 'Settings removal must never delete a pending request');
    assert.deepEqual(values.get(settingsKey), {allowedSites: preserved.allowedSites, previewWidth: 320});
    await vm.runInContext('chrome.storage.session.remove(["previewWidth", "embyMultiWindow.pending.two"])', player.sandbox);
    assert.ok(!values.has(queueKey));
    assert.equal(values.get(settingsKey).previewWidth, 320, 'Queue removal must leave settings intact');
    await checkJoinResults(entry, anotherTab, player, target);
    assert.equal(anotherTab.sandbox.window.__embyMultiWindowPrepareWindow(false), target);
    assert.equal(anotherTab.opened.length, 0, 'Another tab should signal existing player rather than duplicate its ID');
    values.set('embyMultiWindow.userscript.settings', {allowedSites: ['http://127.0.0.1', 'https://other-emby.example']});
    const anotherServer = createContext('https://other-emby.example/web/index.html');
    assert.equal(anotherServer.sandbox.window.__embyMultiWindowPrepareWindow(false), target);
    assert.equal(anotherServer.opened.length, 0, 'GM routing should reuse the player across configured Emby servers');
    const newTarget = anotherTab.sandbox.window.__embyMultiWindowPrepareWindow(true);
    assert.notEqual(newTarget, target);
    assert.equal(anotherTab.opened.length, 1);
    anotherTab.opened[0].closed = true;
    anotherTab.send({requestId: 'closed', targetPlayerId: newTarget});
    assert.equal(anotherTab.messages.at(-1).ok, false, 'Never confirm a handoff to a closed popup');
    assert.ok(!values.has('embyMultiWindow.userscript.request.embyMultiWindow.pending.closed'));
    const replacement = anotherTab.sandbox.window.__embyMultiWindowPrepareWindow(false);
    assert.notEqual(replacement, newTarget, 'Closed popups must not be reused');
    const replacementPlayer = createContext(anotherTab.opened[1].url);
    assert.equal(entry.sandbox.window.__embyMultiWindowPrepareWindow(false), replacement);
    replacementPlayer.pageListeners.get('pagehide').forEach(callback => callback());
    entry.send({requestId: 'departed', targetPlayerId: replacement});
    assert.equal(entry.messages.at(-1).ok, false, 'Cross-tab handoff also checks that the player has not left');
    assert.ok(!values.has('embyMultiWindow.userscript.request.embyMultiWindow.pending.departed'));
    assert.equal(extensionAdds.length, 0, 'A closed userscript player must not trigger a second extension window');
    const stalled = entry.sandbox.window.__embyMultiWindowPrepareWindow(false);
    values.get('embyMultiWindow.userscript.window.' + stalled).seen -= 16000;
    assert.notEqual(entry.sandbox.window.__embyMultiWindowPrepareWindow(false), stalled, 'Abandoned reservations expire');
    assert.equal(vm.runInContext('siteAllowed("https://unconfigured.example")', entry.sandbox), false);
    const blocked = createContext('http://192.168.8.10:8096/web/index.html');
    assert.equal(blocked.sandbox.entryStarts, 0);
    assert.deepEqual(blocked.events, []);
    const extensionOnly = await attachExtension(blocked);
    blocked.send({requestId: 'extension', openInNewWindow: true});
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(extensionOnly.length, 1, 'An extension-only site must still be able to open its own player');
    assert.equal(extensionOnly[0].openInNewWindow, true);
    assert.deepEqual(blocked.messages.map(result => result.ok), [true]);
    await vm.runInContext('chrome.storage.sync.set({allowedSites: ["http://127.0.0.1", "http://192.168.8.10:8096"]})', anotherTab.sandbox);
    assert.equal(blocked.sandbox.entryStarts, 1, 'Saving the site should activate already open tabs');
    await vm.runInContext('chrome.storage.sync.set({allowedSites: ["http://192.168.8.10:8096"]})', anotherTab.sandbox);
    assert.equal(blocked.sandbox.entryStarts, 1, 'Settings updates must not duplicate the bridge');
    assert.deepEqual(blocked.events, ['emby-multiwindow-userscript-ready']);
    values.delete('embyMultiWindow.userscript.settings');
    const lan = createContext('http://192.168.8.10:8096/web/index.html');
    assert.equal(lan.sandbox.entryStarts, 1, 'The requested LAN server should be enabled by default');
    assert.equal(vm.runInContext('siteAllowed("http://192.168.8.10:8097")', lan.sandbox), false);
    const reserve = lan.sandbox.window.__embyMultiWindowPrepareWindow;
    const firstId = reserve(true);
    const firstPlayer = createContext(lan.opened.at(-1).url);
    await vm.runInContext(`chrome.storage.session.set({['embyMultiWindow.panes.' + playerId]:
        [1, 2, 3].map(n => ({requestId: 'pane-' + n, itemId: String(n), origin: location.origin}))})`, firstPlayer.sandbox);
    lan.send({requestId: 'pane-3', targetPlayerId: firstId, item: {Id: '3'}});
    assert.equal(reserve(false, '4'), firstId, 'A mounted request must not also consume a queued slot');
    lan.send({requestId: 'pane-4', targetPlayerId: firstId, item: {Id: '4'}});
    assert.equal(reserve(false, '2'), firstId, 'Duplicates should not open a new window');
    const secondId = reserve(false, '5');
    assert.notEqual(secondId, firstId);
    for (const id of ['5','6','7','8']) {
        assert.equal(reserve(false, id), secondId);
        lan.send({requestId: 'pane-' + id, targetPlayerId: secondId, item: {Id: id}});
    }
    assert.notEqual(reserve(false, '9'), secondId);
    assert.equal(lan.opened.length, 3, 'Nine different films should use three windows');
    console.log('Userscript popup lifecycle, extension priority, settings migration, queue and join acknowledgments: OK');
})().catch(error => { console.error(error); process.exitCode = 1; });
