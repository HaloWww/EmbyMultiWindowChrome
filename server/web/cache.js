// Immutable original MP4 Blobs may be shared within one authenticated
// account and source version. No stream URLs or access tokens enter the worker.
(() => {
    'use strict';
    const MiB = 1024 * 1024;
    // A dormant worker may not collect posted Blob handles for a long time.
    // Keep only accounting records here. Transfer a channel, never the media.
    function coordinator() {
        const windows = new Set();
        let sequence = 0, order = 0, limit = 2048 * MiB, parallel = 2;
        let device = Infinity, configured = limit, hits = 0, saved = 0;
        const decoded = () => Array.from(windows).reduce((sum, w) =>
            sum + [...w.costs.values()].reduce((a, b) => a + b, 0), 0);
        const all = () => Array.from(windows, w => [...w.jobs.values()]).flat();
        const post = (j, type, extra) => j.owner.port.postMessage({type, id: j.id, ...extra});
        function cancel(j) {
            j.owner.jobs.delete(j.id);
            post(j, 'cancel');
        }
        function account(jobs) {
            const seen = new Set();
            let used = 0, reserved = 0, index = 0, temp = 0, idle = 0;
            for (const j of jobs) {
                if (j.clip && seen.has(j.clip)) continue;
                if (j.clip) seen.add(j.clip);
                index += j.index || 0;
                temp += j.temp || 0;
                idle += j.carry || 0;
                if (j.state !== 'waiting') {
                    reserved += j.bytes;
                    used += (j.clip || j.state === 'ready') ? j.bytes : j.loaded || 0;
                }
            }
            return {used, index, temp, idle, reserved: reserved + index + temp + idle};
        }
        function hit(bytes) { hits++; saved += bytes; }
        function workspace(j, m) {
            const jobs = all();
            const compact = j.state === 'ready' && !m.finish;
            if (compact && jobs.some(t => t !== j && t.compacting)) {
                j.queuedWork = m;
                return;
            }
            const needed = m.index + m.temp - (j.index || 0) - (j.temp || 0);
            const shared = j.clip && jobs.some(t => t !== j && t.clip === j.clip);
            const ok = m.finish || ((!compact || !shared) &&
                (needed <= 0 || account(jobs).reserved + needed <= limit));
            if (ok) {
                j.index = m.index;
                j.temp = m.temp;
                j.compacting = compact;
            }
            post(j, 'work', {ok});
        }
        function dispatch() {
            const buffers = decoded();
            limit = Math.min(configured, Math.max(0, device - buffers));
            let jobs = all();
            for (const j of jobs) {
                if (!j.queuedWork || j.owner.sleeping || jobs.some(t => t.compacting)) continue;
                const request = j.queuedWork;
                j.queuedWork = null;
                workspace(j, request);
            }
            let {reserved} = account(jobs);
            let active = jobs.filter(j => j.state === 'loading').length;
            const producers = new Set(jobs.filter(j => j.key && !j.owner.sleeping && (j.state === 'loading' || j.planned || j.compacting)).map(j => j.key));
            const waiting = jobs.filter(j => j.state === 'waiting').sort((a,b) => a.order - b.order);
            for (const j of waiting) {
                if (j.owner.sleeping) continue;
                if (j.key && !j.planned) {
                    const match = jobs.find(t => t.clip && t.state === 'ready' && !t.compacting &&
                        !t.owner.sleeping && t.key === j.key && t.bytes <= j.cap && !j.failed?.has(t));
                    if (match) {
                        j.clip = match.clip;
                        j.state = 'sharing';
                        j.source = match;
                        j.bytes = match.bytes;
                        reserved -= j.carry;
                        j.carry = 0;
                        const channel = new MessageChannel();
                        j.owner.port.postMessage({type: 'receive', id: j.id, bytes: j.bytes,
                            port: channel.port1}, [channel.port1]);
                        match.owner.port.postMessage({type: 'provide', id: match.id,
                            port: channel.port2}, [channel.port2]);
                        continue;
                    }
                    if (producers.has(j.key)) continue;
                }
                if (j.probe && limit < 65536) { cancel(j); continue; }
                if (active >= parallel) continue;
                const initial = j.probe ? 65536 : 0;
                const scratch = j.planned ? Math.min(j.bytes, 8 * MiB) : 0;
                if (reserved + j.bytes + initial + scratch > limit) {
                    if (!j.flexible || active || limit - reserved < 16 * MiB) continue;
                    j.bytes = limit - reserved;
                }
                if (j.key) producers.add(j.key);
                reserved += j.bytes + initial + scratch;
                j.index += initial;
                j.temp = scratch;
                active++;
                j.state = 'loading';
                post(j, 'grant', {bytes: j.bytes});
            }
            jobs = all();
            const rows = [];
            for (const w of windows) for (const pane of w.panes) {
                const j = w.jobs.get(pane.id);
                rows.push({window: w.number, pane: pane.index, state: j?.serverWait ? 'server' : j?.state || 'online',
                    bytes: j?.state === 'ready' ? j.bytes : j?.loaded || 0});
            }
            const server = jobs.filter(j => j.serverWait).length;
            const summary = account(jobs);
            const blocked = jobs.some(j => j.state === 'waiting' &&
                j.bytes + (j.probe ? 65536 : j.planned ? Math.min(j.bytes, 8 * MiB) : 0) +
                summary.reserved > limit);
            for (const w of windows) w.port.postMessage({type: 'snapshot', number: w.number, rows,
                ...summary, active: active - server, buffers, device, server, hits, saved, blocked,
                sleeping: [...windows].filter(t => t.sleeping).length,
                waiting: jobs.filter(j => j.state === 'waiting').length, limit});
        }
        function connect(port) {
            const w = {port, number: ++sequence, jobs: new Map(), costs: new Map(), panes: [], seen: Date.now()};
            windows.add(w);
            function close() {
                if (!windows.delete(w)) return;
                w.jobs.clear();
                w.costs.clear();
                port.close();
                dispatch();
            }
            port.addEventListener?.('close', close);
            port.onmessage = ({data: m}) => {
                if (!windows.has(w)) return;
                w.seen = Date.now();
                const revived = w.sleeping;
                w.sleeping = false;
                const j = w.jobs.get(m.id);
                switch (m.type) {
                case 'config': {
                    configured = m.limit;
                    device = m.device || Infinity;
                    limit = Math.min(configured, Math.max(0, device - decoded()));
                    parallel = m.parallel;
                    for (const t of all().reverse()) {
                        if (t.state === 'ready') continue;
                        if (t.bytes + t.index + t.carry > limit || (account(all()).reserved > limit &&
                            (t.state === 'loading' || t.index || t.carry))) cancel(t);
                    }
                    break;
                }
                case 'open': {
                    const ok = decoded() + m.cost + Math.max(64 * MiB, account(all()).reserved) <= device;
                    if (ok) w.costs.set(m.id, m.cost);
                    port.postMessage({type: 'admission', id: m.id, ok});
                    break;
                }
                case 'drop': w.costs.delete(m.id); break;
                case 'panes': w.panes = m.panes; break;
                case 'request': {
                    if (m.previous) w.jobs.delete(m.previous);
                    const t = {owner: w, id: m.id, bytes: m.bytes, key: m.key || j?.key, cap: m.cap,
                        flexible: m.flexible, state: 'waiting', order: ++order, loaded: 0,
                        probe: m.probe, planned: j?.probe && m.bytes > 0,
                        index: j?.index || 0, carry: m.carry || 0};
                    w.jobs.set(t.id, t);
                    const overhead = (t.probe ? 65536 : 0) + (t.planned ? Math.min(t.bytes, 8 * MiB) : 0);
                    if (t.carry && (account(all()).reserved + t.bytes + overhead > limit)) {
                        t.carry = 0;
                        post(t, 'discard');
                    }
                    if (t.bytes + t.index + overhead > limit && !(t.probe && t.key)) cancel(t);
                    // Do not let multiple waiting indexes deadlock each other.
                    // If even releasing every playing clip would not help,
                    // retire the newest plan rather than retain it forever.
                    else if (t.planned) {
                        const plans = all().filter(q => q.state === 'waiting' && q.planned);
                        const held = plans.reduce((n, q) => n + q.index + q.carry, 0);
                        if (plans.every(q => q.bytes + Math.min(q.bytes, 8 * MiB) + held > limit)) cancel(t);
                    }
                    break;
                }
                case 'work': {
                    if (!j) { port.postMessage({type: 'work', id: m.id, ok: false}); return; }
                    workspace(j, m);
                    break;
                }
                case 'retry':
                    if (!j || j.state !== 'sharing') return;
                    (j.failed ||= new Set()).add(j.source);
                    j.clip = j.source = null;
                    j.state = 'waiting';
                    j.bytes = 0;
                    break;
                case 'hit': hit(m.bytes); break;
                case 'server':
                    if (!j || j.state !== 'loading' || !!j.serverWait === m.waiting) return;
                    j.serverWait = m.waiting;
                    break;
                case 'progress':
                    if (!j || j.state !== 'loading') return;
                    j.loaded = m.bytes;
                    break;
                case 'ready':
                    if (j?.state === 'sharing') hit(m.bytes);
                    w.jobs.set(m.id, {owner: w, id: m.id, state: 'ready', bytes: m.bytes,
                        index: m.index || 0, key: m.key || j?.key,
                        clip: m.share ? (j?.state === 'sharing' ? j.clip : {}) : null});
                    break;
                case 'release': w.jobs.delete(m.id); break;
                case 'clean':
                    for (const other of windows) other.port.postMessage({type: 'clean'});
                    return;
                case 'close': close(); return;
                case 'alive': if (!revived) return; break;
                default: return;
                }
                dispatch();
            };
        }
        // A frozen renderer still owns its Blobs. Never lend the same bytes
        // twice. Explicit pagehide and the port close event reclaim the owner.
        setInterval(() => {
            let changed = false;
            for (const w of windows) if (!w.sleeping && Date.now() - w.seen > 180000) {
                w.sleeping = true;
                changed = true;
            }
            if (changed) dispatch();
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
    const labels = {online: '未缓存', server: '等待 NAS', sharing: '正在复用', waiting: '排队', loading: '正在缓存', ready: '已缓存'};
    function render() {
        if (!snapshot || !policy) return;
        const {number, rows, reserved, active, waiting, limit} = snapshot;
        document.getElementById('deviceStatus').textContent = '解码及缓冲预留 ' + text(snapshot.buffers) +
            (Number.isFinite(snapshot.device) ? ' · 设备预算 ' + text(snapshot.device) : ' · 设备保护已关闭') +
            (heapHigh() ? ' · 脚本内存紧张' : '');
        const {used, index, temp, idle, saved, hits, sleeping} = snapshot;
        document.getElementById('cacheExtra').textContent =
            '索引预留 ' + text(index) + ' · 临时 ' + text(temp) + ' · 待复用 ' + text(idle) +
            '\n复用 ' + hits + ' 次 · 约节省 ' + text(saved) +
            (sleeping ? ' · 保留 ' + sleeping + ' 个休眠窗口的额度' : '');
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
            if (m.type === 'snapshot') {
                const before = pressure();
                snapshot = m;
                render();
                if (!before && pressure()) window.EmbyMultiWindowPlayer?.compact(false);
            }
            if (m.type === 'discard' && job) job.discard?.();
            if (m.type === 'work' && job) job.workDone?.(m.ok);
            if (m.type === 'provide') {
                try { m.port.postMessage(job?.clip || null); } finally { m.port.close(); }
            }
            if (m.type === 'receive') {
                if (!job) { m.port.close(); return; }
                job.discard?.();
                const timer = setTimeout(() => finish(null), 3000);
                function finish(clip) {
                    if (!job.stopTransfer) return;
                    job.stopTransfer();
                    if (clip?.blob?.size !== m.bytes) {
                        send({type: 'retry', id: job.id});
                        return;
                    }
                    job.bytes = m.bytes;
                    job.clip = clip;
                    job.resolve?.(clip);
                    job.resolve = job.reject = null;
                }
                job.stopTransfer = () => {
                    clearTimeout(timer);
                    m.port.onmessage = m.port.onmessageerror = null;
                    m.port.close();
                    job.stopTransfer = null;
                };
                m.port.onmessage = e => finish(e.data);
                m.port.onmessageerror = () => finish(null);
            }
            if (m.type === 'grant' && job) {
                job.bytes = m.bytes;
                job.resolve?.(m.clip);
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
                worker = new SharedWorker(new URL('cache.js', location.href), 'emby-mw-149');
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
    function pressure() {
        if (!snapshot || !policy) return false;
        const threshold = policy.cacheStrategy === 'lean' ? 0 : policy.cacheStrategy === 'balanced' ? 0.6 : 0.9;
        return snapshot.blocked || snapshot.used >= snapshot.limit * threshold;
    }
    function create(tile, cancel) {
        const job = {
            id: ++serial, tile, cancel, bytes: 0,
            work(index, temp, finish = false) {
                if (!jobs.has(job.id) || job.workDone) return Promise.resolve(false);
                return new Promise(resolve => {
                    job.workDone = ok => { job.workDone = null; resolve(ok); };
                    send({type: 'work', id: job.id, index, temp, finish});
                });
            },
            hit(bytes) { send({type: 'hit', bytes}); },
            request(bytes, flexible = false, details = {}) {
                job.bytes = bytes;
                job.flexible = flexible;
                return new Promise((resolve, reject) => {
                    job.resolve = resolve;
                    job.reject = reject;
                    send({type: 'request', id: job.id, bytes, flexible, ...details});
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
            ready(bytes, clip, key, index = 0) {
                if (!jobs.has(job.id)) return;
                job.bytes = bytes;
                job.complete = true;
                job.lease?.release();
                if (clip) job.clip = clip;
                send({type: 'ready', id: job.id, bytes, share: !!job.clip, key, index});
            },
            release(handoff = false) {
                if (!jobs.delete(job.id)) return;
                job.stopTransfer?.();
                job.clip = null;
                job.lease?.release();
                job.reject?.(new DOMException('取消排队', 'AbortError'));
                job.workDone?.(false);
                if (!handoff) send({type: 'release', id: job.id});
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
        get shrink() { return policy.cacheShrink; },
        pressure};
})();
