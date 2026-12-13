// Run only against a disposable Emby 4.9 test library with four numbered short
// MP4s. Playback updates this test account's history and signs it out at the end.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium, webkit} = require('playwright');
const base = process.env.MW_TEST_URL || 'http://127.0.0.1:18097/emby/MultiWindow/';
const password = fs.readFileSync(process.env.MW_TEST_PASSWORD_FILE, 'utf8').trim();
const shots = process.env.MW_SCREENSHOTS;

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
        // The zoom controls float outside the tiles. Match by screen position,
        // not load order, and check the actual touch target after rotation.
        await page.waitForFunction(n => {
            const tiles = [...document.querySelectorAll('.tile')];
            const toggles = [...document.querySelectorAll('.embyPortraitFitToggle')];
            return tiles.length === n && toggles.length === n && tiles.every(tile => {
                const box = tile.getBoundingClientRect();
                return toggles.some(toggle => {
                    const r = toggle.getBoundingClientRect();
                    return r.width && r.height && r.left >= box.left && r.right <= box.right &&
                        r.top >= box.top && r.bottom <= box.bottom;
                });
            });
        }, count);
        const blocked = await page.evaluate(() => {
            const selectors = '.embyPortraitFitToggle, .tile .play, .tile .mute, .tile .drag-handle,' +
                ' .tile .close, .tile .seek input, .tile .segments select:enabled, #windowTools button:not([hidden])';
            return [...document.querySelectorAll(selectors)].filter(button => {
                const r = button.getBoundingClientRect();
                return !button.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
            }).map(button => button.id || button.className || button.parentElement.className);
        });
        assert.deepEqual(blocked, [], 'Unreachable player controls: ' + blocked.join(', '));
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
    async function checkQuadZoom() {
        await checkControls(4);
        for (let i = 0; i < 4; i++) {
            await controls();
            const button = zoomButtons.nth(i);
            await button.tap();
            await zoomPanel.waitFor();
            assert.equal(await button.getAttribute('aria-expanded'), 'true');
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
            previewWidth: 180, clipCacheQuality: '720'
        })), settingsKey);
        await page.reload();
        await film(1).tap();
        await film(2).tap();
        assert.deepEqual(await page.evaluate(key => JSON.parse(localStorage.getItem(key)), settingsKey),
            {previewWidth: 180}, 'Migration should remove only the obsolete cache quality setting');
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
        assert.ok((await tiles.nth(1).boundingBox()).y > 300);
        assert.ok(await page.evaluate(() => Array.from(document.querySelectorAll('video')).every(v => v.playsInline && v.muted)));
        await controls();
        await page.locator('.mute').first().tap();
        assert.deepEqual(await page.locator('video').evaluateAll(v => v.map(video => video.muted)), [false, true]);
        await page.locator('.mute').first().tap();
        await snap('dual');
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
        await controls();
        await page.tap('#newWindow');
        await film(3).tap();
        await film(4).tap();
        await film(5).tap();
        assert.equal(await page.locator('.film[aria-pressed=true]').count(), 4);
        await page.tap('#watch');
        await playing(4);
        await controls();
        await snap('landscape');
        await checkQuadZoom();
        await page.setViewportSize({width: 390, height: 844});
        await page.waitForFunction(() => document.querySelectorAll('.tile')[3].offsetTop > 580);
        await controls();
        await snap('quad');
        await checkQuadZoom();
        assert.equal(await page.locator('.tile').evaluateAll(nodes => nodes.some(n => n.scrollWidth > n.clientWidth + 1)), false);
        await page.tap('#newWindow');
        await film(2).tap();
        await film(3).tap();
        await film(4).tap();
        await page.tap('#preferences');
        const cache = await page.isEnabled('#cache');
        assert.equal(await page.locator('#clipCacheQuality').count(), 0);
        assert.equal(await page.inputValue('#previewWidth'), '180');
        if (cache) await page.selectOption('#cache', '128');
        await page.tap('#done');
        await page.tap('#watch');
        await playing(1);
        await controls();
        const cacheProfiles = [];
        let segments = 0;
        page.on('request', request => {
            const {pathname, searchParams: params} = new URL(request.url());
            if (pathname.endsWith('/master.m3u8')) {
                cacheProfiles.push([params.get('MediaSourceId'), Array.from(params).filter(([key]) =>
                    /^(maxheight|maxwidth|videobitrate)$/i.test(key))]);
            }
            if (pathname.endsWith('.ts')) segments++;
        });
        await page.selectOption('.segments select', 's1');
        if (cache) {
            await page.waitForFunction(() => document.querySelector('video').src.startsWith('blob:') &&
                document.querySelector('.segments select').selectedOptions[0].textContent.includes('内存'), null, {timeout: 35000});
            assert.ok(cacheProfiles.length, 'Expected an HLS clip request');
            const negotiated = new Map(await page.evaluate(() => Array.from(window.cacheProfiles)));
            const profile = pairs => pairs.map(([key, value]) => [key.toLowerCase(), value]).sort();
            for (const [source, actual] of cacheProfiles) {
                assert.ok(negotiated.has(source), 'No negotiated profile for this clip');
                assert.deepEqual(profile(actual), profile(negotiated.get(source)), 'The cache must preserve negotiated video quality');
            }
            assert.ok(segments > 0 && segments <= 8, 'Excessive prefetch for the 2–5 s clip: ' + segments);
            console.log(engine, 'TS requests until ready:', segments);
        }
        await page.evaluate(() => {
            const video = document.querySelector('video');
            window.wraps = 0;
            let last = video.currentTime;
            video.ontimeupdate = () => {
                if (last > 4 && video.currentTime < 3.3) window.wraps++;
                last = video.currentTime;
            };
        });
        await page.waitForFunction(() => window.wraps >= 2);
        await controls();
        await page.tap('.tile .close');
        // Optional local fixture: 7 s, 3840x2160 H.264 "Resolution Trial".
        // Provide only the segment definition. Both video streams come from Emby.
        if (cache && process.env.MW_TEST_4K === '1') {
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
            await page.selectOption('.segments select', 'detail');
            await page.waitForFunction(() => document.querySelector('video').src.startsWith('blob:') &&
                document.querySelector('.segments select').selectedOptions[0].textContent.includes('内存') &&
                document.querySelector('video').videoWidth, null, {timeout: 35000});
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
