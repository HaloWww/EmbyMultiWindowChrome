'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {chromium} = require('playwright');
const root = path.join(__dirname, '..');
const scriptPath = process.env.EMBY_TEST_USERSCRIPT || path.join(root, 'dist', 'EmbyMultiWindow.user.js');
const script = fs.readFileSync(scriptPath, 'utf8');
const requiredCode = script.includes('// @require') ? fs.readFileSync(path.join(root, 'hls.js'), 'utf8') : '';
const resourceCode = `window.GM_getResourceText = () => ${JSON.stringify(fs.readFileSync(path.join(root, 'hls.worker.js'), 'utf8'))};\n`;
const origin = 'http://192.168.8.10:8096';
const gmMock = `
window.unsafeWindow = window;
window.bootCrypto = {secure: isSecureContext, uuid: typeof crypto.randomUUID};
window.handoffs = [];
window.addEventListener('emby-multiwindow-userscript-ready', () => {
  window.handoffs.push(typeof window.__embyMultiWindowPrepareWindow);
});
const gmValues = new Map(), gmWatchers = new Map();
window.GM_getValue = (key, fallback) => gmValues.has(key) ? gmValues.get(key) : fallback;
window.GM_setValue = (key, value) => {
  const old = gmValues.get(key); gmValues.set(key, value);
  (gmWatchers.get(key) || []).forEach(callback => callback(key, old, value, true));
};
window.GM_deleteValue = key => gmValues.delete(key);
window.GM_listValues = () => [...gmValues.keys()];
window.GM_addValueChangeListener = (key, callback) => gmWatchers.set(key, [...(gmWatchers.get(key) || []), callback]);
window.GM_registerMenuCommand = () => {};
window.GM_addStyle = css => {
  const style = document.createElement('style'); style.textContent = css;
  if (document.documentElement) document.documentElement.appendChild(style);
  else document.addEventListener('DOMContentLoaded', () => document.head.appendChild(style), {once:true});
};
window.GM_xmlhttpRequest = () => {throw new Error('Unexpected GM network request');};
`;
const html = `<!doctype html><html><body>
<div class="itemView"><div class="mainDetailButtons"></div></div>
<script>
window.itemReads = [];
document.querySelector('.itemView').dispatchEvent(new CustomEvent('itemshow', {
  bubbles: true, detail: {item: {Id:'movie-1', Type:'Movie', MediaType:'Video'}}
}));
setTimeout(() => {
  window.Emby = {importModule: async () => ({})};
  window.ApiClient = {
    getPlaybackInfo() {}, getCurrentUserId: () => 'test-user',
    getItem: async (user, id) => {
      window.itemReads.push(id);
      if (id === 'slow') await new Promise(resolve => setTimeout(resolve, 500));
      return {Id:id, Type:'Movie', MediaType:'Video', Name:id};
    }
  };
}, 50);
</script></body></html>`;
async function checkPlaybackHandoff(page) {
  await page.evaluate(() => {
    const current = {Id: 'playing', Name: 'Playing', MediaType: 'Video'};
    const source = {Id: 'source', Container: 'mp4', MaxStreamingBitrate: 65000000,
      MediaStreams: [{Type: 'Video', Codec: 'h264'}]};
    const player = {};
    window.transfer = {ticks: [], limits: [], payloads: [], paused: 0, current};
    window.manager = {
      currentItem: () => transfer.current, getCurrentPlayer: () => player,
      getCurrentTicks: () => 123456789, currentTime: () => 246813579,
      currentMediaSource: () => source, isPlaying: () => true, pause: () => transfer.paused++
    };
    class Client {
      getItem(user, id) { return Promise.resolve({Id: id, MediaType: 'Video', Name: id}); }
      serverAddress() { return location.origin; }
      deviceId() { return 'device'; }
      getCurrentUserId() { return 'test-user'; }
      setAuthenticationInfo() {}
      isLoggedIn() { return true; }
      accessToken() { return 'dummy'; }
      getUrl(path) { return new URL(path, location.origin).href; }
      getPlaybackInfo(id, options) {
        transfer.ticks.push(options.StartTimeTicks);
        transfer.limits.push(options.MaxStreamingBitrate);
        if (transfer.switchItem) transfer.current = {...current, Id: 'next'};
        return Promise.resolve({MediaSources: [source]});
      }
    }
    window.Emby.importModule = async name => {
      if (name === 'playbackManager') return manager;
      if (name.endsWith('/apiclient.js')) return Client;
      if (name.endsWith('/browserdeviceprofile.js')) return () => ({MaxStreamingBitrate: 200000000});
      throw new Error(name);
    };
    window.ApiClient = new Client();
    window.open = () => ({focus() {}});
    window.addEventListener('message', ({data}) => {
      if (data?.type === 'ADD_VIDEO') transfer.payloads.push(data.payload);
    });
    const container = document.createElement('div');
    container.id = 'hostPlayer';
    container.innerHTML = '<video src="data:video/mp4;base64,"></video>';
    document.body.append(container);
  });
  const launcher = page.locator('#emby-multiwindow-launcher');
  const confirmJoin = async (count, ok) => {
    await page.waitForFunction(n => transfer.payloads.length === n, count);
    assert.equal(await page.evaluate(() => transfer.payloads.at(-1).confirmJoin), true);
    assert.equal(await launcher.isDisabled(), true, 'Enqueuing alone must not complete the handoff');
    await page.evaluate(ok => {
      const {requestId} = transfer.payloads.at(-1);
      GM_setValue('embyMultiWindow.userscript.joinResult', {requestId, ok, error: ok ? '' : 'Window full'});
    }, ok);
    await page.waitForFunction(() => !document.querySelector('#emby-multiwindow-launcher').disabled);
  };
  await launcher.waitFor({state: 'visible'});
  await page.evaluate(() => document.querySelector('#hostPlayer').requestFullscreen());
  await page.locator('#hostPlayer #emby-multiwindow-launcher').waitFor();
  await launcher.click();
  await page.waitForFunction(() => transfer.payloads.length === 1);
  assert.equal(await page.evaluate(() => transfer.paused), 0);
  await confirmJoin(1, true);
  await page.waitForFunction(() => transfer.paused === 1);
  assert.deepEqual(await page.evaluate(() => transfer.ticks), [123456789]);
  assert.deepEqual(await page.evaluate(() => transfer.limits), [65000000]);
  assert.deepEqual(await page.evaluate(() => transfer.payloads.map(p => [p.item.Id, p.startPositionTicks])),
    [['playing', 123456789]]);
  await page.evaluate(() => document.exitFullscreen());
  await page.locator('body > #emby-multiwindow-launcher').waitFor();
  await page.evaluate(() => { delete manager.getCurrentTicks; transfer.switchItem = true; });
  await launcher.click({modifiers: ['Shift']});
  await confirmJoin(2, true);
  await page.waitForFunction(() => transfer.payloads.length === 2 && !document.querySelector('#emby-multiwindow-launcher').disabled);
  assert.deepEqual(await page.evaluate(() => transfer.ticks), [123456789, 246813579]);
  assert.equal(await page.evaluate(() => transfer.payloads[1].startPositionTicks), 246813579);
  assert.equal(await page.evaluate(() => transfer.payloads[1].openInNewWindow), true);
  assert.equal(await page.evaluate(() => transfer.paused), 1, 'a new playing item must not be paused');
  await page.evaluate(() => { transfer.switchItem = false; });
  await launcher.click();
  await confirmJoin(3, false);
  assert.equal(await page.evaluate(() => transfer.paused), 1, 'A rejection must leave the same item playing');
  assert.equal(await page.locator('#emby-multiwindow-toast').textContent(), 'Window full');
  await page.evaluate(() => document.querySelector('#hostPlayer').remove());
  await launcher.waitFor({state: 'hidden'});
  console.log('Emby playback handoff, fullscreen, resume ticks and track change: OK');
}

(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.EMBY_TEST_BROWSER || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true
  });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript({content: gmMock + '\n' + resourceCode + requiredCode + '\n' + script});
    await page.route(origin + '/**', route => route.fulfill({contentType:'text/html', body:html}));
    await page.goto(origin + '/web/index.html#!/item?id=movie-1');
    const boot = await page.evaluate(() => window.bootCrypto);
    assert.deepEqual(boot, {secure:false, uuid:'undefined'});
    assert.deepEqual(await page.evaluate(() => window.handoffs), ['function']);
    await page.locator('.emby-multiwindow-detail-button').waitFor({state:'visible'});
    assert.equal(await page.locator('.emby-multiwindow-detail-button').count(), 1);
    assert.equal(await page.evaluate(() => document.querySelector('.emby-multiwindow-detail-button').embyMultiWindowItem.Id), 'movie-1');
    assert.deepEqual(await page.evaluate(() => window.itemReads), ['movie-1']);
    await page.evaluate(() => {location.hash = '!/item?id=slow';});
    await page.waitForFunction(() => window.itemReads.includes('slow'));
    await page.evaluate(() => {location.hash = '!/item?id=movie-2';});
    await page.waitForFunction(() => document.querySelector('.emby-multiwindow-detail-button')?.embyMultiWindowItem.Id === 'movie-2');
    await page.waitForTimeout(600);
    assert.equal(await page.evaluate(() => document.querySelector('.emby-multiwindow-detail-button').embyMultiWindowItem.Id), 'movie-2');
    await page.evaluate(() => {
      document.querySelector('.emby-multiwindow-detail-button').remove();
      document.querySelector('.itemView').classList.add('restored');
    });
    await page.locator('.emby-multiwindow-detail-button').waitFor({state:'visible'});
    assert.equal(await page.locator('.emby-multiwindow-detail-button').count(), 1);
    assert.deepEqual(errors, []);
    console.log('HTTP LAN startup, missed itemshow, route races and restored details: OK');
    await checkPlaybackHandoff(page);
    assert.deepEqual(errors, []);
    const player = await browser.newPage();
    await player.addInitScript({content: gmMock + '\n' + resourceCode + requiredCode + '\n' + script});
    await player.route(origin + '/**', route => route.fulfill({contentType:'text/html', body:html}));
    await player.goto(origin + '/web/index.html?embyMultiWindow=player');
    await player.locator('#fullscreen').waitFor({state:'visible'});
    // Use a video surface to exercise a real double-click activation without media/session requests.
    await player.evaluate(() => {
      document.querySelector('#empty').hidden = true;
      const video = document.createElement('video');
      video.style.cssText = 'width:100%;height:100%';
      document.querySelector('#grid').appendChild(video);
    });
    await player.locator('video').dblclick();
    await player.waitForFunction(() => document.fullscreenElement?.id === 'stage');
    await player.waitForFunction(() => document.querySelector('#fullscreen').getAttribute('aria-pressed') === 'true');
    await player.keyboard.press('f');
    await player.waitForFunction(() => !document.fullscreenElement);
    assert.equal(await player.locator('.tile .title').count(), 0);
    console.log('Bundled HTTP LAN userscript player, double-click fullscreen and F exit: OK');
    if (process.env.EMBY_TEST_LIVE_URL) {
      const live = await browser.newPage();
      const liveErrors = [];
      live.on('pageerror', error => liveErrors.push(error.message));
      await live.addInitScript({content: gmMock + '\n' + resourceCode + requiredCode + '\n' + script});
      await live.goto(process.env.EMBY_TEST_LIVE_URL);
      await live.waitForFunction(() => !!document.querySelector('#emby-multiwindow-launcher'));
      assert.ok(!liveErrors.some(error => /randomUUID|before initialization/.test(error)), liveErrors.join('\n'));
      console.log('Actual Emby page: ' + JSON.stringify(await live.evaluate(() => ({
        version: document.documentElement.dataset.appversion, boot:window.bootCrypto,
        entryStarted:!!window.__embyMultiWindowLoaded, launcherCreated:!!document.querySelector('#emby-multiwindow-launcher')
      }))));
    }
  } finally { await browser.close(); }
})().catch(error => {console.error(error);process.exitCode=1;});
