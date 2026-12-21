// Only opaque ticket numbers and byte counts cross windows. No stream URLs,
// titles, account identifiers or video bytes are sent to the coordinator.
(() => {
    'use strict';
    const MiB = 1024 * 1024;
    function coordinator() {
        const windows = new Set();
        let sequence = 0, order = 0, limit = 2048 * MiB, parallel = 2;
        function dispatch() {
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
                    rows.push({window: w.number, pane: pane.index, state: j?.state || 'online',
                        bytes: j?.state === 'ready' ? j.bytes : j?.loaded || 0});
                }
            }
            for (const w of windows) w.port.postMessage({type: 'snapshot', number: w.number, rows,
                reserved, active, waiting: jobs.filter(j => j.state === 'waiting').length, limit});
        }
        function connect(port) {
            const w = {port, number: ++sequence, jobs: new Map(), panes: [], seen: Date.now()};
            windows.add(w);
            port.onmessage = ({data: m}) => {
                w.seen = Date.now();
                const revived = !windows.has(w);
                windows.add(w);
                const j = w.jobs.get(m.id);
                switch (m.type) {
                case 'config':
                    limit = m.limit;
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

    const jobs = new Map();
    let serial = 0, port, worker, local = false, snapshot, policy, heartbeat;
    const send = message => port.postMessage(message);
    const text = bytes => bytes >= 1024 * MiB ? (bytes / (1024 * MiB)).toFixed(2) + ' GiB' :
        (bytes / MiB).toFixed(1) + ' MiB';
    const labels = {online: '未缓存', waiting: '排队', loading: '正在缓存', ready: '已缓存'};
    function render() {
        if (!snapshot || !policy) return;
        const {number, rows, reserved, active, waiting, limit} = snapshot;
        const used = rows.reduce((n, row) => n + row.bytes, 0);
        document.getElementById('cacheTotal').textContent = text(used) + ' / ' + text(limit);
        const meter = document.getElementById('cacheMeter');
        meter.max = limit;
        meter.value = Math.min(limit, reserved);
        document.getElementById('cacheStatus').textContent = (local ? '共享服务不可用，仅统计本窗口。' : '') +
            '含预留 ' + text(reserved) + ' · 下载 ' + active + ' · 排队 ' + waiting +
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
                worker = new SharedWorker(new URL('cache.js', location.href), 'emby-mw-147');
                worker.onerror = fallback;
                port = worker.port;
                listen();
            } catch (_) { fallback(); }
            heartbeat = setInterval(() => send({type: 'alive'}), 30000);
        }
        send({type: 'config', limit: settings.cacheTotalMb * MiB, parallel: settings.cacheParallel});
        render();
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
            progress(bytes) {
                if (performance.now() - (job.last || 0) < 200) return;
                job.last = performance.now();
                send({type: 'progress', id: job.id, bytes});
            },
            ready(bytes) {
                if (!jobs.has(job.id)) return;
                job.bytes = bytes;
                job.complete = true;
                send({type: 'ready', id: job.id, bytes});
            },
            release() {
                if (!jobs.delete(job.id)) return;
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
    window.MultiWindowCache = {configure, create, render, panes, clean: () => send({type: 'clean'}),
        get total() { return policy.cacheTotalMb * MiB; },
        get shrink() { return policy.cacheShrink; }};
})();
