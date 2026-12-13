'use strict';

// Standalone launch tests. All requests (including popup navigations and GM
// resources) are served locally. No Emby installation or account is needed.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.resolve(root, file), 'utf8');
const script = read(process.env.MW_TEST_USERSCRIPT || 'dist/EmbyMultiWindow.greasyfork.user.js');
const dashboard = read('server/dashboard.js');
const html = '<!doctype html><html><body><style>.emby-button {display:inline-flex}</style>' +
    read('server/dashboard.html') + '</body></html>';
const origin = 'http://127.0.0.1:19817';
const entry = origin + '/web/index.html#!/settings/multiwindowuser';
const standalone = origin + '/proxy/emby/MultiWindow/index.html';

// Same-origin tabs share localStorage here, so the real userscript heartbeat
// and activePlayer logic can reuse the first popup without a fake return ID.
const bundle = `
window.unsafeWindow = window;
window.GM_getValue = (key, fallback) => localStorage.getItem(key) === null
    ? fallback : JSON.parse(localStorage.getItem(key));
window.GM_setValue = (key, value) => localStorage.setItem(key, JSON.stringify(value));
window.GM_deleteValue = key => localStorage.removeItem(key);
window.GM_listValues = () => Object.keys(localStorage);
window.GM_addValueChangeListener = () => {};
window.GM_registerMenuCommand = () => {};
window.GM_addStyle = css => {
    const style = document.createElement('style');
    style.textContent = css;
    const add = () => document.documentElement.append(style);
    if (document.documentElement) add();
    else document.addEventListener('DOMContentLoaded', add, {once: true});
};
window.GM_xmlhttpRequest = () => { throw new Error('unexpected GM network request'); };
window.GM_getResourceText = () => ${JSON.stringify(read('hls.worker.js'))};
${script.includes('// @require') ? read('hls.js') : ''}
${script}
`;

async function check(browser, mode) {
    const context = await browser.newContext({serviceWorkers: 'block'});
    context.setDefaultTimeout(5000);
    const errors = [], visits = [];
    const installed = ['enabled', 'late', 'disabled'].includes(mode);
    const init = (mode === 'disabled'
        ? `localStorage.setItem('embyMultiWindow.userscript.settings', '{"allowedSites":[]}');\n`
        : '') + bundle;
    context.on('weberror', error => errors.push(error.error().message));
    await context.route('**/*', route => {
        const url = new URL(route.request().url());
        if (route.request().isNavigationRequest()) visits.push(url.href);
        if (url.origin === origin && url.pathname === '/web/index.html') {
            // A blocking script in the head runs before the fixture DOM, including
            // the initial navigation of window.open() popups.
            const inject = installed && (mode !== 'late' || url.searchParams.get('embyMultiWindow') === 'player');
            const head = '<head><script src="/mock-userscript.js"></script></head>';
            return route.fulfill({contentType: 'text/html; charset=utf-8', body: inject ? html.replace('<body>', head + '<body>') : html});
        }
        if (url.href === origin + '/mock-userscript.js') {
            return route.fulfill({contentType: 'application/javascript; charset=utf-8', body: init});
        }
        if (url.href === standalone) {
            return route.fulfill({contentType: 'text/html', body: '<main>Web player</main>'});
        }
        return route.abort();
    });
    try {
        const page = await context.newPage();
        await page.goto(entry);
        await page.evaluate(mode => {
            window.Emby = {importModule: async () => ({})};
            window.ApiClient = {
                getPlaybackInfo() {},
                getUrl: route => '/proxy/emby/' + route + '?api_key=mock#fragment'
            };
            if (mode === 'invalid') {
                // Chrome extension and userscript share the loaded flag.
                window.__embyMultiWindowLoaded = true;
                window.__embyMultiWindowPrepareWindow = true;
            }
            if (mode === 'throw' || mode === 'empty') {
                window.attempts = 0;
                window.__embyMultiWindowPrepareWindow = () => {
                    window.attempts++;
                    if (mode === 'throw') throw new Error('弹窗被拦截');
                };
            }
            window.define = (dependencies, factory) => {
                factory().call({getApiClient: () => window.ApiClient}, document.querySelector('.multiWindowLauncher'));
            };
        }, mode);
        await page.addScriptTag({content: dashboard});
        await page.evaluate(() => { delete window.define; });
        const launch = page.locator('.mwLaunch');
        await launch.waitFor({state: 'visible'});
        assert.equal(await page.locator('.mwWebFallback').isVisible(), ['enabled', 'throw', 'empty'].includes(mode));
        assert.equal(await page.locator('.mwAddress').inputValue(), standalone);
        if (mode === 'late') await page.addScriptTag({url: origin + '/mock-userscript.js'});
        if (mode === 'enabled' || mode === 'late') {
            await page.evaluate(() => {
                const prepare = window.__embyMultiWindowPrepareWindow;
                window.launches = [];
                window.__embyMultiWindowPrepareWindow = fresh => {
                    const id = prepare(fresh);
                    window.launches.push({fresh, id});
                    return id;
                };
            });
            const open = async modifiers => {
                const [popup] = await Promise.all([
                    context.waitForEvent('page'), launch.click({modifiers})
                ]);
                await popup.locator('#stage #grid').waitFor({state: 'attached'});
                const url = new URL(popup.url());
                assert.equal(url.pathname, '/web/index.html');
                assert.equal(url.searchParams.get('embyMultiWindow'), 'player');
                const id = url.searchParams.get('embyMultiWindowId');
                assert.ok(id);
                return id;
            };
            const first = await open([]);
            await launch.click();
            assert.equal(context.pages().length, 2, 'regular click must reuse the active player');
            const second = await open(['Shift']);
            assert.notEqual(second, first);
            assert.deepEqual(await page.evaluate(() => window.launches), [
                {fresh: false, id: first}, {fresh: false, id: first}, {fresh: true, id: second}
            ]);
            assert.equal(context.pages().length, 3);
            assert.equal(visits.length, 3, 'only dashboard and two userscript navigations expected');
            assert.ok(!visits.includes(standalone));
        } else if (mode === 'throw' || mode === 'empty') {
            await launch.click();
            const fallback = page.locator('.mwWebFallback');
            await fallback.waitFor({state: 'visible'});
            assert.equal(await fallback.evaluate(link => link.href), standalone);
            assert.equal(await page.evaluate(() => window.attempts), 1);
            assert.equal(page.url(), entry);
            assert.equal(context.pages().length, 1, 'never auto-open a second player on failure');
            assert.equal(visits.length, 1);
            await fallback.click();
            await page.waitForURL(standalone);
            assert.equal(context.pages().length, 1, 'manual fallback must use the same tab');
        } else {
            assert.equal(await launch.evaluate(link => link.href), standalone);
            assert.ok(await page.locator('.mwWebFallback').isHidden());
            const [popup] = await Promise.all([context.waitForEvent('page'), launch.click()]);
            await popup.waitForURL(standalone);
            assert.equal(visits.length, 2);
        }
        assert.deepEqual(errors, []);
        console.log('Dashboard launch:', mode, 'OK');
    } finally {
        await context.close();
    }
}

(async () => {
    const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
    const browser = await chromium.launch({
        headless: true, executablePath: process.env.EMBY_TEST_BROWSER || (fs.existsSync(chrome) ? chrome : undefined)
    });
    try {
        for (const mode of ['none', 'invalid', 'disabled', 'enabled', 'late', 'throw', 'empty']) {
            await check(browser, mode);
        }
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
