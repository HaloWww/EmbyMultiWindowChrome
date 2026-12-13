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
        await page.reload();
        await film(1).tap();
        await film(2).tap();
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
        await page.setViewportSize({width: 390, height: 844});
        await page.waitForFunction(() => document.querySelectorAll('.tile')[3].offsetTop > 580);
        await controls();
        await snap('quad');
        assert.equal(await page.locator('.tile').evaluateAll(nodes => nodes.some(n => n.scrollWidth > n.clientWidth + 1)), false);
        await page.tap('#newWindow');
        await film(2).tap();
        await film(3).tap();
        await film(4).tap();
        await page.tap('#preferences');
        const cache = await page.isEnabled('#cache');
        if (cache) await page.selectOption('#cache', '128');
        await page.tap('#done');
        await page.tap('#watch');
        await playing(1);
        await controls();
        await page.selectOption('.segments select', 's1');
        if (cache) {
            await page.waitForFunction(() => document.querySelector('video').src.startsWith('blob:') &&
                document.querySelector('.segments select').selectedOptions[0].textContent.includes('内存'), null, {timeout: 35000});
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
