// Only opaque ticket numbers and byte counts cross windows. No stream URLs,
// titles, account identifiers or video bytes are sent to the coordinator.
(() => {
    'use strict';
    const MiB = 1024 * 1024;
    function coordinator() {
        const windows = new Set();
        let sequence = 0, order = 0, limit = 2048 * MiB, parallel = 2;
        let device = Infinity, configured = limit;
        const decoded = () => Array.from(windows).reduce((sum, w) =>
            sum + [...w.costs.values()].reduce((a, b) => a + b, 0), 0);
        function dispatch() {
            const buffers = decoded();
            limit = Math.min(configured, Math.max(0, device - buffers));
            const jobs = Array.from(windows, w => [...w.jobs.values()]).flat();
            let reserved = jobs.reduce((sum, j) => sum + (j.state === 'waiting' ? 0 : j.bytes), 0);
            let active = jobs.filter(j => j.state === 'loading').length;
            for (const j of jobs.filter(j => j.state === 'waiting').sort((a,b) => a.order - b.order)) {
                if (active >= parallel) break;
                if (reserved + j.bytes > limit) {
                    // HLS length is unknown. Wait for existing downloads to settle
                    // before granting a smaller allowance from remaining space.
                    if (!j.flexible || active || limit - reserved < 16 * MiB) continue;
                    j.bytes = limit - reserved;
                }
                reserved += j.bytes;
                active++;
                j.state = 'loading';
                j.owner.port.postMessage({type: 'grant', id: j.id, bytes: j.bytes});
            }
            const rows = [];
            for (const w of windows) {
                for (const pane of w.panes) {
                    const j = w.jobs.get(pane.id);
                    rows.push({window: w.number, pane: pane.index, state: j?.serverWait ? 'server' : j?.state || 'online',
                        bytes: j?.state === 'ready' ? j.bytes : j?.loaded || 0});
                }
            }
            const server = jobs.filter(j => j.serverWait).length;
            for (const w of windows) w.port.postMessage({type: 'snapshot', number: w.number, rows,
                reserved, active: active - server, buffers, device, server, waiting: jobs.filter(j => j.state === 'waiting').length, limit});
        }
        function connect(port) {
            const w = {port, number: ++sequence, jobs: new Map(), costs: new Map(), panes: [], seen: Date.now()};
            windows.add(w);
            port.onmessage = ({data: m}) => {
                w.seen = Date.now();
                const revived = !windows.has(w);
                windows.add(w);
                const j = w.jobs.get(m.id);
                switch (m.type) {
                case 'config':
                    configured = m.limit;
                    device = m.device || Infinity;
                    limit = Math.min(configured, Math.max(0, device - decoded()));
                    parallel = m.parallel;
                    // Don't evict a playing clip. Stop unfinished jobs first.
                    let total = 0;
                    for (const other of windows) for (const job of other.jobs.values()) {
                        if (job.state !== 'waiting') total += job.bytes;
                    }
                    for (const other of windows) for (const job of [...other.jobs.values()].reverse()) {
                        if (job.state === 'ready') continue;
                        if (job.bytes > limit || (total > limit && job.state === 'loading' && job.bytes)) {
                            if (job.state === 'loading') total -= job.bytes;
                            other.jobs.delete(job.id);
                            other.port.postMessage({type: 'cancel', id: job.id});
                        }
                    }
                    break;
                case 'open': {
                    let allocated = 0;
                    for (const other of windows) for (const t of other.jobs.values()) {
                        if (t.state !== 'waiting') allocated += t.bytes;
                    }
                    const ok = decoded() + m.cost + Math.max(64 * MiB, allocated) <= device;
                    if (ok) w.costs.set(m.id, m.cost);
                    port.postMessage({type: 'admission', id: m.id, ok});
                    break;
                }
                case 'drop': w.costs.delete(m.id); break;
                case 'panes': w.panes = m.panes; break;
                case 'request':
                    if (m.bytes > limit) {
                        w.jobs.delete(m.id);
                        port.postMessage({type: 'cancel', id: m.id});
                    } else {
                        w.jobs.set(m.id, {owner: w, id: m.id, bytes: m.bytes,
                            flexible: m.flexible, state: 'waiting', order: ++order, loaded: 0});
                    }
                    break;
                case 'server':
                    if (!j || j.state !== 'loading' || !!j.serverWait === m.waiting) return;
                    j.serverWait = m.waiting;
                    break;
                case 'progress':
                    if (!j || j.state !== 'loading') return;
                    j.loaded = m.bytes;
                    break;
                case 'ready':
                    // A limit change may have cancelled this ticket while the
                    // completion message was already in flight. Account for it
                    // until the pane explicitly releases it.
                    w.jobs.set(m.id, {owner: w, id: m.id, state: 'ready', bytes: m.bytes});
                    break;
                case 'release': w.jobs.delete(m.id); break;
                case 'clean':
                    for (const other of windows) other.port.postMessage({type: 'clean'});
                    return;
                case 'close': windows.delete(w); w.jobs.clear(); port.close(); break;
                case 'alive': if (!revived) return; break;
                default: return;
                }
                dispatch();
            };
        }
        // Normal exit releases immediately. A crashed tab cannot send pagehide.
        setInterval(() => {
            for (const w of windows) if (Date.now() - w.seen > 180000) {
                windows.delete(w);
                dispatch();
            }
        }, 30000);
        return connect;
    }
    if (typeof document === 'undefined') {
        const connect = coordinator();
        self.onconnect = e => connect(e.ports[0]);
        return;
    }

    const jobs = new Map(), claims = new Map();
    let serial = 0, port, worker, local = false, snapshot, policy, heartbeat;
    const send = message => port.postMessage(message);
    const text = bytes => bytes >= 1024 * MiB ? (bytes / (1024 * MiB)).toFixed(2) + ' GiB' :
        (bytes / MiB).toFixed(1) + ' MiB';
    const labels = {online: '未缓存', server: '等待 NAS', waiting: '排队', loading: '正在缓存', ready: '已缓存'};
    function render() {
        if (!snapshot || !policy) return;
        const {number, rows, reserved, active, waiting, limit} = snapshot;
        document.getElementById('deviceStatus').textContent = '解码及缓冲预留 ' + text(snapshot.buffers) +
            (Number.isFinite(snapshot.device) ? ' · 设备预算 ' + text(snapshot.device) : ' · 设备保护已关闭') +
            (heapHigh() ? ' · 脚本内存紧张' : '');
        const used = rows.reduce((n, row) => n + row.bytes, 0);
        document.getElementById('cacheTotal').textContent = text(used) + ' / ' + text(limit);
        const meter = document.getElementById('cacheMeter');
        meter.max = Math.max(1, limit);
        meter.value = Math.min(limit, reserved);
        document.getElementById('cacheStatus').textContent = (local ? '共享服务不可用，仅统计本窗口。' : '') +
            '含预留 ' + text(reserved) + ' · 下载 ' + active + ' · 排队 ' + (waiting + snapshot.server) +
            (snapshot.server ? ' · 等待 NAS ' + snapshot.server + ' 路' : '') +
            (reserved > limit ? ' · 已保护正在循环的缓存，暂停新任务' : waiting ? ' · 等待空间或下载空位' : '');
        const list = document.getElementById('cacheRows');
        list.hidden = !policy.cacheDetails;
        if (list.hidden || document.getElementById('options').hidden) return;
        const nodes = rows.map(r => {
            const line = document.createElement('div');
            const name = document.createElement('span'), size = document.createElement('span');
            name.textContent = (r.window === number ? '本窗口 ' : '窗口 ') + r.window + ' · 第 ' + r.pane + ' 路';
            size.textContent = labels[r.state] + (r.bytes ? '  ' + text(r.bytes) : '');
            line.append(name, size);
            return line;
        });
        list.replaceChildren(...nodes);
    }
    function panes() {
        if (!port) return;
        const tiles = [...document.querySelectorAll('#grid .tile')];
        send({type: 'panes', panes: tiles.map((tile, i) => ({
            index: i + 1, id: [...jobs.values()].find(j => j.tile === tile)?.id
        }))});
    }
    function listen() {
        port.onmessage = ({data: m}) => {
            const job = jobs.get(m.id);
            if (m.type === 'admission') {
                const claim = claims.get(m.id);
                if (claim && !m.ok) claims.delete(m.id);
                claim?.resolve(m.ok);
                return;
            }
            if (m.type === 'snapshot') { snapshot = m; render(); }
            if (m.type === 'grant' && job) {
                job.bytes = m.bytes;
                job.resolve?.();
                job.resolve = job.reject = null;
            }
            if (m.type === 'cancel' && job && !job.complete) job.cancel();
            if (m.type === 'clean') {
                window.EmbyMultiWindowPlayer?.compact(true);
                window.dispatchEvent(new Event('mw-clean-idle'));
            }
        };
    }
    function fallback() {
        if (local) return;
        local = true;
        port?.close();
        const channel = new MessageChannel();
        coordinator()(channel.port1);
        port = channel.port2;
        listen();
        configure(policy);
        for (const [id, claim] of claims) send({type: 'open', id, cost: claim.cost});
        for (const j of jobs.values()) {
            send({type: 'request', id: j.id, bytes: j.bytes, flexible: j.flexible});
            if (j.complete) j.ready(j.bytes);
        }
        panes();
    }
    function configure(settings) {
        policy = settings;
        if (!port) {
            try {
                worker = new SharedWorker(new URL('cache.js', location.href), 'emby-mw-148');
                worker.onerror = fallback;
                port = worker.port;
                listen();
            } catch (_) { fallback(); }
            heartbeat = setInterval(() => send({type: 'alive'}), 30000);
        }
        const mobile = matchMedia('(pointer: coarse)').matches;
        const auto = Math.max(512, Math.min(mobile ? 1024 : 4096, (navigator.deviceMemory || 8) * 512));
        const device = settings.deviceGuard ? (settings.deviceMb || auto) * MiB : 0;
        send({type: 'config', device, limit: settings.cacheTotalMb * MiB, parallel: settings.cacheParallel});
        render();
    }
    function heapHigh() {
        const mem = performance.memory;
        return Boolean(policy?.deviceGuard && mem?.jsHeapSizeLimit && mem.usedJSHeapSize > mem.jsHeapSizeLimit * 0.85);
    }
    async function open(slot) {
        const source = slot.mediaSource || {};
        const video = source.MediaStreams?.find(s => s.Type === 'Video') || {};
        const pixels = (video.Width || source.Width || slot.item?.Width || 1920) *
            (video.Height || source.Height || slot.item?.Height || 1080);
        const cost = Math.max(96, Math.ceil(pixels / 2073600 * 128)) * MiB;
        if (heapHigh() || !await new Promise(resolve => {
            claims.set(slot.id, {resolve, cost});
            send({type: 'open', id: slot.id, cost});
        })) throw new Error('播放设备内存预算不足，请关闭闲置画面或调整设备预算。');
    }
    function drop(slot) {
        claims.get(slot.id)?.resolve(false);
        if (claims.delete(slot.id)) send({type: 'drop', id: slot.id});
    }
    function create(tile, cancel) {
        const job = {
            id: ++serial, tile, cancel, bytes: 0,
            request(bytes, flexible = false) {
                job.bytes = bytes;
                job.flexible = flexible;
                return new Promise((resolve, reject) => {
                    job.resolve = resolve;
                    job.reject = reject;
                    send({type: 'request', id: job.id, bytes, flexible});
                });
            },
            server(waiting) {
                send({type: 'server', id: job.id, waiting});
            },
            progress(bytes) {
                if (performance.now() - (job.last || 0) < 200) return;
                job.last = performance.now();
                send({type: 'progress', id: job.id, bytes});
            },
            ready(bytes) {
                if (!jobs.has(job.id)) return;
                job.bytes = bytes;
                job.complete = true;
                job.lease?.release();
                send({type: 'ready', id: job.id, bytes});
            },
            release() {
                if (!jobs.delete(job.id)) return;
                job.lease?.release();
                job.reject?.(new DOMException('取消排队', 'AbortError'));
                send({type: 'release', id: job.id});
                panes();
            }
        };
        jobs.set(job.id, job);
        panes();
        return job;
    }
    window.addEventListener('pagehide', () => {
        clearInterval(heartbeat);
        if (port) send({type: 'close'});
    });
    window.addEventListener('multiwindowchange', panes);
    window.MultiWindowCache = {configure, create, render, panes, open, drop, heapHigh, clean: () => send({type: 'clean'}),
        get total() { return snapshot?.limit ?? policy.cacheTotalMb * MiB; },
        get shrink() { return policy.cacheShrink; }};
})();
