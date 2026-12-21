// Run only against a disposable Emby 4.9 test library with six numbered short
// MP4s. Playback updates this test account's history and signs it out at the end.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium, webkit} = require('playwright');
const base = process.env.MW_TEST_URL || 'http://127.0.0.1:18097/emby/MultiWindow/';
const password = fs.readFileSync(process.env.MW_TEST_PASSWORD_FILE, 'utf8').trim();
const shots = process.env.MW_SCREENSHOTS;
const forceHls = process.env.MW_TEST_HLS === '1';

async function run(engine) {
    const browser = await (engine === 'webkit' ? webkit : chromium).launch({
        executablePath: engine === 'webkit' ? undefined : process.env.EMBY_TEST_BROWSER, headless: true
    });
    const context = await browser.newContext({
        viewport: {width: 390, height: 844}, hasTouch: true, isMobile: true, locale: 'zh-CN'
    });
    const page = await context.newPage();
    const errors = [];
    const responseCodes = {};
    page.on('response', response => {
        const url = new URL(response.url());
        const key = url.pathname.split('/').pop();
        if (response.status() >= 400 || ['Playing','Stopped','master.m3u8','hls.worker.js'].includes(key)) {
            const label = key + ':' + response.status();
            responseCodes[label] = (responseCodes[label] || 0) + 1;
        }
    });
    page.on('pageerror', e => errors.push(e.message.split('?')[0]));
    await page.addInitScript(() => {
        window.mediaLog = [];
        for (const name of ['error','waiting','playing','seeking','seeked','pause','stalled','emptied','loadstart']) {
            document.addEventListener(name, e => {
                const video = e.target;
                if (video.tagName !== 'VIDEO' || !video.closest('.tile:first-child')) return;
                window.mediaLog.push([name, video.currentTime, video.readyState, video.paused,
                    video.currentSrc.split('?')[0].split('/').pop()]);
                if (window.mediaLog.length > 20) window.mediaLog.shift();
            }, true);
        }
    });
    page.on('request', req => {
        if (req.url().startsWith('http') && new URL(req.url()).origin !== new URL(base).origin) errors.push('Unexpected server');
    });
    page.setDefaultTimeout(12000);
    async function snap(name) {
        if (shots) await page.screenshot({path: path.join(shots, engine + '-' + name + '.png')});
    }
    async function playing(count) {
        await page.waitForFunction(n => {
            const videos = Array.from(document.querySelectorAll('video'));
            return videos.length === n && videos.every(v => v.videoWidth && v.currentTime > .3 && !v.paused && !v.error);
        }, count);
    }
    const film = n => page.locator('.film').filter({hasText: 'Studio 0' + n});
    const controls = () => page.locator('#stage').dispatchEvent('pointermove');
    const zoomButtons = page.locator('.embyPortraitFitToggle');
    const zoomPanel = page.locator('.embyPortraitFitPanel:visible');
    async function checkControls(count) {
        await controls();
        // Check the actual hit targets after rotation, including the layout picker.
        await page.waitForFunction(n => {
            const tiles = [...document.querySelectorAll('.tile')];
            return tiles.length === n && tiles.every(tile => {
                const box = tile.getBoundingClientRect();
                const r = tile.querySelector('.embyPortraitFitToggle')?.getBoundingClientRect();
                return r?.width && r.height && r.left >= box.left && r.right <= box.right &&
                    r.top >= box.top && r.bottom <= box.bottom;
            });
        }, count);
        const blocked = await page.evaluate(() => {
            const selectors = '.embyPortraitFitToggle, .tile .play, .tile .mute, .tile .drag-handle,' +
                ' .pane-more, .tile .close, .tile .seek input, .tile .segments select:enabled, #windowTools button:not([hidden]), #layoutMode';
            return [...document.querySelectorAll(selectors)].filter(button => {
                const r = button.getBoundingClientRect();
                return !button.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
            }).map(button => button.id || button.className || button.parentElement.className);
        });
        assert.deepEqual(blocked, [], 'Unreachable player controls: ' + blocked.join(', '));
    }
    async function checkFullscreen(count) {
        await controls();
        const tiles = page.locator('.tile');
        const bounds = () => tiles.evaluateAll(nodes => nodes.map(tile => tile.getBoundingClientRect().toJSON()));
        const windowed = await bounds();
        assert.equal(windowed[0].top, 0, 'Windowed playback starts at the top edge');
        await checkControls(count);
        if (await page.isHidden('#fullscreen')) {
            assert.notEqual(engine, 'chromium', 'Expected the Chromium fullscreen API');
            return;
        }
        await page.tap('#fullscreen');
        await page.waitForSelector('#stage.is-fullscreen');
        await checkControls(count);
        if (engine === 'chromium') {
            await page.tap('#newWindow');
            await page.keyboard.press('Escape');
            assert.ok(await page.isHidden('#picker'));
            assert.ok(await page.evaluate(() => document.fullscreenElement === document.querySelector('#stage')));
            await controls();
        }
        const full = await bounds();
        assert.equal(full[0].top, 0, 'The toolbar must not reserve a row in fullscreen');
        assert.equal(full.at(-1).bottom, await page.evaluate(() => innerHeight));
        const exit = await page.locator('#fullscreen').boundingBox();
        await page.touchscreen.tap(full[0].width / 2, full[0].height / 2);
        await page.waitForFunction(() => {
            const style = getComputedStyle(document.querySelector('#windowTools'));
            return style.opacity === '0' && style.pointerEvents === 'none';
        });
        assert.deepEqual(await bounds(), full, 'Hiding controls must not move or resize any video');
        // A tap where the hidden exit button was should only reveal the tools.
        await page.touchscreen.tap(exit.x + exit.width / 2, exit.y + exit.height / 2);
        await page.waitForSelector('#stage.is-fullscreen:not(.controls-hidden)');
        assert.deepEqual(await bounds(), full);
        await checkZoomPanels(count);
        await page.tap('#fullscreen');
        await page.waitForSelector('#stage.is-fullscreen', {state: 'detached'});
        assert.deepEqual(await bounds(), windowed, 'Leaving fullscreen keeps the toolbar over the video');
    }
    async function chromiumPinch() {
        const cdp = await context.newCDPSession(page);
        const send = (type, ...xs) => cdp.send('Input.dispatchTouchEvent', {
            type, touchPoints: xs.map((x, id) => ({id, x, y: 200}))
        });
        const state = () => page.locator('.tile video').first().evaluate(v => EmbyPortraitFit.getState(v));
        try {
            // The second finger may land where the seek bar would normally be.
            await send('touchStart', 145);
            assert.equal(await page.locator('.tile .seek input').first().evaluate(slider => {
                const box = slider.getBoundingClientRect();
                return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.tagName;
            }), 'VIDEO');
            await send('touchEnd');
            await page.locator('#stage.controls-hidden').waitFor();
            await send('touchStart', 145, 245);
            await send('touchMove', 95, 295);
            await send('touchEnd');
            const center = await state();
            await send('touchStart', 145);
            await send('touchMove', 190);
            await send('touchEnd');
            assert.ok((await state()).x < center.x, 'Dragging a zoomed tile must pan its video');
            assert.equal(await page.evaluate(() => visualViewport.scale), 1);
            assert.equal(await page.locator('#stage.controls-hidden').count(), 1);
            await page.touchscreen.tap(195, 180);
            await page.locator('#stage.controls-hidden').waitFor({state:'detached'});
        } finally {
            await cdp.detach();
        }
    }
    async function checkDualZoom() {
        await checkControls(2);
        const topButton = await zoomButtons.evaluateAll(nodes => nodes.findIndex(node =>
            node.getBoundingClientRect().top < document.querySelector('.tile').getBoundingClientRect().bottom));
        await zoomButtons.nth(topButton).tap();
        const range = zoomPanel.getByRole('slider', {name: '缩放倍率'});
        const picture = () => page.locator('.tile video').evaluateAll(videos => videos.map(v => [
            getComputedStyle(v).objectFit, Math.round(v.getBoundingClientRect().width / v.clientWidth * 100)
        ]));
        await zoomPanel.getByRole('button', {name: '铺满画面'}).tap();
        await range.fill('200');
        assert.deepEqual(await picture(), [['cover', 200], ['contain', 100]]);
        await snap('zoom');
        await zoomPanel.getByRole('button', {name: '适应画面'}).tap();
        assert.deepEqual(await picture(), [['contain', 200], ['contain', 100]]);
        await zoomPanel.locator('.embyPortraitFitReset').tap();
        assert.equal(await range.inputValue(), '100');
        assert.deepEqual(await picture(), [['contain', 100], ['contain', 100]]);
        await zoomPanel.locator('.embyPortraitFitClose').tap();
        await zoomPanel.waitFor({state: 'hidden'});
        await page.evaluate(() => { window.mediaLog.length = 0; });
        if (engine === 'chromium' && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(page.url()).hostname)) {
            await chromiumPinch();
        } else await page.evaluate(() => {
            const video = document.querySelector('.tile video');
            const touch = (type, pointerId, clientX) => video.dispatchEvent(new PointerEvent(type, {
                bubbles: true, cancelable: true, pointerId, pointerType: 'touch', clientX, clientY: 200
            }));
            touch('pointerdown', 101, 145);
            touch('pointerdown', 102, 245);
            touch('pointermove', 101, 95);
            touch('pointermove', 102, 295);
            touch('pointerup', 102, 295);
            const center = EmbyPortraitFit.getState(video);
            touch('pointermove', 101, 140);
            touch('pointerup', 101, 140);
            if (EmbyPortraitFit.getState(video).x >= center.x) throw new Error('Touch pan failed');
        });
        assert.equal(await page.locator('.tile video').first().evaluate(v => getComputedStyle(v).touchAction), 'none');
        assert.equal(await page.evaluate(() => window.mediaLog.some(([event]) => event === 'pause')), false);
        assert.deepEqual(await picture(), [['contain', 200], ['contain', 100]]);
        await controls();
        await zoomButtons.nth(topButton).tap();
        await zoomPanel.locator('.embyPortraitFitDrag').tap();
        assert.equal(await range.isVisible(), false);
        await zoomPanel.locator('.embyPortraitFitDrag').tap();
        await zoomPanel.locator('.embyPortraitFitReset').tap();
        assert.deepEqual(await picture(), [['contain', 100], ['contain', 100]]);
        await zoomPanel.locator('.embyPortraitFitClose').tap();
        await playing(2);
    }
    async function checkZoomPanels(count) {
        await checkControls(count);
        for (let i = 0; i < count; i++) {
            await controls();
            const button = zoomButtons.nth(i);
            await button.tap();
            await zoomPanel.waitFor();
            assert.equal(await button.getAttribute('aria-expanded'), 'true');
            const cell = await page.locator('.tile').nth(i).boundingBox();
            const panel = await zoomPanel.boundingBox();
            assert.ok(panel.x >= cell.x && panel.y >= cell.y && panel.x + panel.width <= cell.x + cell.width &&
                panel.y + panel.height <= cell.y + cell.height, 'zoom editor must stay inside tile ' + i);
            await zoomPanel.locator('.embyPortraitFitClose').tap();
            await zoomPanel.waitFor({state: 'hidden'});
        }
        await controls();
    }
    try {
        await page.goto(base + 'index.html');
        await page.waitForSelector('#submitLogin:enabled');
        await snap('login');
        await page.fill('#username', 'studio');
        await page.fill('#password', password);
        await page.tap('#submitLogin');
        await film(1).waitFor();
        await page.tap('#libraries button:last-child');
        await page.fill('#search', '01');
        await page.waitForFunction(() => document.querySelectorAll('.film').length === 1);
        await film(1).locator('.hasClips').waitFor();
        await film(1).tap();
        await page.fill('#search', '');
        await film(2).tap();
        await snap('picker');
        const settingsKey = 'multiwindow:' + new URL('../', base).pathname + ':settings';
        await page.evaluate(key => localStorage.setItem(key, JSON.stringify({
            previewWidth: 180, clipCacheQuality: '720', mediaCacheMode: 'off', mediaCacheLimitMb: 128
        })), settingsKey);
        await page.reload();
        await film(1).tap();
        await film(2).tap();
        assert.deepEqual(await page.evaluate(key => JSON.parse(localStorage.getItem(key)), settingsKey),
            {previewWidth: 180}, 'Migration should replace the old off default and preserve unrelated settings');
        // Compare with this server's actual HLS parameters, including any device
        // or account limits. Never record complete authenticated playback URLs.
        await page.evaluate(() => {
            window.cacheProfiles = new Map();
            const prepare = window.MultiWindowPlayback.prepare;
            window.MultiWindowPlayback.prepare = async (...args) => {
                const payload = await prepare(...args);
                if (payload.cacheStream) {
                    const params = new URL(payload.cacheStream.url).searchParams;
                    const profile = Array.from(params).filter(([key]) =>
                        /^(maxheight|maxwidth|videobitrate)$/i.test(key));
                    window.cacheProfiles.set(params.get('MediaSourceId'), profile);
                }
                return payload;
            };
        });
        await page.tap('#watch');
        await playing(2);
        const tiles = page.locator('.tile');
        assert.equal(await page.inputValue('#layoutMode'), 'auto');
        assert.ok((await tiles.nth(1).boundingBox()).y > 300);
        assert.ok(await page.evaluate(() => Array.from(document.querySelectorAll('video')).every(v => v.playsInline && v.muted)));
        await controls();
        await page.locator('.mute').first().tap();
        assert.deepEqual(await page.locator('video').evaluateAll(v => v.map(video => video.muted)), [false, true]);
        await page.locator('.mute').first().tap();
        await page.tap('#quickSettings');
        assert.equal(await page.locator('#grid').evaluate(grid => grid.inert), true);
        await page.tap('#done');
        assert.equal(await page.locator('#grid').evaluate(grid => grid.inert), false);
        await page.tap('#newWindow');
        await film(2).tap();
        assert.equal(await page.innerText('#watch'), '应用并播放');
        assert.equal(await page.getAttribute('#cancel', 'aria-label'), '取消更改');
        await page.setViewportSize({width: 320, height: 360});
        assert.ok((await page.locator('#search').boundingBox()).width > 150);
        await page.tap('#cancel');
        await playing(2);
        await page.setViewportSize({width: 390, height: 844});
        await controls();
        // Re-selecting an existing film changes order only. Neither video should reload.
        await page.evaluate(() => {
            window.orderCheck = [...document.querySelectorAll('.tile video')].map(v => [v, v.src, v.currentTime]);
        });
        for (const index of [1, 2]) {
            await controls();
            await page.tap('#newWindow');
            await film(index).tap();
            await film(index).tap();
            assert.equal(await page.innerText('#watch'), '应用并播放');
            await page.tap('#watch');
            await page.waitForFunction(i => document.querySelector('.tile:last-child video') === orderCheck[i - 1][0], index);
            await playing(2);
            assert.ok(await page.evaluate(() => orderCheck.every(([v, src, time]) =>
                v.isConnected && v.src === src && v.currentTime >= time)));
        }
        await page.evaluate(() => { delete window.orderCheck; });
        await controls();
        await snap('dual');
        await checkFullscreen(2);
        await checkDualZoom();
        // Revealing the toolbar with a tap must not click a newly visible X.
        await controls();
        const close = await tiles.first().locator('.close').boundingBox();
        await page.touchscreen.tap(118, 210);
        await page.locator('#stage.controls-hidden').waitFor({timeout: 1200});
        await page.touchscreen.tap(close.x + close.width / 2, close.y + close.height / 2);
        await page.locator('#stage.controls-hidden').waitFor({state: 'detached', timeout: 1200});
        assert.equal(await tiles.count(), 2);
        await page.setViewportSize({width: 844, height: 390});
        await page.waitForFunction(() => document.querySelectorAll('.tile')[1].offsetLeft > 300);
        await checkZoomPanels(2);
        await page.selectOption('#layoutMode', 'column');
        assert.equal((await tiles.nth(1).boundingBox()).x, 0);
        await page.selectOption('#layoutMode', 'auto');
        assert.ok((await tiles.nth(1).boundingBox()).x > 300);
        await controls();
        await page.tap('#newWindow');
        await page.tap('#preferences');
        assert.equal(await page.isChecked('#defaultMuted'), true);
        const [fromOptions] = await Promise.all([context.waitForEvent('page'), page.tap('#optionsWindow')]);
        await fromOptions.waitForSelector('.film');
        await fromOptions.tap('#preferences');
        assert.equal(await fromOptions.locator('#logout').innerText(), '断开连接');
        await fromOptions.tap('#logout');
        await fromOptions.waitForSelector('#login');
        await fromOptions.close();
        await page.bringToFront();
        await page.uncheck('#defaultMuted');
        assert.equal(await page.evaluate(key => JSON.parse(localStorage.getItem(key)).defaultMuted, settingsKey), false);
        assert.deepEqual(await page.locator('video').evaluateAll(v => v.map(video => video.muted)), [true, true]);
        await page.check('#defaultMuted');
        await page.tap('#done');
        await film(3).tap();
        await film(4).tap();
        const [extra] = await Promise.all([context.waitForEvent('page'), film(5).tap()]);
        await extra.waitForFunction(() => document.querySelector('.tile video')?.readyState >= 2);
        assert.match(await extra.locator('#grid').innerText(), /Studio 05/);
        assert.equal(await extra.evaluate(() => Object.keys(sessionStorage).some(k => k.includes(':session:'))), false);
        await page.bringToFront();
        await film(6).tap();
        await extra.waitForFunction(() => document.querySelectorAll('.tile').length === 2);
        assert.equal(context.pages().length, 2);
        assert.match(await extra.locator('#grid').innerText(), /Studio 06/);
        assert.equal(await page.locator('.film[aria-pressed=true]').count(), 4);
        await extra.close();
        await page.bringToFront();
        await page.tap('#watch');
        await playing(4);
        await controls();
        const [manual] = await Promise.all([context.waitForEvent('page'), page.tap('#nextWindow')]);
        await manual.waitForSelector('.film');
        assert.equal(await manual.locator('.film[aria-pressed=true]').count(), 0);
        await manual.close();
        await page.bringToFront();
        await playing(4);
        await controls();
        if (engine === 'chromium') {
            for (const index of [0, 1, 2, 3]) {
                const box = await tiles.nth(index).boundingBox();
                await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
                await page.waitForFunction(i => [...document.querySelectorAll('.tile .controls')].every(
                    (controls, n) => getComputedStyle(controls).opacity === (i === n ? '1' : '0')
                ), index);
            }
            await page.mouse.click(620, 102, {button: 'right'});
            assert.equal(await page.innerText('#paneName'), await tiles.nth(1).getAttribute('aria-label'));
            await page.click('#paneMenu [data-action=zoom]');
            await tiles.nth(1).locator('.embyPortraitFitPanel').waitFor();
            assert.ok(await tiles.nth(1).evaluate(tile => {
                const close = tile.querySelector('.close');
                close.focus();
                return document.activeElement !== close;
            }));
            await page.mouse.click(180, 102, {button: 'right'});
            await page.waitForSelector('#paneMenu');
            await page.keyboard.press('Escape');
            assert.ok(await page.isHidden('#paneMenu'));
            assert.ok(await zoomPanel.isVisible());
            await page.keyboard.press('Escape');
            await zoomPanel.waitFor({state: 'hidden'});
            await playing(4);
        }
        // Short panes must keep the active targets separate, including on the top row.
        for (const [width, height] of [[320,360], [320,568], [480,320], [568,320]]) {
            await page.setViewportSize({width, height});
            await controls();
            await page.waitForFunction(() => document.querySelector('#grid').dataset.layout ===
                (innerHeight > innerWidth ? 'column' : 'grid'));
            const collisions = await page.evaluate(() => {
                const targets = [...document.querySelectorAll(
                    '.tile button,.tile input,.tile select:enabled,#windowTools button,#layoutMode'
                )].filter(node => node.getBoundingClientRect().width && getComputedStyle(node).pointerEvents !== 'none');
                return targets.filter(node => {
                    const r = node.getBoundingClientRect();
                    return !node.contains(document.elementFromPoint(r.x + r.width/2, r.y + r.height/2)) ||
                        targets.some(other => {
                            const b = other.getBoundingClientRect();
                            return node !== other && Math.min(r.right,b.right) - Math.max(r.left,b.left) > 1 &&
                                Math.min(r.bottom,b.bottom) - Math.max(r.top,b.top) > 1;
                        });
                }).map(node => node.id || node.className || node.parentElement.className);
            });
            assert.deepEqual(collisions, [], 'Overlapping controls at ' + width + 'x' + height);
            await tiles.first().locator('.pane-more').tap();
            await page.locator('#paneClip').waitFor();
            await page.tap('#paneMenu [data-action=zoom]');
            await tiles.first().locator('.embyPortraitFitClose').tap();
        }
        await page.setViewportSize({width: 844, height: 390});
        await controls();
        await snap('landscape');
        await checkFullscreen(4);
        await checkZoomPanels(4);
        await page.setViewportSize({width: 390, height: 844});
        await page.waitForFunction(() => document.querySelectorAll('.tile')[3].offsetTop > 580);
        await controls();
        await snap('quad');
        await checkFullscreen(4);
        await checkZoomPanels(4);
        assert.equal(await page.locator('.tile').evaluateAll(nodes => nodes.some(n => n.scrollWidth > n.clientWidth + 1)), false);
        await page.tap('#newWindow');
        await film(2).tap();
        await film(3).tap();
        await film(4).tap();
        await page.tap('#preferences');
        const cache = await page.isEnabled('#cache');
        if (engine === 'chromium') assert.ok(cache, 'Chromium should allow MP4 clip caching');
        const supportsHls = await page.evaluate(() => !!window.Hls?.isSupported?.());
        assert.equal(await page.locator('#clipCacheQuality').count(), 0);
        assert.equal(await page.inputValue('#previewWidth'), '180');
        assert.equal(await page.inputValue('#cache'), '128', 'Touch devices should cache clips by default');
        await page.tap('#done');
        await page.tap('#watch');
        await playing(1);
        await controls();
        // Count the reader separately to verify a real cache fill. Once ready,
        // count all media GETs, including requests from native playback.
        let clip;
        function clipRange(request) {
            return clip && ['fetch', 'xhr'].includes(request.resourceType()) && request.method() === 'GET' &&
                new URL(request.url()).pathname === clip.path && /^bytes=\d+-\d+$/i.test(request.headers().range || '');
        }
        if (forceHls && cache) {
            await page.route('**/*', route => {
                if (!clipRange(route.request())) return route.fallback();
                clip.blocked++;
                return route.fulfill({status: 416, body: ''});
            });
        }
        page.on('response', response => {
            if (response.status() === 206 && clipRange(response.request())) clip.ranges++;
        });
        page.on('request', request => {
            if (!clip) return;
            const {pathname, searchParams: params} = new URL(request.url());
            if (request.method() === 'GET' && (pathname === clip.path || /\.(m3u8|m4s|ts|mp4|aac)$/i.test(pathname))) {
                clip.mediaReads++;
            }
            if (/\.m3u8$/i.test(pathname)) clip.playlists++;
            if (/\/master\.m3u8$/i.test(pathname)) {
                clip.profiles.push([params.get('MediaSourceId'), Array.from(params).filter(([key]) =>
                    /^(maxheight|maxwidth|videobitrate)$/i.test(key))]);
            }
            if (/\.ts$/i.test(pathname)) clip.segments++;
        });
        async function cacheClip(id) {
            const path = await page.locator('video').evaluate(v => new URL(v.currentSrc || v.src).pathname);
            clip = {path, ranges: 0, blocked: 0, playlists: 0, segments: 0, profiles: [], mediaReads: 0};
            await page.selectOption('.segments select', id);
            // Some WebKit versions can loop online but cannot use HLS.js.
            if (!cache || (forceHls && engine === 'webkit' && !supportsHls)) {
                clip.onlineOnce = true;
                return;
            }
            await page.waitForFunction(allowOnline => {
                const video = document.querySelector('video');
                const label = document.querySelector('.segments select').selectedOptions[0].textContent;
                if (allowOnline && /在线|未缓存/.test(label) && video.readyState >= 2) return true;
                return video.src.startsWith('blob:') && video.videoWidth && /✓ (原片)?内存/.test(label);
            }, engine === 'webkit' && !supportsHls, {timeout: 35000});
            const label = await page.locator('.segments select option:checked').textContent();
            if (engine === 'webkit' && !supportsHls && /在线|未缓存/.test(label)) {
                // Windows WebKit can play HTTP MP4 but may reject even an unmodified
                // MP4 blob. Require a real cache attempt and a healthy online recovery.
                assert.ok(clip.ranges > 0 && clip.playlists === 0);
                assert.ok(await page.locator('video').evaluate(v => !v.error && v.videoWidth && v.src.startsWith('http')));
                clip.onlineOnce = true;
                console.log(engine, 'MP4 blob unavailable, checking one-pass playback');
                return;
            }
            if (!forceHls && (engine === 'chromium' || label.includes('原片'))) {
                assert.match(label, /原片/, 'A compatible MP4 should use original bytes');
                assert.ok(clip.ranges > 0, 'Expected a successful HTTP 206 Range fetch for the MP4');
                assert.equal(clip.playlists + clip.segments, 0, 'Original clip unexpectedly requested HLS');
                clip.original = true;
                console.log(engine, id, 'original MP4 range responses:', clip.ranges);
                return;
            }
            if (forceHls && engine === 'chromium') assert.ok(clip.blocked > 0, 'Range failure was not exercised');
            assert.doesNotMatch(label, /原片/);
            assert.ok(clip.profiles.length, 'Expected an HLS clip request');
            const negotiated = new Map(await page.evaluate(() => Array.from(window.cacheProfiles)));
            const profile = pairs => pairs.map(([key, value]) => [key.toLowerCase(), value]).sort();
            for (const [source, actual] of clip.profiles) {
                assert.ok(negotiated.has(source), 'No negotiated profile for this clip');
                assert.deepEqual(profile(actual), profile(negotiated.get(source)), 'The cache must preserve negotiated video quality');
            }
            assert.ok(clip.segments > 0 && clip.segments <= 8, 'Unexpected TS prefetch count: ' + clip.segments);
            console.log(engine, id, 'TS requests until ready:', clip.segments);
        }
        await cacheClip('s1');
        if (clip.onlineOnce) {
            await page.waitForFunction(() => document.querySelector('video').paused &&
                document.querySelector('.segments select').selectedOptions[0].textContent.includes('未缓存'));
            await controls();
            await page.tap('#newWindow');
            await page.tap('#preferences');
            await page.selectOption('#cache', '0');
            await page.tap('#done');
            await page.tap('#cancel');
            await playing(1);
            assert.equal(await page.evaluate(key => JSON.parse(localStorage.getItem(key)).cacheChoice, settingsKey), true);
        }
        const atReady = clip.mediaReads;
        await page.evaluate(() => {
            const video = document.querySelector('video');
            window.wraps = 0;
            let last = video.currentTime;
            video.ontimeupdate = () => {
                // Remuxed MP4 can use a clip-relative presentation timeline.
                if (last - video.currentTime > 1.5) window.wraps++;
                last = video.currentTime;
            };
        });
        await page.waitForFunction(() => window.wraps >= 2);
        if (!clip.onlineOnce) {
            assert.equal(clip.mediaReads, atReady, 'Cached loops must not fetch more media');
            console.log(engine, 'two cached loops, no additional media requests');
        }
        if (clip.original) {
            assert.equal(clip.playlists + clip.segments, 0, 'Original MP4 loop fell back to HLS');
            assert.match(await page.locator('.segments select option:checked').textContent(), /原片/);
        }
        clip = null;
        await controls();
        await page.tap('.tile .close');
        // Optional local fixture: 7 s, 3840x2160 H.264 "Resolution Trial".
        // Provide only the segment definition. Both video streams come from Emby.
        if (cache && process.env.MW_TEST_4K === '1' && !(forceHls && engine === 'webkit' && !supportsHls)) {
            await page.route('**/SegmentLoop/Segments/**', route => route.fulfill({
                json: [{id: 'detail', name: 'Resolution', startMs: 1000, endMs: 5000}]
            }));
            await page.fill('#search', 'Resolution Trial');
            await page.locator('.film').filter({hasText: 'Resolution Trial'}).first().tap();
            await page.tap('#watch');
            await playing(1);
            const dimensions = () => page.locator('video').evaluate(video => [video.videoWidth, video.videoHeight]);
            assert.deepEqual(await dimensions(), [3840, 2160]);
            await controls();
            await zoomButtons.first().tap();
            await zoomPanel.getByRole('slider', {name: '缩放倍率'}).fill('250');
            await zoomPanel.locator('.embyPortraitFitClose').tap();
            const magnification = () => page.locator('video').evaluate(video =>
                Math.round(video.getBoundingClientRect().width / video.clientWidth * 100));
            assert.equal(await magnification(), 250);
            await cacheClip('detail');
            assert.deepEqual(await dimensions(), [3840, 2160]);
            assert.equal(await magnification(), 250);
            console.log('4K cached at 3840x2160 with 250% zoom preserved');
            await controls();
            await page.tap('.tile .close');
        }
        await page.tap('#preferences');
        await page.tap('#logout');
        await page.waitForSelector('#welcome');
        assert.equal(await page.locator('video').count(), 0);
        assert.ok(await page.evaluate(() => !Object.keys(sessionStorage).some(k => k.includes(':session:'))));
        assert.deepEqual(errors, []);
        console.log(engine, 'passed, memory cache:', cache);
    } catch (error) {
        await snap('error').catch(() => {});
        console.error(await page.evaluate(() => ({
            events: window.mediaLog,
            error: document.querySelector('#loginError')?.textContent, status: document.querySelector('#feedback')?.textContent,
            toast: document.querySelector('#toast')?.textContent,
            clips: document.querySelector('.segments select')?.textContent,
            playback: Array.from(document.querySelectorAll('video'), v => [v.currentTime, v.readyState, v.error?.code]),
            messages: Array.from(document.querySelectorAll('.status'), e => e.textContent)
        })), errors);
        throw error;
    } finally {
        console.log(engine, responseCodes);
        await browser.close();
    }
}
run(process.argv[2] || 'chromium').catch(err => { console.error(err.stack.split('?')[0]); process.exitCode = 1; });
