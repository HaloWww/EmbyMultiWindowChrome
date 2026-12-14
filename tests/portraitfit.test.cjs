const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

class Events {
    constructor() { this.listeners = new Map(); }
    addEventListener(type, fn, options) {
        const entries = this.listeners.get(type) || [];
        entries.push({ fn, options }); this.listeners.set(type, entries);
    }
    removeEventListener(type, fn) { this.listeners.set(type, (this.listeners.get(type) || []).filter(x => x.fn !== fn)); }
    dispatch(type, values = {}) {
        const event = { type, target: this, button: 0, pointerId: 1, prevented: false, stopped: false, immediateStopped: false,
            preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; },
            stopImmediatePropagation() { this.stopped = this.immediateStopped = true; }, ...values };
        for (const entry of [...(this.listeners.get(type) || [])]) { entry.fn(event); if (event.immediateStopped) break; }
        return event;
    }
    listenerCount() { return [...this.listeners.values()].reduce((count, value) => count + value.length, 0); }
}

class Style {
    constructor() { this.values = new Map(); }
    setProperty(name, value, priority = '') {
        if (value === '') this.values.delete(name); else this.values.set(name, [value, priority]);
    }
    getPropertyValue(name) { return (this.values.get(name) || [''])[0]; }
    getPropertyPriority(name) { return (this.values.get(name) || ['', ''])[1]; }
    removeProperty(name) { this.values.delete(name); }
}

class Element extends Events {
    constructor(doc, tag) {
        super(); this.ownerDocument = doc; this.tagName = tag.toUpperCase(); this.nodeType = 1;
        this.children = []; this.parentElement = null; this.attributes = new Map(); this.style = new Style();
        this.className = ''; this.textContent = ''; this.hidden = false; this.rect = { left: 0, top: 0, width: 900, height: 1600 };
        this.classList = {
            contains: name => this.className.split(/\s+/).includes(name),
            toggle: (name, enabled) => {
                const names = new Set(this.className.split(/\s+/).filter(Boolean));
                enabled ? names.add(name) : names.delete(name); this.className = [...names].join(' ');
            }
        };
    }
    setAttribute(name, value) { this.attributes.set(name, String(value)); }
    getAttribute(name) { return this.attributes.get(name) ?? null; }
    appendChild(node) { node.remove(); node.parentElement = this; this.children.push(node); return node; }
    remove() {
        if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(x => x !== this);
        this.parentElement = null;
    }
    contains(other) { return this === other || this.children.some(child => child.contains?.(other)); }
    get isConnected() { return !!this.ownerDocument.documentElement?.contains(this); }
    getClientRects() { return this.isConnected && !this.hidden ? [this.getBoundingClientRect()] : []; }
    get clientWidth() { return this._clientWidth == null ? this.rect.width : this._clientWidth; }
    set clientWidth(value) { this._clientWidth = value; }
    get clientHeight() { return this._clientHeight == null ? this.rect.height : this._clientHeight; }
    set clientHeight(value) { this._clientHeight = value; }
    getBoundingClientRect() {
        let rect = { ...this.rect };
        if (this.simulateTransform) {
            const scale = Number((this.style.getPropertyValue('transform').match(/scale\(([^)]+)\)/) || [0, 1])[1]);
            const origin = this.style.getPropertyValue('transform-origin').split(' ').map(Number.parseFloat);
            rect.left += (1 - scale) * rect.width * (Number.isFinite(origin[0]) ? origin[0] : 50) / 100;
            rect.top += (1 - scale) * rect.height * (Number.isFinite(origin[1]) ? origin[1] : 50) / 100;
            rect.width *= scale; rect.height *= scale;
        }
        return { ...rect, right: rect.left + rect.width, bottom: rect.top + rect.height };
    }
    matches(selector) {
        selector = selector.trim();
        if (selector[0] === '#') return this.id === selector.slice(1);
        if (selector[0] === '.') return this.classList.contains(selector.slice(1));
        if (selector[0] === '[') {
            const match = selector.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
            return !!match && this.attributes.has(match[1]) && (match[2] == null || this.getAttribute(match[1]) === match[2]);
        }
        return this.tagName.toLowerCase() === selector.toLowerCase();
    }
    closest(selector) {
        for (let node = this; node; node = node.parentElement) if (selector.split(',').some(part => node.matches(part))) return node;
        return null;
    }
    querySelectorAll(selector) {
        return this.children.flatMap(child => child.nodeType === 1
            ? [...(selector.split(',').some(part => child.matches(part)) ? [child] : []), ...child.querySelectorAll(selector)] : []);
    }
    setPointerCapture(id) { this.pointerCaptured = id; }
    releasePointerCapture() { this.pointerCaptured = null; }
}

class Doc extends Events {
    constructor(sharedStorage = new Map()) {
        super(); this.frames = []; this.observers = []; this.resizes = []; this.storage = sharedStorage;
        const doc = this;
        this.defaultView = Object.assign(new Events(), {
            innerWidth: 900, innerHeight: 1600,
            localStorage: { getItem: key => sharedStorage.get(key) || null, setItem: (key, value) => sharedStorage.set(key, value) },
            getComputedStyle: node => ({ getPropertyValue: name => node.style.getPropertyValue(name) || (node.computedStyle || {})[name] || '' }),
            requestAnimationFrame: callback => { this.frames.push(callback); return this.frames.length; },
            cancelAnimationFrame: () => {},
            MutationObserver: class {
                constructor(callback) { this.callback = callback; doc.observers.push(this); }
                observe(target) { this.target = target; }
                disconnect() { this.disconnected = true; }
            },
            ResizeObserver: class {
                constructor(callback) { this.callback = callback; this.targets = []; doc.resizes.push(this); }
                observe(target) { this.targets.push(target); }
                disconnect() { this.disconnected = true; }
            }
        });
        this.newRoot();
    }
    newRoot() {
        this.documentElement = new Element(this, 'html'); this.head = new Element(this, 'head'); this.body = new Element(this, 'body');
        this.documentElement.appendChild(this.head); this.documentElement.appendChild(this.body);
    }
    createElement(tag) { return new Element(this, tag); }
    createTextNode(value) { const node = new Element(this, '#text'); node.nodeType = 3; node.textContent = value; return node; }
    getElementById(id) { return this.all().find(node => node.id === id) || null; }
    all(node = this.documentElement) { return node.children.flatMap(child => [child, ...this.all(child)]); }
    querySelectorAll(selector) { return this.documentElement.querySelectorAll(selector); }
    flush() { const callbacks = this.frames.splice(0); callbacks.forEach(callback => callback()); }
}

function addVideo(doc, className = 'htmlVideoPlayerContainer') {
    const host = doc.createElement('div'); host.className = className; doc.body.appendChild(host);
    const video = doc.createElement('video'); video.videoWidth = 1920; video.videoHeight = 1080;
    video.setAttribute('src', 'source.mp4'); video.currentSrc = 'source.mp4'; video.ended = false;
    video.style.setProperty('object-fit', 'contain', 'important');
    video.style.setProperty('object-position', '34% 20%');
    video.style.setProperty('cursor', 'crosshair'); video.style.setProperty('touch-action', 'pan-y');
    host.appendChild(video); return { host, video };
}

function harness(options = {}) {
    const doc = new Doc(); const pair = addVideo(doc); const win = doc.defaultView;
    if (options.preferences) doc.storage.set('embyPortraitFit.v1', JSON.stringify(options.preferences));
    if (options.setup) options.setup(pair.video, pair.host, doc);
    win.window = win; win.document = doc;
    const context = vm.createContext({ window: win, document: doc, console, WeakMap, JSON, isFinite });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../portraitfit.js'), 'utf8'), context);
    return { doc, win, api: win.EmbyPortraitFit, context, ...pair };
}

function findButton(doc, label) { return doc.querySelectorAll('button').find(button => button.textContent === label); }

test('cover geometry exposes the correct left, center and right crops for a rotated 16:9 screen', () => {
    const { api } = harness();
    const left = api.geometry(1920, 1080, 1080, 1920, 0);
    const center = api.geometry(1920, 1080, 1080, 1920, 50);
    const right = api.geometry(1920, 1080, 1080, 1920, 100);
    assert.equal(left.eligible, true);
    assert.equal(left.sourceLeft, 0);
    assert.equal(left.sourceWidth, 607.5);
    assert.equal(center.sourceLeft, 656.25);
    assert.equal(right.sourceLeft, 1312.5);
    assert.equal(api.geometry(1920, 1080, 1920, 1080, 50).eligible, true);
    assert.equal(api.geometry(1080, 1920, 1080, 1920, 50).eligible, true);
    assert.equal(api.geometry(1920, 1080, 0, 0, 50).eligible, false);
});

test('default explicitly fits complete video and cover works on both portrait and landscape screens', () => {
    const { api, doc, win, video, host } = harness();
    assert.equal(api.getState(video).mode, 'contain');
    assert.equal(video.style.getPropertyValue('object-position'), '50% 50%');
    api.set(video, { mode: 'cover', x: 25 });
    assert.equal(video.style.getPropertyValue('object-fit'), 'cover');
    assert.equal(video.style.getPropertyValue('object-position'), '25% 50%');
    host.rect = video.rect = { left: 0, top: 0, width: 1600, height: 900 };
    win.dispatch('resize'); doc.flush();
    assert.equal(api.getState(video).applied, true);
    assert.equal(video.style.getPropertyValue('object-fit'), 'cover');
    assert.equal(video.style.getPropertyPriority('object-fit'), 'important');
    assert.equal(video.style.getPropertyValue('object-position'), '50% 50%');
    host.rect = video.rect = { left: 0, top: 0, width: 900, height: 1600 };
    win.dispatch('resize'); doc.flush();
    assert.equal(api.getState(video).applied, true);
    assert.equal(video.style.getPropertyValue('object-position'), '25% 50%');
});

test('multiple videos retain independent positions while future videos use saved browser preferences', () => {
    const { api, doc, video } = harness();
    const second = addVideo(doc, 'tile').video; api.attach(doc);
    api.set(video, { mode: 'cover', x: 0 });
    assert.equal(api.getState(second).mode, 'contain');
    api.set(second, { mode: 'cover', x: 100 });
    assert.equal(api.getState(video).x, 0);
    assert.equal(api.getState(second).x, 100);
    const third = addVideo(doc, 'tile').video; api.attach(doc);
    assert.equal(api.getState(third).mode, 'cover');
    assert.equal(api.getState(third).x, 100);
});

test('drag mode translates screen movement to crop coordinates without consuming player control clicks', () => {
    const { api, doc, video } = harness();
    api.set(video, { mode: 'cover', x: 50 });
    findButton(doc, '画面缩放').dispatch('click');
    findButton(doc, '拖动选择画面').dispatch('click');
    assert.equal(api.getState(video).editing, true);
    const control = findButton(doc, '完成画面选择');
    assert.equal(doc.dispatch('pointerdown', { target: control, clientX: 450, clientY: 800 }).prevented, false);
    assert.equal(doc.dispatch('pointerdown', { target: video, clientX: 450, clientY: 800 }).prevented, true);
    const overflow = api.geometry(1920, 1080, 900, 1600, 50).overflow;
    doc.dispatch('pointermove', { target: video, clientX: 550, clientY: 800 });
    assert.ok(Math.abs(api.getState(video).x - (50 - 100 / overflow * 100)) < .0001);
    doc.dispatch('pointerup', { target: video });
    assert.equal(video.pointerCaptured, null);
    assert.equal(doc.dispatch('click', { target: video, clientX: 550, clientY: 800 }).prevented, true);
    assert.equal(doc.dispatch('click', { target: control, clientX: 550, clientY: 800 }).prevented, false);
    doc.dispatch('keydown', { key: 'Escape' });
    assert.equal(api.getState(video).editing, false);
    assert.equal(video.style.getPropertyValue('cursor'), 'crosshair');
    assert.equal(video.style.getPropertyValue('touch-action'), 'pan-y');
});

test('ended and emptied restore the player; replay reapplies the requested fill without editing residue', () => {
    const { api, doc, video } = harness();
    api.set(video, { mode: 'cover', x: 80 });
    findButton(doc, '画面缩放').dispatch('click'); findButton(doc, '拖动选择画面').dispatch('click');
    video.dispatch('ended');
    assert.equal(api.getState(video).applied, false);
    assert.equal(api.getState(video).editing, false);
    assert.equal(video.style.getPropertyValue('object-position'), '34% 20%');
    video.dispatch('play'); assert.equal(api.getState(video).applied, true);
    video.dispatch('emptied'); assert.equal(api.getState(video).applied, false);
    video.setAttribute('src', 'next.mp4'); video.currentSrc = 'next.mp4';
    video.dispatch('loadedmetadata');
    assert.equal(api.getState(video).applied, true);
    assert.equal(api.getState(video).editing, false);
    assert.equal(doc.querySelectorAll('.embyPortraitFitTools').length, 1);
});

test('attach is idempotent and removing a video releases its listeners and resize observer', () => {
    const { api, doc, win, video, host } = harness();
    const count = win.listenerCount() + doc.listenerCount() + video.listenerCount();
    const handle = api.attach(doc); assert.equal(api.attach(doc), handle);
    assert.equal(win.listenerCount() + doc.listenerCount() + video.listenerCount(), count);
    assert.equal(doc.querySelectorAll('.embyPortraitFitTools').length, 1);
    api.set(video, { mode: 'cover' }); host.remove(); handle.refresh();
    assert.equal(api.getState(video), null); assert.equal(video.listenerCount(), 0);
    assert.equal(doc.resizes[0].disconnected, true);
    assert.equal(video.style.getPropertyValue('object-fit'), 'contain');
});

test('detaching restores all overridden sizing and priorities and removes every document listener', () => {
    const { api, doc, win, video, host } = harness({ setup(video) {
        video.rect.height = 506; video.style.setProperty('width', '900px'); video.style.setProperty('height', '506px', 'important');
    } });
    api.set(video, { mode: 'cover' });
    assert.equal(video.style.getPropertyValue('width'), '100%');
    api.detach(doc);
    assert.equal(video.style.getPropertyValue('width'), '900px');
    assert.equal(video.style.getPropertyValue('height'), '506px');
    assert.equal(video.style.getPropertyPriority('height'), 'important');
    assert.equal(video.style.getPropertyValue('object-fit'), 'contain');
    assert.equal(win.listenerCount(), 0); assert.equal(doc.listenerCount(), 0); assert.equal(video.listenerCount(), 0);
    assert.equal(doc.getElementById('embyPortraitFitStyle'), null);
    assert.equal(doc.querySelectorAll('.embyPortraitFitTools').length, 0);
});

test('a root replacement used by Tampermonkey gets fresh style and video bindings on the same Document', () => {
    const { api, doc, video } = harness();
    assert.equal(doc.observers[0].target, doc);
    const handle = api.attach(doc); doc.newRoot();
    const replacement = addVideo(doc, 'tile').video;
    handle.refresh();
    assert.equal(api.getState(video), null); assert.equal(video.listenerCount(), 0);
    assert.ok(api.getState(replacement));
    assert.ok(doc.getElementById('embyPortraitFitStyle'));
    assert.equal(doc.querySelectorAll('.embyPortraitFitTools').length, 1);
});

test('fullscreen relocates controls within its root; native video fullscreen hides unavailable HTML tools', () => {
    const { api, doc, host, video } = harness();
    api.set(video, { mode: 'cover' });
    doc.fullscreenElement = host; doc.dispatch('fullscreenchange'); doc.flush();
    const ui = doc.querySelectorAll('.embyPortraitFitTools')[0];
    assert.equal(ui.parentElement, host);
    doc.fullscreenElement = video; doc.dispatch('fullscreenchange'); doc.flush();
    assert.equal(ui.hidden, true);
    doc.fullscreenElement = null; doc.dispatch('fullscreenchange'); doc.flush();
    assert.equal(ui.parentElement, doc.body); assert.equal(ui.hidden, false);
    api.set(video, { mode: 'contain' }); assert.equal(video.style.getPropertyValue('object-fit'), 'contain');
});

test('same-origin frame bindings are detached when the frame is removed', () => {
    const { api, doc } = harness();
    const frame = doc.createElement('iframe'); const child = new Doc(doc.storage); const video = addVideo(child, 'tile').video;
    frame.contentDocument = child; doc.body.appendChild(frame); api.attach(doc);
    assert.ok(api.getState(video)); assert.ok(child.listenerCount());
    frame.remove(); api.attach(doc);
    assert.equal(api.getState(video), null); assert.equal(child.listenerCount(), 0); assert.equal(video.listenerCount(), 0);
});

test('native video fullscreen uses its own dimensions instead of a stale portrait parent', () => {
    const { api, doc, host, video } = harness();
    api.set(video, { mode: 'cover' }); assert.equal(api.getState(video).applied, true);
    assert.equal(host.rect.width, 900); assert.equal(host.rect.height, 1600);
    video.rect = { left: 0, top: 0, width: 1920, height: 1080 };
    doc.fullscreenElement = video; doc.dispatch('fullscreenchange'); doc.flush();
    assert.equal(api.getState(video).eligible, true);
    assert.equal(api.getState(video).applied, true);
    assert.equal(video.style.getPropertyValue('object-fit'), 'cover');
    const sliders = doc.querySelectorAll('input');
    assert.equal(sliders.find(input => input.getAttribute('aria-label') === '裁切水平位置').disabled, true);
    assert.equal(sliders.find(input => input.getAttribute('aria-label') === '裁切垂直位置').disabled, true);
});

test('an open Emby panel stays outside the auto-hidden OSD and returns to its toolbar when closed', () => {
    const { api, doc, video } = harness();
    const osd = doc.createElement('div'); const toolbar = doc.createElement('div');
    toolbar.className = 'videoOsdBottom-buttons-topright'; osd.appendChild(toolbar); doc.body.appendChild(osd);
    api.attach(doc);
    const tools = doc.querySelectorAll('.embyPortraitFitTools')[0];
    assert.equal(tools.parentElement, toolbar);
    findButton(doc, '画面缩放').dispatch('click');
    assert.equal(tools.parentElement, doc.body);
    osd.hidden = true; api.attach(doc);
    assert.equal(tools.parentElement, doc.body); assert.equal(tools.hidden, false);
    doc.dispatch('keydown', { key: 'Escape' });
    assert.equal(tools.parentElement, toolbar);
    assert.equal(api.getState(video).editing, false);
});

test('closing a same-origin popup detaches it while bfcache pagehide preserves bindings', () => {
    const { api, doc, win, video } = harness();
    api.set(video, { mode: 'cover' }); win.dispatch('pagehide', { persisted: true });
    assert.ok(api.getState(video));
    win.dispatch('pagehide', { persisted: false });
    assert.equal(api.getState(video), null); assert.equal(win.listenerCount(), 0); assert.equal(doc.listenerCount(), 0);
    assert.equal(video.style.getPropertyValue('object-fit'), 'contain');
});

function slider(doc, label) { return doc.querySelectorAll('input').find(input => input.getAttribute('aria-label') === label); }

test('contain and cover geometry supports every video/screen ratio with bounded two-axis crops', () => {
    const { api } = harness();
    for (const media of [[1920, 1080], [1080, 1920], [1000, 1000]]) {
        for (const viewport of [[1600, 900], [900, 1600], [800, 800]]) {
            for (const mode of ['contain', 'cover']) {
                for (const zoom of [1, 2, 5]) {
                    for (const position of [0, 50, 100]) {
                        const shape = api.geometry(...media, ...viewport, position, position, zoom, mode);
                        assert.equal(shape.eligible, true);
                        assert.ok(shape.sourceLeft >= 0 && shape.sourceTop >= 0);
                        assert.ok(shape.sourceLeft + shape.sourceWidth <= media[0] + .001);
                        assert.ok(shape.sourceTop + shape.sourceHeight <= media[1] + .001);
                        if (zoom === 1 && mode === 'contain') {
                            assert.equal(shape.overflowX, 0); assert.equal(shape.overflowY, 0);
                            assert.ok(Math.abs(shape.sourceWidth - media[0]) < .001);
                            assert.ok(Math.abs(shape.sourceHeight - media[1]) < .001);
                        }
                    }
                }
            }
        }
    }
});

test('each position slider is enabled only when that axis actually overflows', () => {
    const { api, doc, video } = harness();
    api.set(video, { mode: 'contain', zoom: 1 });
    assert.equal(slider(doc, '裁切水平位置').disabled, true);
    assert.equal(slider(doc, '裁切垂直位置').disabled, true);
    api.set(video, { zoom: 2 });
    assert.equal(slider(doc, '裁切水平位置').disabled, false);
    assert.equal(slider(doc, '裁切垂直位置').disabled, true);
    api.set(video, { zoom: 4 });
    assert.equal(slider(doc, '裁切垂直位置').disabled, false);
    const scale = slider(doc, '缩放倍率'); scale.value = '250'; scale.dispatch('input');
    assert.equal(api.getState(video).zoom, 2.5);
});

test('zoom and positions clamp to bounds and legacy cover preferences migrate without changing the old crop', () => {
    const { api, doc, video } = harness({ preferences: { mode: 'cover', x: 100 } });
    assert.equal(api.getState(video).mode, 'cover'); assert.equal(api.getState(video).zoom, 1);
    assert.equal(api.getState(video).x, 100); assert.equal(api.getState(video).y, 50);
    api.set(video, { zoom: 20, x: -30, y: 200 });
    assert.equal(api.getState(video).zoom, 5); assert.equal(api.getState(video).x, 0); assert.equal(api.getState(video).y, 100);
    api.set(video, { zoom: 0 }); assert.equal(api.getState(video).zoom, 1);
    api.set(video, { zoom: 'bad', x: NaN, y: Infinity });
    assert.equal(api.getState(video).zoom, 1); assert.equal(api.getState(video).x, 50); assert.equal(api.getState(video).y, 50);
    const saved = JSON.parse(doc.storage.get('embyPortraitFit.v1'));
    assert.deepEqual(saved, { mode: 'cover', x: 50, y: 50, zoom: 1 });
});

test('two-axis dragging pans only the content overflow and clamps both edges', () => {
    const { api, doc, video } = harness({ setup(video, host) {
        video.videoWidth = video.videoHeight = 1000;
        video.rect = host.rect = { left: 0, top: 0, width: 800, height: 800 };
    } });
    api.set(video, { mode: 'contain', zoom: 2, x: 50, y: 50 });
    findButton(doc, '画面缩放').dispatch('click'); findButton(doc, '拖动选择画面').dispatch('click');
    doc.dispatch('pointerdown', { target: video, clientX: 400, clientY: 400 });
    doc.dispatch('pointermove', { target: video, clientX: 480, clientY: 240 });
    assert.equal(api.getState(video).x, 40); assert.equal(api.getState(video).y, 70);
    doc.dispatch('pointermove', { target: video, clientX: 3000, clientY: -3000 });
    assert.equal(api.getState(video).x, 0); assert.equal(api.getState(video).y, 100);
    assert.equal(doc.dispatch('dblclick', { target: video, clientX: 300, clientY: 400 }).prevented, true);
    doc.dispatch('pointerup', { target: video });
    findButton(doc, '完成画面选择').dispatch('click');
    assert.equal(doc.dispatch('dblclick', { target: video, clientX: 300, clientY: 400 }).prevented, false);
});

test('a scaled video cannot capture drag events inside a different tile', () => {
    const { api, doc, video, host } = harness({ setup(video, host) {
        host.className = 'tile'; host.rect = video.rect = { left: 0, top: 0, width: 500, height: 500 };
    } });
    const second = addVideo(doc, 'tile'); second.host.rect = second.video.rect = { left: 500, top: 0, width: 500, height: 500 };
    api.attach(doc); api.set(video, { zoom: 5 });
    findButton(doc, '画面缩放').dispatch('click'); findButton(doc, '拖动选择画面').dispatch('click');
    video.simulateTransform = true;
    assert.ok(video.getBoundingClientRect().right > 500);
    const event = doc.dispatch('pointerdown', { target: second.video, clientX: 600, clientY: 250 });
    assert.equal(event.prevented, false); assert.equal(video.pointerCaptured, undefined);
});

test('resizing a transformed player uses stable layout dimensions and content origin', () => {
    const { api, doc, video, host } = harness(); video.simulateTransform = true;
    api.set(video, { mode: 'contain', zoom: 4, x: 20, y: 80 });
    const handle = api.attach(doc); const first = video.style.getPropertyValue('transform-origin');
    for (let i = 0; i < 10; i++) handle.refresh();
    assert.equal(api.getState(video).zoom, 4);
    assert.equal(video.style.getPropertyValue('transform'), 'scale(4)');
    assert.equal(video.style.getPropertyValue('transform-origin'), first);
    host.rect = video.rect = { left: 0, top: 0, width: 1600, height: 900 };
    handle.refresh();
    assert.equal(video.style.getPropertyValue('transform-origin'), '20% 80%');
    assert.equal(api.getState(video).zoom, 4);
});

test('viewport measurement excludes a tile border and does not invent an overflow at 100 percent', () => {
    const { api, doc, video } = harness({ setup(video, host) {
        host.rect = { left: 0, top: 0, width: 642, height: 362 };
        host.clientWidth = 640; host.clientHeight = 360; host.clientLeft = host.clientTop = 1;
        video.rect = { left: 1, top: 1, width: 640, height: 360 };
    } });
    api.set(video, { mode: 'cover', zoom: 1 });
    assert.equal(slider(doc, '裁切水平位置').disabled, true);
    assert.equal(slider(doc, '裁切垂直位置').disabled, true);
});

test('reset releases clipping and restores transforms while detach restores every original inline property', () => {
    const { api, doc, video, host } = harness({ setup(video, host) {
        video.style.setProperty('transform', 'translate(-50%, -50%)', 'important');
        video.style.setProperty('transform-origin', '25% 35%');
        host.style.setProperty('overflow', 'visible'); host.style.setProperty('touch-action', 'pan-y');
    } });
    api.set(video, { mode: 'cover', zoom: 3, x: 10, y: 90 });
    assert.equal(host.style.getPropertyValue('overflow'), 'hidden');
    assert.equal(host.style.getPropertyPriority('overflow'), 'important');
    assert.ok(video.style.getPropertyValue('transform').includes('translate(-50%, -50%) scale(3)'));
    findButton(doc, '重置画面').dispatch('click');
    const state = api.getState(video);
    assert.equal(state.mode, 'contain'); assert.equal(state.zoom, 1); assert.equal(state.x, 50); assert.equal(state.y, 50);
    assert.equal(host.style.getPropertyValue('overflow'), 'visible');
    assert.equal(video.style.getPropertyValue('transform'), 'translate(-50%, -50%)');
    assert.equal(video.style.getPropertyPriority('transform'), 'important');
    assert.equal(video.style.getPropertyValue('transform-origin'), '25% 35%');
    api.detach(doc);
    assert.equal(video.style.getPropertyValue('object-position'), '34% 20%');
    assert.equal(host.style.getPropertyValue('touch-action'), 'pan-y');
    assert.equal(host.style.getPropertyPriority('touch-action'), '');
});

test('stylesheet centering transform is recomputed after resize and is not accumulated', () => {
    const { api, doc, video, host } = harness({ setup(video, host, doc) {
        doc.defaultView.getComputedStyle = node => ({ getPropertyValue(name) {
            if (name === 'transform' && node === video) return node.style.getPropertyValue(name) || `matrix(1,0,0,1,${-video.clientWidth / 2},${-video.clientHeight / 2})`;
            return node.style.getPropertyValue(name);
        } });
    } });
    api.set(video, { zoom: 2 });
    assert.equal(video.style.getPropertyValue('transform'), 'matrix(1,0,0,1,-450,-800) scale(2)');
    host.rect = video.rect = { left: 0, top: 0, width: 1600, height: 900 };
    api.attach(doc);
    assert.equal(video.style.getPropertyValue('transform'), 'matrix(1,0,0,1,-800,-450) scale(2)');
    api.attach(doc); assert.equal(video.style.getPropertyValue('transform'), 'matrix(1,0,0,1,-800,-450) scale(2)');
    api.detach(doc); assert.equal(video.style.getPropertyValue('transform'), '');
});

test('shared viewport retains clipping until its final zoomed video is reset and preserves touch priority', () => {
    const { api, doc, video, host } = harness({ setup(video, host) {
        host.style.setProperty('overflow', 'visible'); host.style.setProperty('touch-action', 'pan-y');
    } });
    const second = addVideo(doc).video; host.appendChild(second); api.attach(doc);
    api.set(video, { zoom: 2 }); api.set(second, { zoom: 3 });
    api.set(video, { zoom: 1 });
    assert.equal(host.style.getPropertyValue('overflow'), 'hidden');
    assert.equal(host.style.getPropertyValue('touch-action'), 'pan-y');
    assert.equal(host.style.getPropertyPriority('touch-action'), '');
    api.set(second, { zoom: 1 });
    assert.equal(host.style.getPropertyValue('overflow'), 'visible');
});

test('loading version 2.2 replaces the previous API once; loading the same version again is idempotent', () => {
    const doc = new Doc(); const pair = addVideo(doc); const win = doc.defaultView;
    let removed = 0, oldAttach = 0;
    win.EmbyPortraitFit = { version: '2.0.0', attach() { oldAttach++; }, detach(target) { assert.equal(target, doc); removed++; } };
    const context = vm.createContext({ window: win, document: doc, console, WeakMap, JSON, isFinite });
    const source = fs.readFileSync(path.join(__dirname, '../portraitfit.js'), 'utf8');
    vm.runInContext(source, context);
    assert.equal(removed, 1); assert.equal(oldAttach, 0); assert.equal(win.EmbyPortraitFit.version, '2.2.2');
    const count = pair.video.listenerCount() + doc.listenerCount();
    vm.runInContext(source, context);
    assert.equal(pair.video.listenerCount() + doc.listenerCount(), count);
    assert.equal(doc.querySelectorAll('.embyPortraitFitTools').length, 1);
});

test('tool keyboard events keep native range and button defaults without reaching player hotkeys', () => {
    const { doc } = harness(); const tools = doc.querySelectorAll('.embyPortraitFitTools')[0];
    const range = slider(doc, '缩放倍率');
    for (const key of [' ', 'f', 'm', 'ArrowLeft', 'ArrowUp', 'Home', 'End', 'Tab']) {
        for (const name of ['keydown', 'keyup']) {
            const event = tools.dispatch(name, { key, target: range });
            assert.equal(event.stopped, true, `${name} ${key} must stay out of player hotkeys`);
            assert.equal(event.prevented, false, `${name} ${key} must keep the native control default`);
        }
    }
    const event = tools.dispatch('keydown', { key: ' ', target: findButton(doc, '重置画面') });
    assert.equal(event.stopped, true); assert.equal(event.prevented, false);
});

function squareHarness() {
    return harness({ setup(video, host) {
        host.className = 'tile'; video.videoWidth = video.videoHeight = 1000;
        host.rect = video.rect = { left: 0, top: 0, width: 800, height: 800 };
    } });
}

function wheel(doc, video, values = {}) {
    return doc.dispatch('wheel', { target: video, clientX: 400, clientY: 400, deltaX: 0, deltaY: -100, deltaMode: 0, ...values });
}

function middleDown(doc, video, values = {}) {
    return doc.dispatch('pointerdown', { target: video, clientX: 400, clientY: 400, button: 1, buttons: 4, pointerType: 'mouse', ...values });
}

test('two fingers zoom around their midpoint, lifting one allows panning, and cancel clears it', () => {
    const { api, doc, video } = squareHarness();
    const touch = (type, pointerId, clientX, clientY = 400) => doc.dispatch(type, {
        target: video, pointerType: 'touch', pointerId, clientX, clientY
    });
    touch('pointerdown', 1, 300);
    touch('pointerdown', 2, 500);
    touch('pointermove', 1, 200);
    touch('pointermove', 2, 600);
    assert.equal(api.getState(video).zoom, 2);
    const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-8);
    near(api.getState(video).x, 50);
    near(api.getState(video).y, 50);
    touch('pointerup', 2, 600);
    touch('pointermove', 1, 400, 200);
    near(api.getState(video).x, 25);
    near(api.getState(video).y, 75);
    touch('pointercancel', 1, 400, 200);
    touch('pointermove', 1, 320, 300);
    near(api.getState(video).x, 25);
    near(api.getState(video).y, 75);
});

test('pinch returns to the same crop after going past both zoom limits', () => {
    const { api, doc, video } = squareHarness();
    api.set(video, { zoom: 2, x: 35, y: 55 });
    const touch = (type, id, x) => doc.dispatch(type, {
        target: video, pointerType: 'touch', pointerId: id, clientX: x, clientY: 390
    });
    touch('pointerdown', 1, 300);
    touch('pointerdown', 2, 500);
    touch('pointermove', 2, 320);
    assert.equal(api.getState(video).zoom, 1);
    touch('pointermove', 2, 950);
    assert.equal(api.getState(video).zoom, 5);
    touch('pointermove', 2, 500);
    const {zoom, x, y} = api.getState(video);
    assert.equal(zoom, 2);
    assert.ok(Math.abs(x - 35) < 1e-8 && Math.abs(y - 55) < 1e-8);
    assert.equal(touch('pointerup', 1, 300).stopped, true);
    touch('pointermove', 2, 504);
    assert.equal(api.getState(video).x, 34.5, 'continue with the other finger without a jump');
    assert.equal(touch('pointerup', 2, 504).stopped, true);
});

test('tap jitter preserves position and controls, actual drags do not generate a tap', () => {
    const { api, doc, video, host } = squareHarness();
    api.set(video, {zoom: 2});
    const touch = (type, x) => doc.dispatch(type, {
        target: video, pointerType: 'touch', pointerId: 1, clientX: x, clientY: 400
    });
    touch('pointerdown', 400);
    assert.equal(host.classList.contains('touching-video'), true);
    assert.equal(video.dispatch('touchstart', {cancelable: true, touches: [{}]}).prevented, false);
    touch('pointermove', 404);
    assert.equal(api.getState(video).x, 50);
    assert.equal(touch('pointerup', 404).stopped, false);
    assert.equal(host.classList.contains('touching-video'), false);
    touch('pointerdown', 400);
    touch('pointermove', 480);
    assert.equal(video.dispatch('touchmove', {cancelable: true, touches:[{}]}).prevented, true);
    assert.equal(api.getState(video).x, 40);
    assert.equal(touch('pointerup', 480).stopped, true);
    assert.equal(video.dispatch('touchmove', {cancelable: true}).prevented, false);
});

test('interrupted gestures restore the controls and ignore stale touches', () => {
    for (const reason of ['blur', 'visibilitychange', 'orientationchange', 'lostpointercapture', 'reset', 'detach']) {
        const { api, win, doc, video, host } = squareHarness();
        api.set(video, {zoom: 2});
        const event = {target: video, pointerType: 'touch', pointerId: 4, clientX: 400, clientY: 400};
        doc.dispatch('pointerdown', event);
        if (reason === 'reset') api.set(video, {reset: true, zoom: 1});
        else if (reason === 'detach') api.detach(doc);
        else if (reason === 'visibilitychange') { doc.hidden = true; doc.dispatch(reason); }
        else if (reason === 'lostpointercapture') doc.dispatch(reason, event);
        else win.dispatch(reason);
        assert.equal(host.classList.contains('touching-video'), false, reason);
        assert.equal(doc.dispatch('pointermove', {...event, clientX: 500}).stopped, false, reason);
        assert.equal(video.dispatch('touchmove', {cancelable: true}).prevented, false, reason);
    }
});

test('touch pointers in different panes cannot form a pinch or target an inert player', () => {
    const { api, doc, video, host } = squareHarness();
    host.rect = video.rect = { left: 0, top: 0, width: 400, height: 400 };
    const next = addVideo(doc, 'tile');
    next.host.rect = next.video.rect = { left: 400, top: 0, width: 400, height: 400 };
    api.attach(doc);
    for (const [target, pointerId, clientX] of [[video, 1, 200], [next.video, 2, 600]]) {
        doc.dispatch('pointerdown', {target, pointerId, clientX, clientY: 200, pointerType: 'touch'});
    }
    doc.dispatch('pointermove', {target: video, pointerId: 1, clientX: 100, clientY: 200, pointerType: 'touch'});
    assert.equal(api.getState(video).zoom, 1);
    assert.equal(api.getState(next.video).zoom, 1);
    host.setAttribute('inert', '');
    api.attach(doc);
    assert.equal(wheel(doc, video, {clientX: 100, clientY: 100}).prevented, false);
    assert.equal(api.getState(video).zoom, 1);
});

test('wheel zooms only the hovered video, saves preferences and leaves playback and the editor unchanged', () => {
    const { api, doc, video, host } = squareHarness();
    host.rect = video.rect = { left: 0, top: 0, width: 400, height: 400 };
    const second = addVideo(doc, 'tile');
    second.host.rect = second.video.rect = { left: 400, top: 0, width: 400, height: 400 };
    api.attach(doc); video.currentTime = 123; video.paused = false; video.volume = .7;
    let playerWheel = 0; doc.addEventListener('wheel', () => playerWheel++);
    const event = wheel(doc, video, { clientX: 200, clientY: 200 });
    assert.equal(event.prevented, true); assert.equal(event.immediateStopped, true); assert.equal(playerWheel, 0);
    assert.ok(api.getState(video).zoom > 1 && api.getState(video).zoom < 1.2);
    assert.equal(api.getState(second.video).zoom, 1); assert.equal(api.getState(video).editing, false);
    assert.equal(doc.querySelectorAll('.embyPortraitFitPanel').every(panel => panel.hidden), true);
    assert.equal(video.currentTime, 123); assert.equal(video.paused, false); assert.equal(video.volume, .7);
    const firstZoom = api.getState(video).zoom;
    wheel(doc, second.video, { clientX: 600, clientY: 200 });
    assert.equal(api.getState(video).zoom, firstZoom); assert.ok(api.getState(second.video).zoom > 1);
    const saved = JSON.parse(doc.storage.get('embyPortraitFit.v1'));
    assert.equal(saved.zoom, api.getState(second.video).zoom);
    const options = doc.listeners.get('wheel')[0].options;
    assert.equal(options.capture, true); assert.equal(options.passive, false);
});

test('wheel keeps the source point under the pointer continuous through zoom in and out', () => {
    const { api, doc, video } = squareHarness();
    api.set(video, { mode: 'contain', zoom: 2, x: 30, y: 70 });
    function sourcePoint() {
        const state = api.getState(video), shape = api.geometry(1000, 1000, 800, 800, state.x, state.y, state.zoom, state.mode);
        return { x: shape.sourceLeft + 240 / shape.scale, y: shape.sourceTop + 560 / shape.scale };
    }
    const before = sourcePoint();
    wheel(doc, video, { clientX: 240, clientY: 560 });
    const enlarged = sourcePoint();
    assert.ok(Math.abs(enlarged.x - before.x) < .000001); assert.ok(Math.abs(enlarged.y - before.y) < .000001);
    wheel(doc, video, { clientX: 240, clientY: 560, deltaY: 100 });
    const after = sourcePoint();
    assert.ok(Math.abs(after.x - before.x) < .000001); assert.ok(Math.abs(after.y - before.y) < .000001);
    assert.ok(Math.abs(api.getState(video).zoom - 2) < .000001);
    assert.ok(Math.abs(api.getState(video).x - 30) < .000001); assert.ok(Math.abs(api.getState(video).y - 70) < .000001);
    api.set(video, { zoom: 1, x: 50, y: 50 });
    wheel(doc, video, { clientX: 0, clientY: 0 });
    assert.equal(api.getState(video).x, 0); assert.equal(api.getState(video).y, 0);
    wheel(doc, video, { clientX: 0, clientY: 0, deltaY: 100 });
    assert.equal(api.getState(video).zoom, 1); assert.equal(api.getState(video).x, 50); assert.equal(api.getState(video).y, 50);
});

test('wheel normalizes pixel, line and page deltas, stays smooth and clamps both zoom boundaries', () => {
    const { api, doc, video } = squareHarness();
    wheel(doc, video, { deltaY: -48 }); const pixels = api.getState(video).zoom;
    api.set(video, { zoom: 1 }); wheel(doc, video, { deltaY: -3, deltaMode: 1 });
    assert.ok(Math.abs(api.getState(video).zoom - pixels) < .000001);
    api.set(video, { zoom: 1 }); wheel(doc, video, { deltaY: -1, deltaMode: 2 }); const page = api.getState(video).zoom;
    api.set(video, { zoom: 1 }); wheel(doc, video, { deltaY: -10000 });
    assert.equal(api.getState(video).zoom, page); assert.ok(page < 1.2);
    api.set(video, { zoom: 1 }); wheel(doc, video, { deltaY: -.5 });
    assert.ok(api.getState(video).zoom > 1 && api.getState(video).zoom < 1.002);
    api.set(video, { zoom: 4.99 }); wheel(doc, video); assert.equal(api.getState(video).zoom, 5);
    assert.equal(wheel(doc, video).prevented, true); assert.equal(api.getState(video).zoom, 5);
    api.set(video, { zoom: 1.01 }); wheel(doc, video, { deltaY: 100 }); assert.equal(api.getState(video).zoom, 1);
    assert.equal(wheel(doc, video, { deltaY: 100 }).prevented, true); assert.equal(api.getState(video).zoom, 1);
});

test('horizontal scroll and browser zoom modifiers pass through without changing video geometry', () => {
    const { api, doc, video } = squareHarness();
    for (const values of [{ deltaX: 40, deltaY: 0 }, { deltaX: 80, deltaY: 10 }, { deltaX: -50, deltaY: -50 },
        { ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { deltaY: 0 }, { deltaY: NaN }]) {
        const event = wheel(doc, video, values);
        assert.equal(event.prevented, false); assert.equal(event.stopped, false); assert.equal(api.getState(video).zoom, 1);
    }
    assert.equal(wheel(doc, video, { deltaX: 20, deltaY: -80 }).prevented, true);
    assert.ok(api.getState(video).zoom > 1);
});

test('direct gestures leave all player controls, floating panels, links and non-video gaps alone', () => {
    const { api, doc, video, host } = squareHarness();
    const targets = [];
    for (const [tag, className] of [['button', ''], ['input', ''], ['select', ''], ['a', ''], ['div', 'controls'],
        ['div', 'drag-handle'], ['div', 'close'], ['div', 'status'], ['div', 'embyPortraitFitTools']]) {
        const parent = doc.createElement(tag); parent.className = className; host.appendChild(parent);
        const child = doc.createElement('span'); parent.appendChild(child); targets.push(child);
    }
    const windowTools = doc.createElement('div'); windowTools.id = 'windowTools'; doc.body.appendChild(windowTools); targets.push(windowTools);
    const gap = doc.createElement('div'); doc.body.appendChild(gap); targets.push(gap);
    for (const target of targets) {
        assert.equal(wheel(doc, target).prevented, false);
        assert.equal(middleDown(doc, target).prevented, false);
        assert.equal(doc.dispatch('mousedown', { target, button: 1, clientX: 400, clientY: 400 }).prevented, false);
        assert.equal(doc.dispatch('auxclick', { target, button: 1, clientX: 400, clientY: 400 }).prevented, false);
    }
    assert.equal(api.getState(video).zoom, 1); assert.equal(video.pointerCaptured, undefined);
    video.videoWidth = 0; api.attach(doc);
    assert.equal(wheel(doc, video).prevented, false); assert.equal(middleDown(doc, video).prevented, false);
});

test('hit testing uses the clipped layout viewport, not a scaled bounding box or offscreen ancestor area', () => {
    const { api, doc, video, host } = squareHarness();
    const wrapper = doc.createElement('div'); wrapper.rect = { left: 0, top: 0, width: 300, height: 800 };
    wrapper.style.setProperty('overflow', 'hidden'); doc.body.appendChild(wrapper); wrapper.appendChild(host);
    api.set(video, { zoom: 5 }); video.simulateTransform = true;
    assert.ok(video.getBoundingClientRect().right > 800);
    assert.equal(wheel(doc, video, { clientX: 400 }).prevented, false);
    assert.equal(middleDown(doc, video, { clientX: 400 }).prevented, false);
    assert.equal(wheel(doc, video, { clientX: 200 }).prevented, true);
    wrapper.style.removeProperty('overflow');
    assert.equal(wheel(doc, video, { clientX: 800 }).prevented, false);
    host.hidden = true;
    assert.equal(wheel(doc, video, { clientX: 200 }).prevented, false);
});

test('middle press at 1x suppresses browser autoscroll without opening an editor or changing playback', () => {
    const { api, doc, video } = squareHarness(); video.currentTime = 90;
    assert.equal(middleDown(doc, video).prevented, true); assert.equal(video.pointerCaptured, 1);
    assert.equal(doc.dispatch('mousedown', { target: video, button: 1, clientX: 400, clientY: 400 }).prevented, true);
    doc.dispatch('pointermove', { target: video, buttons: 4, clientX: 500, clientY: 200 });
    assert.equal(api.getState(video).zoom, 1); assert.equal(api.getState(video).x, 50); assert.equal(api.getState(video).y, 50);
    assert.equal(api.getState(video).editing, false); assert.equal(video.currentTime, 90);
    assert.equal(doc.dispatch('pointerup', { target: video, button: 1, buttons: 0 }).prevented, true);
    assert.equal(video.pointerCaptured, null); assert.equal(video.style.getPropertyValue('cursor'), 'crosshair');
    const outside = doc.createElement('a'); doc.body.appendChild(outside);
    assert.equal(doc.dispatch('auxclick', { target: outside, button: 1, clientX: 890, clientY: 100 }).prevented, true);
});

test('middle dragging pans both axes of its own video, clamps edges and suppresses the matching auxclick outside', () => {
    const { api, doc, video } = squareHarness();
    const second = addVideo(doc, 'tile'); second.host.rect = second.video.rect = { left: 800, top: 0, width: 100, height: 800 };
    api.attach(doc); api.set(video, { zoom: 2, x: 50, y: 50 }); video.currentTime = 12;
    let playerPointer = 0; doc.addEventListener('pointerdown', () => playerPointer++);
    assert.equal(middleDown(doc, video).immediateStopped, true); assert.equal(playerPointer, 0);
    assert.equal(video.style.getPropertyValue('cursor'), 'grabbing');
    assert.equal(doc.dispatch('pointermove', { target: second.video, buttons: 4, clientX: 480, clientY: 240 }).prevented, true);
    assert.equal(api.getState(video).x, 40); assert.equal(api.getState(video).y, 70);
    assert.equal(api.getState(second.video).x, 50); assert.equal(api.getState(second.video).zoom, 1);
    doc.dispatch('pointermove', { target: video, buttons: 4, clientX: 4000, clientY: -4000 });
    assert.equal(api.getState(video).x, 0); assert.equal(api.getState(video).y, 100); assert.equal(video.currentTime, 12);
    doc.dispatch('pointerup', { target: video, button: 1, buttons: 0 });
    const link = doc.createElement('a'); doc.body.appendChild(link);
    assert.equal(doc.dispatch('auxclick', { target: link, button: 1, clientX: 890, clientY: 100 }).prevented, true);
    assert.equal(doc.dispatch('auxclick', { target: link, button: 1, clientX: 890, clientY: 100 }).prevented, false);
    assert.equal(video.pointerCaptured, null); assert.equal(api.getState(video).editing, false);
    assert.equal(video.style.getPropertyValue('cursor'), 'crosshair');
});

test('middle gesture keeps the explicit left-button editing mode independent', () => {
    const { api, doc, video } = squareHarness(); api.set(video, { zoom: 2 });
    assert.equal(doc.dispatch('pointerdown', { target: video, button: 0, clientX: 400, clientY: 400 }).prevented, false);
    assert.equal(doc.dispatch('dblclick', { target: video, clientX: 400, clientY: 400 }).prevented, false);
    findButton(doc, '画面缩放').dispatch('click'); findButton(doc, '拖动选择画面').dispatch('click');
    middleDown(doc, video); assert.equal(api.getState(video).editing, true);
    doc.dispatch('pointermove', { target: video, buttons: 4, clientX: 480, clientY: 320 });
    doc.dispatch('pointerup', { target: video, button: 1, buttons: 0 });
    assert.equal(api.getState(video).editing, true); assert.ok(findButton(doc, '完成画面选择'));
    assert.equal(video.style.getPropertyValue('cursor'), 'grab');
    doc.dispatch('pointerdown', { target: video, button: 0, clientX: 400, clientY: 400 });
    doc.dispatch('pointermove', { target: video, buttons: 1, clientX: 480, clientY: 400 });
    assert.equal(api.getState(video).x, 30);
});

test('cancel, lost capture, window blur, compatible mouseup and a missing middle button each end panning', () => {
    for (const reason of ['pointercancel', 'lostpointercapture', 'blur', 'mouseup', 'missing-button']) {
        const { api, doc, win, video } = squareHarness(); api.set(video, { zoom: 2 }); middleDown(doc, video);
        // Both middle and left are held; the middle gesture is still active.
        doc.dispatch('pointermove', { target: video, buttons: 5, clientX: 440, clientY: 360 });
        assert.equal(api.getState(video).x, 45); assert.equal(api.getState(video).y, 55);
        if (reason === 'blur') win.dispatch('blur');
        else if (reason === 'missing-button') doc.dispatch('pointermove', { target: video, buttons: 1, clientX: 600, clientY: 200 });
        else doc.dispatch(reason, { target: video, button: 1, buttons: 1 });
        assert.equal(video.pointerCaptured, null, reason); assert.equal(video.style.getPropertyValue('cursor'), 'crosshair', reason);
        doc.dispatch('pointermove', { target: video, buttons: 4, clientX: 700, clientY: 100 });
        assert.equal(api.getState(video).x, 45, reason); assert.equal(api.getState(video).y, 55, reason);
        const control = doc.createElement('button'); doc.body.appendChild(control);
        if (reason !== 'mouseup') assert.equal(doc.dispatch('auxclick', { target: control, button: 1 }).prevented, false, reason);
    }
});

test('middle dragging ignores unrelated pointers and clears pending auxclick on a new control press', () => {
    const { api, doc, video } = squareHarness(); api.set(video, { zoom: 2 }); middleDown(doc, video);
    assert.equal(doc.dispatch('pointermove', { target: video, pointerId: 2, buttons: 4, clientX: 500, clientY: 300 }).prevented, false);
    doc.dispatch('pointerup', { target: video, pointerId: 2, button: 1 });
    assert.equal(video.pointerCaptured, 1); assert.equal(api.getState(video).x, 50);
    doc.dispatch('pointerup', { target: video, button: 1 });
    const control = doc.createElement('a'); doc.body.appendChild(control);
    assert.equal(middleDown(doc, control).prevented, false);
    assert.equal(doc.dispatch('auxclick', { target: control, button: 1 }).prevented, false);
});

test('source changes, end, reset, removal and detach clear an active middle gesture and restore its temporary cursor', () => {
    for (const reason of ['source', 'ended', 'emptied', 'reset', 'removal', 'detach']) {
        const { api, doc, video, host } = squareHarness(); api.set(video, { zoom: 2 }); middleDown(doc, video);
        doc.dispatch('pointermove', { target: video, buttons: 4, clientX: 440, clientY: 360 });
        if (reason === 'source') { video.setAttribute('src', 'next.mp4'); video.currentSrc = 'next.mp4'; video.dispatch('loadedmetadata'); }
        else if (reason === 'reset') findButton(doc, '重置画面').dispatch('click');
        else if (reason === 'removal') { host.remove(); api.attach(doc); }
        else if (reason === 'detach') api.detach(doc);
        else video.dispatch(reason);
        const before = api.getState(video);
        doc.dispatch('pointermove', { target: video, buttons: 4, clientX: 700, clientY: 100 });
        const after = api.getState(video);
        assert.equal(before?.x, after?.x, reason); assert.equal(before?.y, after?.y, reason);
        assert.equal(video.pointerCaptured, null, reason); assert.equal(video.style.getPropertyValue('cursor'), 'crosshair', reason);
        assert.ok(!after || !after.editing, reason);
        const control = doc.createElement('a'); doc.body.appendChild(control);
        assert.equal(doc.dispatch('auxclick', { target: control, button: 1 }).prevented, false, reason);
        if (reason === 'detach') assert.equal(doc.listenerCount(), 0);
    }
});

test('native video fullscreen gestures escape the original tile clip and container fullscreen escapes outer clips', () => {
    const { api, doc, video, host } = squareHarness();
    host.rect = { left: 0, top: 0, width: 200, height: 300 }; host.style.setProperty('overflow', 'hidden');
    video.rect = { left: 0, top: 0, width: 900, height: 1600 };
    doc.fullscreenElement = video; doc.dispatch('fullscreenchange'); doc.flush();
    assert.equal(wheel(doc, video, { clientX: 700, clientY: 800 }).prevented, true);
    assert.ok(api.getState(video).zoom > 1);
    assert.equal(middleDown(doc, video, { clientX: 700, clientY: 800 }).prevented, true);
    doc.dispatch('pointerup', { target: video, button: 1 });
    doc.fullscreenElement = null; doc.dispatch('fullscreenchange'); doc.flush();
    const outer = doc.createElement('div'); outer.rect = { left: 0, top: 0, width: 200, height: 300 };
    outer.style.setProperty('overflow', 'hidden'); doc.body.appendChild(outer); outer.appendChild(host);
    host.rect = video.rect = { left: 0, top: 0, width: 800, height: 800 };
    doc.fullscreenElement = host; doc.dispatch('fullscreenchange'); doc.flush();
    assert.equal(wheel(doc, video, { clientX: 700, clientY: 700 }).prevented, true);
});

test('Escape cancels a middle pan even without an open panel and leaves native Escape behavior available', () => {
    const { api, doc, video } = squareHarness(); api.set(video, { zoom: 2 }); middleDown(doc, video);
    const event = doc.dispatch('keydown', { key: 'Escape' });
    assert.equal(event.prevented, false); assert.equal(video.pointerCaptured, null);
    doc.dispatch('pointermove', { target: video, buttons: 4, clientX: 700, clientY: 100 });
    assert.equal(api.getState(video).x, 50); assert.equal(api.getState(video).y, 50);
    assert.equal(api.getState(video).editing, false); assert.equal(video.style.getPropertyValue('cursor'), 'crosshair');
});

test('releasing capture can synchronously dispatch lostpointercapture without recursion or losing auxclick suppression', () => {
    const { api, doc, video } = squareHarness(); api.set(video, { zoom: 2 });
    let releases = 0;
    video.releasePointerCapture = id => {
        releases++; video.pointerCaptured = null;
        doc.dispatch('lostpointercapture', { target: video, pointerId: id });
    };
    middleDown(doc, video); doc.dispatch('pointerup', { target: video, button: 1 });
    assert.equal(releases, 1); assert.equal(video.pointerCaptured, null);
    const outside = doc.createElement('a'); doc.body.appendChild(outside);
    assert.equal(doc.dispatch('auxclick', { target: outside, button: 1 }).prevented, true);
    assert.equal(video.style.getPropertyValue('cursor'), 'crosshair');
});
