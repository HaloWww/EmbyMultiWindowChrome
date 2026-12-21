'use strict';

// Only use the disposable "MultiWindow QA" library. This records play history.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {chromium, webkit} = require('playwright');
const origin = 'http://127.0.0.1:18097';
const file = name => fs.readFileSync(name, 'utf8');
const password = file(process.env.MW_TEST_PASSWORD_FILE).trim();
const engine = process.argv[2] || 'chromium';
const touch = engine !== 'chromium';

async function run() {
    const info = await (await fetch(origin + '/emby/System/Info/Public')).json();
    assert.equal(info.ServerName, 'MultiWindow QA');
    const browser = await (engine === 'webkit' ? webkit : chromium).launch({
        headless: true, executablePath: engine === 'webkit' ? undefined : process.env.EMBY_TEST_BROWSER
    });
    const ctx = await browser.newContext({
        locale: 'en-US', isMobile: touch, hasTouch: touch,
        viewport: touch ? {width: 390, height: 844} : {width: 1280, height: 720}
    });
    ctx.setDefaultTimeout(8500);
    const page = await ctx.newPage();
    const errors = [];
    ctx.on('weberror', error => errors.push([new URL(error.page().url()).pathname,
        error.error().message.split('?')[0], error.error().stack?.split('?')[0].slice(0, 140)]));
    const html = file(process.env.MW_TEST_INDEX || path.join(path.dirname(process.env.MW_TEST_PASSWORD_FILE), 'web-patched.html'));
    await ctx.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) return route.abort();
        if (url.pathname === '/web/index.html') return route.fulfill({contentType: 'text/html', body: html});
        return route.continue();
    });
    const btn = page.locator('.emby-mw-server-detail-button:visible');
    const launch = page.locator('#emby-mw-server-launcher:visible');
    const activate = locator => touch ? locator.tap() : locator.click();
    const send = (id, fresh = false) => page.evaluate(async ({id, fresh}) => {
        try {
            await window.EmbyMultiWindowBridge.send({client: window.ApiClient, itemId: id, newWindow: fresh});
            return 'ok';
        } catch (e) { return e.message; }
    }, {id, fresh});
    let popup;
    try {
        await page.goto(origin + '/web/index.html', {waitUntil: 'domcontentloaded'});
        await activate(page.getByText('studio', {exact: true}).first());
        await page.locator('input[type=password]:visible').fill(password);
        await page.locator('input[type=password]:visible').press('Enter');
        await page.waitForURL(/#!\/home/);
        await page.waitForFunction(() => window.ApiClient?.getCurrentUserId?.() &&
            document.body.innerText.includes('Studio 0'));
        await page.evaluate(() => { location.hash = '!/item?id=7&serverId=' + window.ApiClient.serverId(); });
        await btn.waitFor();
        assert.equal(await btn.count(), 1);
        await activate(page.locator('.mainDetailButtons .btnMainPlay:visible,.mainDetailButtons .btnResume:visible').first());
        await page.waitForFunction(() => Array.from(document.querySelectorAll('video')).some(v => !v.paused && v.readyState >= 2));
        await page.evaluate(() => { Array.from(document.querySelectorAll('video')).find(v => !v.paused).currentTime = 23; });
        await launch.waitFor();
        await page.waitForTimeout(300);
        // Emby 4.9.5 also rejects two promises without a reason on the unpatched
        // video OSD in this fixture. Allow only that baseline before the first send.
        assert.ok(errors.length <= 2);
        for (const error of errors) assert.deepEqual(error, ['/web/index.html', 'undefined', '']);
        errors.length = 0;
        [popup] = await Promise.all([ctx.waitForEvent('page'), activate(launch)]);
        await popup.waitForSelector('#grid .tile video');
        await popup.waitForFunction(() => document.querySelector('.tile video')?.currentTime >= 22);
        assert.equal(new URL(popup.url()).search, '');
        assert.equal(new URL(popup.url()).pathname, '/emby/MultiWindow/index.html');
        assert.equal(await popup.locator('#welcome').isVisible(), false);
        await page.waitForFunction(() => Array.from(document.querySelectorAll('video')).every(v => v.paused));
        await page.evaluate(() => {
            const media = document.querySelector('video');
            media.muted = true;
            return media.play();
        });
        await activate(launch);
        await page.waitForFunction(() => document.querySelector('#emby-mw-server-toast')?.textContent.includes('已在'));
        assert.equal(await page.evaluate(() => document.querySelector('video').paused), false);
        assert.equal(await popup.evaluate(() => [localStorage, sessionStorage].some(store =>
            Object.keys(store).some(k => k.startsWith('multiwindow:') && k.includes(':session:')))), false);
        console.log(engine, 'resume and original pause OK');
        await page.evaluate(() => { location.hash = '!/item?id=8&serverId=' + window.ApiClient.serverId(); });
        await btn.waitFor();
        await activate(btn);
        await popup.waitForFunction(() => document.querySelectorAll('.tile').length === 2);
        assert.equal(ctx.pages().length, 2);
        assert.match(await popup.locator('#grid').innerText(), /Studio 04/);
        assert.match(await send('8'), /已在/);
        await popup.evaluate(() => document.querySelector('.tile:last-child .pane-more').click());
        const forward = popup.locator('#paneMenu [data-action=next]');
        assert.ok(await forward.isDisabled());
        assert.equal(await send('9'), 'ok');
        assert.ok(await forward.isVisible() && await forward.isEnabled());
        await popup.keyboard.press('Escape');
        await popup.evaluate(() => document.querySelector('#newWindow').click());
        await popup.locator('#selection button').first().click();
        const draft = () => popup.locator('#selection button').evaluateAll(ns => ns.map(n => n.title));
        const saved = await draft();
        assert.equal(await send('10'), 'ok');
        await popup.waitForSelector('#selectionNotice');
        assert.deepEqual(await draft(), saved);
        await popup.click('#cancel');
        assert.equal(await popup.locator('.tile').count(), 4);
        assert.match(await send('9'), /已在/);
        assert.equal(ctx.pages().length, 2);
        const [overflow] = await Promise.all([ctx.waitForEvent('page'), send('6')]);
        await overflow.waitForSelector('.tile video');
        assert.equal(await send('7'), 'ok');
        await overflow.waitForFunction(() => document.querySelectorAll('.tile').length === 2);
        assert.equal(ctx.pages().length, 3);
        assert.equal(await popup.locator('.tile').count(), 4);
        console.log(engine, 'detail, reuse, duplicate and automatic second window OK');
        const [fresh] = await Promise.all([ctx.waitForEvent('page'), send('6', true)]);
        await fresh.waitForSelector('.tile video');
        assert.equal(ctx.pages().length, 4);
        await fresh.close();
        await overflow.close();
        await popup.evaluate(() => document.querySelector('#newWindow').click());
        await popup.locator('#preferences').click();
        await popup.locator('#logout').click();
        await popup.waitForSelector('#welcome');
        assert.ok(await page.evaluate(async () => Boolean((await window.ApiClient.getCurrentUser()).Id)));
        console.log(engine, 'new window, unlink and original account OK');
        assert.deepEqual(errors, []);
    } catch (error) {
        for (const tab of ctx.pages()) {
            console.error(await tab.evaluate(() => ({
                path: location.pathname, hash: location.hash.split('&')[0],
                hint: document.querySelector('#emby-mw-server-toast, #loginError')?.textContent,
                videos: Array.from(document.querySelectorAll('video'),
                    v => [v.currentTime, v.readyState, v.paused])
            })).catch(() => 'page closed'));
        }
        console.error(errors);
        throw error;
    } finally {
        await browser.close();
    }
}
run().catch(error => { console.error(error.message.split('?')[0].slice(0, 420)); process.exitCode = 1; });
