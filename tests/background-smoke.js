'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('node:assert/strict');

const sessionData = {};
const syncData = {};
const windows = new Map();
const listeners = {};
let nextWindowId = 100;
let injectedScripts = 0;

function storageArea(data) {
    return {
        async get(query) {
            if (query === null) {
                return Object.assign({}, data);
            }
            if (typeof query === 'string') {
                return {[query]: data[query]};
            }
            const result = {};
            Object.keys(query || {}).forEach(key => {
                result[key] = Object.prototype.hasOwnProperty.call(data, key) ?
                    data[key] : query[key];
            });
            return result;
        },
        async set(values) {
            Object.assign(data, values);
        },
        async remove(keys) {
            (Array.isArray(keys) ? keys : [keys]).forEach(key => delete data[key]);
        }
    };
}

const chrome = {
    runtime: {
        getURL(file) {
            return `chrome-extension://test/${file}`;
        },
        sendMessage() {
            return Promise.resolve();
        },
        onMessage: {
            addListener(listener) {
                listeners.message = listener;
            }
        }
    },
    storage: {
        session: storageArea(sessionData),
        sync: storageArea(syncData)
    },
    scripting: {
        async insertCSS() {},
        async executeScript() {
            injectedScripts += 1;
        }
    },
    windows: {
        WINDOW_ID_NONE: -1,
        async create(options) {
            const result = Object.assign({id: nextWindowId++}, options);
            windows.set(result.id, result);
            return result;
        },
        async get(id) {
            if (!windows.has(id)) {
                throw new Error('window not found');
            }
            return windows.get(id);
        },
        async update(id, changes) {
            Object.assign(windows.get(id), changes);
            return windows.get(id);
        },
        onFocusChanged: {
            addListener(listener) {
                listeners.focus = listener;
            }
        },
        onBoundsChanged: {
            addListener(listener) {
                listeners.bounds = listener;
            }
        },
        onRemoved: {
            addListener(listener) {
                listeners.removed = listener;
            }
        }
    }
};

const source = fs.readFileSync(path.resolve(__dirname, '..', 'background.js'), 'utf8');
vm.runInNewContext(source, {
    chrome,
    setTimeout, clearTimeout,
    fetch: async () => ({ok: true}),
    Promise,
    Number,
    Array,
    Object,
    Set,
    URL,
    console
});

function send(message, sender) {
    return new Promise((resolve, reject) => {
        const keepChannel = listeners.message(message, sender || {}, response => {
            if (response && response.ok) {
                resolve(response);
            } else {
                reject(new Error(response && response.error || 'message failed'));
            }
        });
        if (!keepChannel) {
            reject(new Error('message channel was not kept open'));
        }
    });
}

(async function () {
    const localInit = await send({
        type: 'EMBY_MULTIWINDOW_INIT',
        url: 'http://localhost:8096/web/index.html'
    }, {tab: {id: 9}});
    if (!localInit.enabled || injectedScripts !== 1) {
        throw new Error('default localhost site was not injected');
    }
    const blockedInit = await send({
        type: 'EMBY_MULTIWINDOW_INIT',
        url: 'http://192.168.8.8:8096/web/index.html'
    }, {tab: {id: 10}});
    if (blockedInit.enabled || injectedScripts !== 1) {
        throw new Error('unconfigured site was injected');
    }
    syncData.allowedSites = ['http://192.168.8.8:8096'];
    const customInit = await send({
        type: 'EMBY_MULTIWINDOW_INIT',
        url: 'http://192.168.8.8:8096/web/index.html'
    }, {tab: {id: 10}});
    if (!customInit.enabled || injectedScripts !== 2) {
        throw new Error('custom site was not injected');
    }
    await send({
        type: 'EMBY_MULTIWINDOW_ADD',
        payload: {requestId: 'first'}
    });
    const firstEnvelope = sessionData['embyMultiWindow.pending.first'];
    if (!firstEnvelope || firstEnvelope.targetWindowId !== 100) {
        throw new Error('first video was not routed to the first window');
    }

    const second = await send({type: 'EMBY_MULTIWINDOW_NEW_PLAYER'});
    if (second.windowId !== 101) {
        throw new Error('second player window was not created');
    }
    await send({
        type: 'EMBY_MULTIWINDOW_ADD',
        payload: {requestId: 'second'}
    });
    const secondEnvelope = sessionData['embyMultiWindow.pending.second'];
    if (!secondEnvelope || secondEnvelope.targetWindowId !== 101) {
        throw new Error('video was not routed to the newest window');
    }

    await listeners.focus(100);
    await send({
        type: 'EMBY_MULTIWINDOW_ADD',
        payload: {requestId: 'refocused'}
    });
    const refocused = sessionData['embyMultiWindow.pending.refocused'];
    if (!refocused || refocused.targetWindowId !== 100) {
        throw new Error('video was not routed to the last focused player window');
    }
    await send({
        type: 'EMBY_MULTIWINDOW_ADD',
        payload: {requestId: 'forced-new', openInNewWindow: true}
    });
    const forcedNew = sessionData['embyMultiWindow.pending.forced-new'];
    if (!forcedNew || forcedNew.targetWindowId !== 102) {
        throw new Error('Shift-add did not create and target a new player window');
    }
    const join = requestId => send({type: 'EMBY_MULTIWINDOW_ADD', payload: {requestId, confirmJoin: true}});
    const reply = (requestId, windowId, ok) => send({
        type: 'EMBY_MULTIWINDOW_JOIN_RESULT', requestId, ok, error: ok ? undefined : 'full'
    }, {tab: {windowId}, url: chrome.runtime.getURL('player.html')});
    let accepted = false;
    const result = join('playing').then(() => { accepted = true; });
    await new Promise(resolve => setImmediate(resolve));
    await reply('playing', 101, true);
    assert.equal(accepted, false, 'Another window cannot confirm this handoff');
    await reply('playing', 102, true);
    await result;
    assert.equal(accepted, true);
    const full = assert.rejects(join('duplicate'), /full/);
    await new Promise(resolve => setImmediate(resolve));
    await reply('duplicate', 102, false);
    await full;
    const closed = assert.rejects(join('closed'), /已关闭/);
    await new Promise(resolve => setImmediate(resolve));
    await listeners.removed(102);
    await closed;
    assert.ok(!sessionData['embyMultiWindow.pending.closed']);
    const route = id => send({type: 'EMBY_MULTIWINDOW_ADD', payload: {
        requestId: 'burst-' + id, item: {Id: id}, endpoints: {reportStart: 'http://localhost:8096/emby/Sessions/Playing'}
    }});
    // Count the queued request once even when it already has a mounted pane.
    sessionData['embyMultiWindow.panes.101'] = ['second', 'x', 'y', 'z'].map((requestId, i) =>
        ({requestId, itemId: String(i + 1), origin: 'http://localhost:8096'}));
    await route('2');
    assert.equal(sessionData['embyMultiWindow.pending.burst-2'].targetWindowId, 101);
    await Promise.all(['5','6','7','8','9'].map(route));
    assert.deepEqual(['5','6','7','8','9'].map(id => sessionData['embyMultiWindow.pending.burst-' + id].targetWindowId),
        [103,103,103,103,104]);
    assert.equal(sessionData['embyMultiWindow.pending.burst-5'].payload.extraWindow, true);
    await listeners.removed(101);
    assert.ok(!sessionData['embyMultiWindow.panes.101']);
    console.log('Multi-window background smoke test: OK');
})();
