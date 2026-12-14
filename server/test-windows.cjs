'use strict';

// No Emby account needed. Test the real bridge in named browser windows,
// with a delayed receiver so that a burst can outpace the player's startup.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium, webkit} = require('playwright');
const base = 'http://127.0.0.1:18097';
const bridge = fs.readFileSync(path.join(process.env.MW_TEST_ASSETS || path.join(__dirname, 'web'), 'bridge.js'), 'utf8');
const home = '<button id="add">Add</button><script>' + bridge + '</script><script>(' + function () {
    window.ApiClient = {
        getCurrentUserId: () => 'user', serverId: () => 'server',
        getUrl: path => '/emby/' + path, accessToken: () => 'test-session'
    };
    window.send = (itemId, newWindow = false) => window.EmbyMultiWindowBridge.send({
        client: window.ApiClient, itemId, positionTicks: 231000000, newWindow
    }).then(() => 'ok', error => error.message);
    document.querySelector('#add').onclick = event => { window.sent = window.send(window.itemId, event.shiftKey); };
} + ')()</script>';
const receiver = '<script>(' + function () {
    window.panes = [];
    window.EmbyMultiWindowPlayer = {items: () => panes.map(Id => ({item: {Id}}))};
    window.EmbyMultiWindowReceive = async data => {
        if (data.token !== 'test-session' || data.positionTicks !== 231000000) throw new Error('bad handoff');
        if (panes.includes(data.itemId)) throw new Error('duplicate');
        if (panes.length >= 4) throw new Error('full');
        if (data.itemId) panes.push(data.itemId);
    };
    window.opener.postMessage('emby-multiwindow-ready', location.origin);
} + ')()</script>';

async function test(engine) {
    const browser = await (engine === 'webkit' ? webkit : chromium).launch({
        executablePath: engine === 'webkit' ? undefined : process.env.EMBY_TEST_BROWSER
    });
    const context = await browser.newContext({hasTouch: true});
    context.setDefaultTimeout(6000);
    const errors = [];
    context.on('weberror', e => errors.push(e.error().message));
    await context.route('**/*', async route => {
        const {origin, pathname} = new URL(route.request().url());
        if (origin !== base) return route.abort();
        if (pathname === '/web/index.html') return route.fulfill({contentType: 'text/html; charset=utf-8', body: home});
        if (pathname !== '/emby/MultiWindow/index.html') return route.fulfill({status: 404});
        await new Promise(resolve => setTimeout(resolve, 90));
        await route.fulfill({contentType: 'text/html; charset=utf-8', body: receiver});
    });
    const page = await context.newPage();
    const click = async (id, shift = false) => {
        await page.bringToFront();
        await page.evaluate(id => { window.itemId = id; }, id);
        if (shift) await page.click('#add', {modifiers: ['Shift']});
        else await page.tap('#add');
        return page.evaluate(() => window.sent);
    };
    const panes = tab => tab.evaluate(() => window.panes);
    try {
        await page.goto(base + '/web/index.html');
        for (const id of ['1', '2', '3', '4']) assert.equal(await click(id), 'ok');
        const first = context.pages()[1];
        assert.equal(await click('1'), 'duplicate');
        assert.equal(context.pages().length, 2);
        await page.evaluate(() => { window.savedOpen = window.open; window.open = () => null; });
        assert.match(await click('5'), /弹窗/);
        await page.evaluate(() => { window.open = window.savedOpen; });
        assert.deepEqual(await panes(first), ['1', '2', '3', '4']);
        for (const id of ['5', '6', '7', '8']) assert.equal(await click(id), 'ok');
        const second = context.pages()[2];
        assert.deepEqual(await panes(second), ['5', '6', '7', '8']);
        await page.reload(); // the recovering tab only has the stored window name
        assert.equal(await click('9'), 'ok');
        assert.equal(context.pages().length, 4);
        const third = context.pages()[3];
        assert.deepEqual(await panes(third), ['9']);
        assert.deepEqual(await panes(second), ['5', '6', '7', '8']);
        assert.equal(await click('10', true), 'ok');
        assert.equal(context.pages().length, 5);
        await context.pages()[4].close();
        assert.equal(await click('11'), 'ok');
        assert.deepEqual(await panes(context.pages()[4]), ['11']);
        const burst = await page.evaluate(() => Promise.all(['12','13','14','15','16'].map(id => window.send(id))));
        assert.deepEqual(burst, Array(5).fill('ok'));
        assert.equal(context.pages().length, 6);
        assert.deepEqual(await panes(context.pages()[4]), ['11','12','13','14']);
        assert.deepEqual(await panes(context.pages()[5]), ['15','16']);
        assert.equal(await page.evaluate(() => Object.values(localStorage).some(v => v.includes('test-session'))), false);
        assert.deepEqual(errors, []);
        console.log(engine, '4+4+1, duplicate, blocked popup, reload, Shift, close and burst OK');
    } finally {
        await browser.close();
    }
}
test(process.argv[2] || 'chromium').catch(err => { console.error(err); process.exitCode = 1; });
