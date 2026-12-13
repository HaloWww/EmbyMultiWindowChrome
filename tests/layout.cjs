'use strict';

// Real DOM/CSS regression coverage for extension and bundled userscript players.
// Media clocks are deterministic fakes: layout changes must never reload them.
// Requires Playwright; EMBY_TEST_BROWSER may override the installed Chrome path.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const {chromium} = require('playwright');
const root = path.resolve(__dirname, '..');
const userScript = path.join(root, 'dist', 'EmbyMultiWindow.user.js');

function initialize({userscript}) {
    if (location.protocol !== 'http:') return;
    const callbacks = [];
    const syncKey = 'layout-test.sync';
    const readSync = () => JSON.parse(localStorage.getItem(syncKey) || '{}');
    const emit = (oldValue, newValue) => {
        const changes = {};
        for (const key of new Set([...Object.keys(oldValue), ...Object.keys(newValue)])) {
            if (JSON.stringify(oldValue[key]) !== JSON.stringify(newValue[key]))
                changes[key] = {oldValue: oldValue[key], newValue: newValue[key]};
        }
        callbacks.forEach(fn => fn(changes, 'sync'));
    };
    window.addEventListener('storage', event => {
        if (event.key === syncKey) emit(JSON.parse(event.oldValue || '{}'), JSON.parse(event.newValue || '{}'));
    });
    if (!localStorage.getItem(syncKey)) localStorage.setItem(syncKey, JSON.stringify({
        mediaCacheMode: 'off', controlsIdleSeconds: 30, mediaCacheLimitVersion: 2
    }));

    const media = new WeakMap();
    let sequence = 0;
    const state = video => {
        if (!media.has(video)) media.set(video, {
            identity: ++sequence, src: '', time: 0, paused: true, plays: 0, loads: 0, sourceWrites: 0
        });
        return media.get(video);
    };
    for (const [name, getter] of Object.entries({
        readyState: () => 4, duration: () => 120, ended: () => false, seeking: () => false,
        currentSrc: function () { return state(this).src; },
        paused: function () { return state(this).paused; },
        buffered: () => ({length: 0, start() {}, end() {}}),
        seekable: () => ({length: 1, start: () => 0, end: () => 120})
    })) Object.defineProperty(HTMLMediaElement.prototype, name, {configurable: true, get: getter});
    Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', {configurable: true,
        get() { return state(this).time; }, set(value) { state(this).time = value; }});
    Object.defineProperty(HTMLMediaElement.prototype, 'src', {configurable: true,
        get() { return state(this).src; }, set(value) {
            const record = state(this); record.src = value; record.sourceWrites++;
            queueMicrotask(() => this.dispatchEvent(new Event('loadedmetadata')));
        }});
    Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', {configurable: true, get: () => 1920});
    Object.defineProperty(HTMLVideoElement.prototype, 'videoHeight', {configurable: true, get: () => 1080});
    HTMLMediaElement.prototype.play = function () {
        const record = state(this); record.paused = false; record.plays++;
        this.dispatchEvent(new Event('play')); this.dispatchEvent(new Event('playing'));
        return Promise.resolve();
    };
    HTMLMediaElement.prototype.pause = function () { state(this).paused = true; };
    HTMLMediaElement.prototype.load = function () { state(this).loads++; };
    window.__layoutMedia = video => ({...state(video)});

    if (!userscript) {
        window.chrome = {windows: {getCurrent: async () => ({id: 1})}, runtime: {
            getURL: name => new URL(name, location.href).href,
            getManifest: () => ({version: 'layout-test'}),
            onMessage: {addListener() {}}, sendMessage: async () => ({ok: true})
        }, storage: {
            sync: {
                get: async defaults => Object.assign({}, defaults, readSync()),
                async set(values) {
                    const previous = readSync(), next = Object.assign({}, previous, values);
                    localStorage.setItem(syncKey, JSON.stringify(next)); emit(previous, next);
                }
            },
            session: {get: async () => ({}), remove: async () => {}},
            onChanged: {addListener: callback => callbacks.push(callback)}
        }};
        return;
    }

    const prefix = 'layout-test.gm.';
    const watchers = new Map();
    const values = () => Object.fromEntries(Object.keys(localStorage).filter(key => key.startsWith(prefix))
        .map(key => [key.slice(prefix.length), JSON.parse(localStorage.getItem(key))]));
    const notify = (key, before, after, remote) =>
        (watchers.get(key) || []).forEach(callback => callback(key, before, after, remote));
    window.unsafeWindow = window;
    window.GM_getValue = (key, fallback) => Object.hasOwn(values(), key) ? values()[key] : fallback;
    window.GM_setValue = (key, value) => {
        const before = window.GM_getValue(key);
        localStorage.setItem(prefix + key, JSON.stringify(value)); notify(key, before, value, false);
    };
    window.GM_deleteValue = key => localStorage.removeItem(prefix + key);
    window.GM_listValues = () => Object.keys(values());
    window.GM_addValueChangeListener = (key, callback) => watchers.set(key, [...(watchers.get(key) || []), callback]);
    window.addEventListener('storage', event => {
        if (event.key && event.key.startsWith(prefix)) notify(event.key.slice(prefix.length),
            JSON.parse(event.oldValue || 'null'), JSON.parse(event.newValue || 'null'), true);
    });
    if (window.GM_getValue('embyMultiWindow.userscript.settings') == null) window.GM_setValue(
        'embyMultiWindow.userscript.settings', {mediaCacheMode: 'off', controlsIdleSeconds: 30, mediaCacheLimitVersion: 2});
    window.GM_registerMenuCommand = () => {};
    window.GM_addStyle = css => {
        const style = document.createElement('style'); style.textContent = css;
        (document.head || document.documentElement).appendChild(style);
    };
    const nativeFetch = window.fetch.bind(window);
    window.GM_xmlhttpRequest = options => {
        const controller = new AbortController();
        nativeFetch(options.url, {method: options.method, headers: options.headers, body: options.data, signal: controller.signal})
            .then(async response => options.onload({status: response.status, finalUrl: response.url, response: await response.arrayBuffer()}))
            .catch(error => error.name === 'AbortError' ? options.onabort?.() : options.onerror?.());
        return {abort: () => controller.abort()};
    };
}

const server = http.createServer((request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    if (pathname.startsWith('/api/')) {
        response.setHeader('Content-Type', 'application/json');
        response.end(pathname === '/api/segments' ? '[]' : pathname === '/api/thumbnails' ? '{"Thumbnails":[]}' : '{}');
        return;
    }
    if (pathname === '/userscript-host') {
        response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><html><body>userscript host</body></html>'); return;
    }
    const filename = path.resolve(root, '.' + decodeURIComponent(pathname));
    if (!filename.startsWith(root + path.sep) || !fs.existsSync(filename) || !fs.statSync(filename).isFile()) {
        response.writeHead(404); response.end(); return;
    }
    response.setHeader('Content-Type', {'.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css'}[path.extname(filename)] || 'application/octet-stream');
    response.end(fs.readFileSync(filename));
});

async function addVideos(page, base, targetCount) {
    await page.evaluate(async ({base, targetCount}) => {
        const api = window.__embyMultiWindowCacheTest;
        for (let index = api.getSlots().length; index < targetCount; index++) {
            const stream = {url: base + '/media/fake-' + index + '.mp4', isHls: false,
                playMethod: 'DirectPlay', playSessionId: 'session-' + index};
            await api.addPayload({requestId: 'layout-' + index,
                item: {Id: 'item-' + index, Name: 'Layout movie ' + index, RunTimeTicks: 1200000000},
                mediaSource: {Id: 'source-' + index, RunTimeTicks: 1200000000}, stream, directStream: stream,
                endpoints: {segments: base + '/api/segments', thumbnailSet: base + '/api/thumbnails',
                    reportStart: base + '/api/start', reportProgress: base + '/api/progress',
                    reportStopped: base + '/api/stopped', stopEncoding: base + '/api/stop'}});
        }
        api.getSlots().forEach((slot, index) => { slot.video.currentTime = 20 + index; });
    }, {base, targetCount});
    await page.waitForFunction(count => document.querySelectorAll('.tile').length === count, targetCount);
    await page.waitForTimeout(60);
}

async function snapshot(page) {
    return page.evaluate(() => window.__embyMultiWindowCacheTest.getSlots().map(slot => ({
        id: slot.id, media: window.__layoutMedia(slot.video), volume: slot.video.volume,
        muted: slot.video.muted, connected: slot.video.isConnected
    })));
}

async function assertGeometry(page, mode, count) {
    const geometry = await page.evaluate(() => {
        const grid = document.getElementById('grid'), g = grid.getBoundingClientRect();
        return {mode: grid.dataset.layout, tiles: [...grid.querySelectorAll('.tile')].map(tile => {
            const r = tile.getBoundingClientRect();
            return {x: r.left - g.left, y: r.top - g.top, width: r.width, height: r.height};
        }), width: g.width, height: g.height};
    });
    assert.equal(geometry.mode, mode);
    assert.equal(geometry.tiles.length, count);
    const tiles = geometry.tiles, near = (a, b) => assert.ok(Math.abs(a - b) <= 2, `${a} should match ${b}`);
    if (mode === 'column') {
        tiles.forEach(tile => { near(tile.width, geometry.width); near(tile.x, 0); });
        tiles.slice(1).forEach((tile, index) => assert.ok(tile.y > tiles[index].y));
        tiles.forEach(tile => near(tile.height, tiles[0].height));
    } else {
        near(tiles[0].y, tiles[1].y);
        assert.ok(tiles[1].x > tiles[0].x);
        tiles.forEach(tile => near(tile.width, geometry.width / 2));
        if (count === 4) { near(tiles[0].x, tiles[2].x); near(tiles[2].y, tiles[3].y); assert.ok(tiles[2].y > tiles[0].y); }
    }
}

async function checkTouchLayout(page, base) {
    await addVideos(page, base, 1);
    const zoom = page.locator('.embyPortraitFitToggle').first();
    await zoom.tap();
    await page.locator('.embyPortraitFitClose:visible').tap();
    // Check the real hit target without creating a second userscript popup.
    await page.locator('#newWindow').tap({trial: true});
    await page.tap('#fullscreen');
    await page.waitForFunction(() => document.fullscreenElement?.id === 'stage');
    await page.tap('#fullscreen');
    await page.waitForFunction(() => !document.fullscreenElement);
    // Different tap locations avoid invoking the double-tap fullscreen shortcut.
    await page.touchscreen.tap(100, 300);
    await page.locator('#stage.controls-hidden').waitFor();
    await zoom.waitFor({state: 'hidden'});
    await page.touchscreen.tap(290, 300);
    await zoom.waitFor();
    assert.equal(await page.evaluate(() => !!document.fullscreenElement), false);

    await addVideos(page, base, 2);
    const mute = page.locator('.tile .mute').first();
    const muted = () => page.locator('.tile video').evaluateAll(v => v.map(el => el.muted));
    assert.deepEqual(await muted(), [true, true]);
    await mute.tap();
    assert.deepEqual(await muted(), [false, true]);
    await mute.tap();
    assert.deepEqual(await muted(), [true, true]);

    const tiles = page.locator('.tile');
    const order = () => tiles.evaluateAll(nodes => nodes.map(tile => tile.getAttribute('aria-label')));
    const before = await order();
    const center = async locator => {
        const box = await locator.boundingBox();
        return {x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2)};
    };
    const cdp = await page.context().newCDPSession(page);
    const touch = (type, ...points) => cdp.send('Input.dispatchTouchEvent', {
        type, touchPoints: points.map((point, id) => ({...point, id}))
    });
    const {x, y} = await center(tiles.first());
    await touch('touchStart', {x: x - 30, y}, {x: x + 30, y});
    await touch('touchMove', {x: x - 60, y}, {x: x + 60, y});
    await touch('touchEnd');
    // Read the actual transform. clientWidth rounds fractional grid tracks.
    const scales = () => tiles.locator('video').evaluateAll(nodes => nodes.map(video => {
        const transform = getComputedStyle(video).transform;
        return transform === 'none' ? 1 : new DOMMatrix(transform).a;
    }));
    assert.deepEqual(await scales(), [2, 1]);
    assert.deepEqual(await order(), before, 'pinching the video must not reorder tiles');
    await touch('touchStart', await center(tiles.first().locator('.drag-handle')));
    await touch('touchMove', await center(tiles.last()));
    await touch('touchEnd');
    await cdp.detach();
    assert.deepEqual(await order(), [before[1], before[0]], 'touch sorting requires the drag handle');
    await addVideos(page, base, 4);
    assert.deepEqual(await scales(), [1, 2, 1, 1], 'reordered video retains zoom and new panes start at 1x');
}

(async () => {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({executablePath: process.env.EMBY_TEST_BROWSER || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true});
    try {
        for (const userscript of [false, true].filter(value => !process.env.EMBY_LAYOUT_PATHWAY ||
            process.env.EMBY_LAYOUT_PATHWAY === (value ? 'userscript' : 'extension'))) {
            const createContext = async options => {
                const context = await browser.newContext(options);
                context.setDefaultTimeout(10000);
                context.on('page', page => page.on('pageerror', error => errors.push(error.message)));
                await context.route('http://127.0.0.1:47831/**', route => route.fulfill({status: 200, body: '{}'}));
                // One init script makes shim-before-bundle ordering deterministic.
                if (userscript) await context.addInitScript({content: `(${initialize.toString()})({userscript:true});\n` +
                    `if (location.protocol === 'http:') {\n${fs.readFileSync(userScript, 'utf8')}\n}`});
                else await context.addInitScript(initialize, {userscript});
                return context;
            };
            const errors = [];
            const context = await createContext({viewport: {width: 1100, height: 760}});
            const url = base + (userscript ? '/userscript-host?embyMultiWindow=player&embyMultiWindowId=layout-test&cacheTest=1' : '/player.html?cacheTest=1');
            const open = async (ctx = context) => {
                const page = await ctx.newPage(); await page.goto(url);
                await page.waitForFunction(() => window.__embyMultiWindowCacheTest && document.getElementById('layoutMode'));
                return page;
            };
            const page = await open();
            console.log('Testing ' + (userscript ? 'userscript' : 'extension') + ' layout');
            assert.equal(await page.locator('#layoutMode').inputValue(), 'grid');
            await addVideos(page, base, 1);
            assert.equal(await page.locator('#layoutMode').isVisible(), false, 'single video keeps the original full-area layout');
            await addVideos(page, base, 2);
            assert.equal(await page.locator('#layoutMode').isVisible(), true);
            await assertGeometry(page, 'grid', 2);

            const independent = await open(); await addVideos(independent, base, 2);
            const independentBefore = await snapshot(independent);
            const twoBefore = await snapshot(page);
            await page.locator('#layoutMode').selectOption('column');
            await assertGeometry(page, 'column', 2);
            assert.deepEqual(await snapshot(page), twoBefore, 'switching layout preserves existing media elements and playback clocks');
            await page.waitForTimeout(100);
            assert.equal(await independent.locator('#layoutMode').inputValue(), 'grid', 'an already open window keeps its own layout');
            assert.deepEqual(await snapshot(independent), independentBefore);
            const future = await open(); await addVideos(future, base, 2);
            assert.equal(await future.locator('#layoutMode').inputValue(), 'column', 'future player windows use the saved preference');
            await assertGeometry(future, 'column', 2);

            await addVideos(page, base, 4);
            await assertGeometry(page, 'column', 4);
            const fourBefore = await snapshot(page);
            await page.locator('#layoutMode').selectOption('grid'); await assertGeometry(page, 'grid', 4);
            await page.locator('#layoutMode').selectOption('column'); await assertGeometry(page, 'column', 4);
            assert.deepEqual(await snapshot(page), fourBefore);
            await page.locator('#layoutMode').focus(); await page.keyboard.press('f');
            assert.equal(await page.evaluate(() => !!document.fullscreenElement), false, 'F on the selector cannot toggle fullscreen');
            await page.keyboard.press('Space'); await page.keyboard.press('Escape');
            assert.deepEqual(await snapshot(page), fourBefore, 'selector keyboard interaction cannot pause or reload playback');

            const originalOrder = await page.locator('.tile').evaluateAll(tiles => tiles.map(tile => tile.getAttribute('aria-label')));
            await page.locator('.drag-handle').first().focus(); await page.keyboard.press('ArrowDown');
            const reordered = await page.locator('.tile').evaluateAll(tiles => tiles.map(tile => tile.getAttribute('aria-label')));
            assert.deepEqual(reordered.slice(0, 2), [originalOrder[1], originalOrder[0]]);
            assert.deepEqual(await snapshot(page), fourBefore, 'reordering keeps media nodes and streams alive');

            await page.bringToFront();
            await page.locator('#fullscreen').click(); await page.waitForFunction(() => document.fullscreenElement?.id === 'stage');
            await assertGeometry(page, 'column', 4);
            await page.evaluate(() => document.getElementById('layoutMode').blur()); await page.keyboard.press('f');
            await page.waitForFunction(() => !document.fullscreenElement);
            assert.deepEqual(await snapshot(page), fourBefore);
            await page.setViewportSize({width: 500, height: 900}); await assertGeometry(page, 'column', 4);
            const tools = await page.evaluate(() => {
                const layout = document.getElementById('layoutMode').getBoundingClientRect();
                const first = document.querySelector('.tile').getBoundingClientRect();
                return {bottom: layout.bottom, firstTop: first.top};
            });
            assert.ok(tools.bottom <= tools.firstTop, 'narrow windows reserve room above the first video for layout controls');

            await page.reload(); await page.waitForFunction(() => window.__embyMultiWindowCacheTest && document.getElementById('layoutMode'));
            await addVideos(page, base, 2);
            assert.equal(await page.locator('#layoutMode').inputValue(), 'column', 'reload restores the saved choice');
            await assertGeometry(page, 'column', 2);
            const remainingBefore = (await snapshot(page))[1];
            await page.locator('.close').first().click();
            await page.waitForFunction(() => document.querySelectorAll('.tile').length === 1);
            assert.equal(await page.locator('#layoutMode').isVisible(), false);
            assert.deepEqual((await snapshot(page))[0], remainingBefore, 'removing another tile preserves the remaining playback');
            const singleGeometry = await page.locator('.tile').evaluate(tile => {
                const rect = tile.getBoundingClientRect();
                return {top: rect.top, height: rect.height, viewport: innerHeight};
            });
            assert.ok(singleGeometry.top <= 1 && Math.abs(singleGeometry.height - singleGeometry.viewport) <= 1,
                'a single video reclaims the narrow layout toolbar row');
            assert.deepEqual(errors, [], `${userscript ? 'userscript' : 'extension'} page errors`);
            await context.close();
            const phone = await createContext({viewport: {width: 390, height: 844}, hasTouch: true, isMobile: true});
            await checkTouchLayout(await open(phone), base);
            assert.deepEqual(errors, [], 'mobile player errors');
            await phone.close();
            console.log(`${userscript ? 'Userscript' : 'Extension'} layout: 2/4 geometry, playback continuity, independent windows, preferences, keyboard, reorder and fullscreen OK`);
        }
    } finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
})().catch(error => { console.error(error); process.exitCode = 1; server.close(); });
