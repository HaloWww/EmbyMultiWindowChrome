'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {chromium} = require('playwright');
const {root, fixture, ffmpeg, originals, requests, server, extensionShim, gmShim} = require('./offline-loop.cjs');

// Reuse the fast-start fixture without requiring FFmpeg on machines with prebuilt media.
// When available, also test a trailing moov, B frames and a 12-second keyframe interval.
const cases = [['/original.mp4', false], ['/original.mp4', true], ['/original.mp4', 'greasyfork']];
let tailDirectory;
if (!process.env.EMBY_TEST_FIXTURE || process.env.EMBY_TEST_FFMPEG) {
    tailDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'emby-tail-'));
    const tail = path.join(tailDirectory, 'tail.mp4');
    ffmpeg(['-i', path.join(fixture, 'original.mp4'), '-c:v', 'libx264', '-preset', 'veryfast',
        '-g', '144', '-sc_threshold', '0', '-bf', '3', '-c:a', 'copy', tail]);
    originals.set('/tail.mp4', tail);
    cases.push(['/tail.mp4', false]);
}

async function verify(browser, base, file, userscript) {
    const context = await browser.newContext();
    const errors = [], progress = [];
    const first = requests.length;
    await context.route('http://127.0.0.1:47831/**', route => route.fulfill({status: 204}));
    await context.addInitScript(userscript ? gmShim : extensionShim);
    if (userscript === 'greasyfork') {
        const worker = fs.readFileSync(path.join(root, 'hls.worker.js'), 'utf8');
        await context.addInitScript({content: fs.readFileSync(path.join(root, 'hls.js'), 'utf8') +
            '\nwindow.GM_getResourceText = () => ' + JSON.stringify(worker) + ';\n' +
            fs.readFileSync(path.join(root, 'dist', 'EmbyMultiWindow.greasyfork.user.js'), 'utf8')});
    } else if (userscript) await context.addInitScript({path: path.join(root, 'dist', 'EmbyMultiWindow.user.js')});
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', req => {
        if (req.url() === base + '/progress') progress.push(req.postDataJSON());
    });
    await page.goto(base + (userscript ? '/userscript-host?embyMultiWindow=player&embyMultiWindowId=original&cacheTest=1'
        : '/player.html?cacheTest=1'), {waitUntil: 'commit'});
    await page.waitForFunction(() => window.__embyMultiWindowCacheTest, null, {timeout: 5000});
    await page.evaluate(async ({base, file, userscript}) => {
        const api = window.__embyMultiWindowCacheTest;
        if (userscript) GM_setValue('embyMultiWindow.userscript.settings', {defaultMuted: true});
        const direct = {url: base + file, nativeTrial: true, isHls: false, playMethod: 'DirectPlay', playSessionId: 'direct'};
        // A compatible source must win even when Emby also offers a transcode.
        const cacheStream = userscript ? {url: base + '/hls/ts/main.m3u8', isHls: true,
            playSessionId: 'unused', playMethod: 'Transcode'} : null;
        await api.addPayload({requestId: 'mp4', item: {Id: 'item', Name: 'MP4', RunTimeTicks: 1800000000},
            mediaSource: {Id: 'mp4', Container: 'mp4', RunTimeTicks: 1800000000,
                MediaStreams: [{Type: 'Video', Codec: 'h264'}, {Type: 'Audio', Codec: 'aac'}]},
            stream: direct, directStream: direct, cacheStream, endpoints: {
                stopEncoding: base + '/stop', segments: base + '/segments', thumbnailSet: base + '/thumbnails',
                thumbnailImage: base + '/image', reportStart: base + '/start', reportProgress: base + '/progress',
                reportStopped: base + '/stopped'}});
        const slot = window.testSlot = api.getSlots()[0];
        await slot.segmentsReady;
        if (slot.video.muted !== !!userscript) throw new Error('Wrong initial audio setting');
        slot.tile.querySelector('.mute').click();
        await slot.video.play();
        window.absoluteTime = () => slot.video.currentTime + (slot.originalClip?.offset ?? 0);
    }, {base, file, userscript});
    const select = page.locator('.segments select');
    await select.selectOption('late');
    await page.waitForFunction(() => !testSlot.clipCacheLoading && (testSlot.clipCacheReady ||
        testSlot.playbackPhase === 'cache-failed' || testSlot.video.error), null, {timeout: 15000});
    const ready = await page.evaluate(() => {
        const {video, stream, originalClip, segmentSelect, status, activeSegment, clipCacheReady} = testSlot;
        return {blob: stream.url, current: video.currentSrc, offset: originalClip?.offset, ready: clipCacheReady,
            absolute: absoluteTime(), id: activeSegment?.id, width: video.videoWidth,
            label: [segmentSelect.selectedOptions[0]?.textContent, segmentSelect.title, status.textContent].join(' ')};
    });
    console.log({file, userscript, ready});
    assert.ok(ready.ready && ready.offset > 0 && ready.offset <= 80 && ready.width === 320);
    assert.match(ready.blob, /^blob:/);
    assert.equal(ready.current, ready.blob);
    assert.match(ready.label, /原片/);
    assert.equal(ready.id, 'late');
    assert.ok(ready.absolute >= 79.9 && ready.absolute < 102);
    const ranges = requests.slice(first).filter(r => r.path === file && r.dest !== 'video' && r.range);
    assert.ok(ranges.length > 0, 'No MP4 byte ranges requested by the cache');
    const bytes = ranges.reduce((sum, r) => {
        const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(r.range);
        return sum + Number(end) - Number(start) + 1;
    }, 0);
    const total = fs.statSync(originals.get(file)).size;
    assert.ok(bytes < total / 2, 'Late clip fetched too much of the original file');
    console.log('Original clip range bytes:', bytes, 'of', total);
    const cached = requests.length;
    progress.length = 0;
    await page.evaluate(() => {
        const {video} = testSlot;
        window.loops = 0;
        let reachedEnd = false;
        video.requestVideoFrameCallback(function checkFrame(_, {mediaTime}) {
            if (window.loops >= 3 || !testSlot.originalClip) return;
            if (mediaTime + testSlot.originalClip.offset > 97) reachedEnd = true;
            video.requestVideoFrameCallback(checkFrame);
        });
        video.addEventListener('seeked', () => {
            if (reachedEnd && Math.abs(absoluteTime() - 80) < 1) {
                window.loops++;
                reachedEnd = false;
            }
        });
        video.playbackRate = 8;
    });
    await page.waitForFunction(() => window.loops >= 3, null, {timeout: 30000});
    assert.equal(await page.evaluate(() => testSlot.video.muted), !userscript, 'local loops keep the audio override');
    assert.ok(progress.some(p => p.EventName === 'seek' && Math.abs(p.PositionTicks / 1e7 - 80) < 1), 'Relative seek report');
    await page.evaluate(() => { testSlot.video.playbackRate = 1; });
    await select.selectOption('inner');
    await page.waitForFunction(() => !testSlot.video.seeking && Math.abs(absoluteTime() - 82) < 1);
    assert.equal(await page.evaluate(() => testSlot.activeSegment?.id === 'inner' &&
        testSlot.clipCacheReady && !testSlot.clipCacheLoading && testSlot.stream.url), ready.blob);
    const sliderReport = page.waitForRequest(req => {
        if (req.url() !== base + '/progress') return false;
        const report = req.postDataJSON();
        return report.EventName === 'seek' && Math.abs(report.PositionTicks / 1e7 - 90.36) < 0.1;
    }, {timeout: 5000});
    await page.evaluate(() => {
        testSlot.tile.querySelector('.play').click();
        const slider = testSlot.seekSlider;
        slider.value = '502'; // 50.2% of 180s is 90.36s, away from a rounded second boundary.
        slider.dispatchEvent(new Event('input'));
        slider.dispatchEvent(new Event('change'));
    });
    await sliderReport;
    await page.waitForFunction(() => testSlot.video.paused && !testSlot.video.seeking && Math.abs(absoluteTime() - 90.36) < 0.1);
    assert.match(await page.locator('.tile .time').textContent(), /1:30\s*\/\s*3:00/);
    assert.deepEqual(requests.slice(cached).filter(r => r.path === file), [], 'Original fetched during local loops');
    await select.selectOption('');
    await page.waitForFunction(url => !testSlot.clipCacheReady && !testSlot.originalClip && !testSlot.activeSegment &&
        testSlot.video.currentSrc === url && testSlot.video.readyState >= 2 && !testSlot.video.seeking,
        base + file, {timeout: 10000});
    assert.ok(await page.evaluate(() => testSlot.video.paused && Math.abs(testSlot.video.currentTime - 90.36) < 0.2));
    assert.equal(await page.evaluate(() => testSlot.video.muted), !userscript, 'returning online keeps the audio override');
    assert.deepEqual(requests.slice(first).filter(r => r.path.startsWith('/hls/') || r.path === '/stop'), []);
    assert.deepEqual(errors, []);
    await context.close();
}

(async () => {
    const browser = await chromium.launch({executablePath: process.env.EMBY_TEST_BROWSER ||
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', headless: true,
        args: ['--autoplay-policy=no-user-gesture-required']});
    try {
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        for (const [file, userscript] of cases) {
            await verify(browser, 'http://127.0.0.1:' + server.address().port, file, userscript);
        }
        console.log('Original MP4 loops passed');
    } finally {
        await browser.close();
        await new Promise(resolve => server.close(resolve));
        if (tailDirectory) fs.rmSync(tailDirectory, {recursive: true, force: true});
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
