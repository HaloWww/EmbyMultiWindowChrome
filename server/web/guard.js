(() => {
    'use strict';
    const $ = id => document.getElementById(id);
    const endpoint = 'MultiWindow/Guard/Check';
    const fields = ['Enabled', 'Reserve', 'Critical', 'Downloads', 'Transcodes', 'Recovery'];
    const labels = ['正常', '预警 · 限速', '紧张 · 暂停新缓存和转码', '危险 · 暂停新增播放'];
    const leases = new Set();
    let client, loaded, pending, scope, lastLevel = 0;
    const uuid = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
    const call = (api, body) => api.request(endpoint, {
        method: 'POST', body, keepalive: body.Action === 'release' || body.Action === 'close'
    });
    const gib = n => (n / 1024).toFixed(2) + ' GiB';
    function render(data) {
        if (data.Scope) scope = data.Scope;
        if (data.Level == null) throw new Error('请检查插件版本');
        $('nasState').dataset.level = data.Level;
        $('nasState').textContent = 'NAS · ' + (!data.Monitored ? '无内存读数，仅按并发调度' :
            data.Settings?.Enabled === false ? '内存保护已关闭' : labels[data.Level]) +
            (data.Delay ? ' · 恢复等待 ' + data.Delay + ' 秒' : '');
        if (data.Level >= 2 && lastLevel < 2) window.dispatchEvent(new Event('mw-clean-idle'));
        lastLevel = data.Level;
        if (!data.Settings) return;
        $('nasAdmin').hidden = $('nasMetrics').hidden = false;
        $('nasMetrics').textContent = (data.Monitored ?
            '可用 ' + gib(data.Available) + ' / ' + gib(data.Total) + ' · Emby ' + data.WorkingSet + ' MiB\n' +
            '交换 ' + gib(data.Swap) + ' / ' + gib(data.SwapTotal) + ' · ' + data.SwapRate + ' MiB/s · PSI ' + data.Stall + '%\n' : '') +
            '插件缓存 ' + data.Downloads + ' / ' + data.Settings.Downloads + ' 路 · 转码 ' +
            data.Transcodes + ' / ' + data.Settings.Transcodes + ' 路';
        if (!loaded || !$('nasAdmin').open) {
            for (const key of fields) $('nas' + key)[key === 'Enabled' ? 'checked' : 'value'] = data.Settings[key];
            loaded = true;
        }
    }
    async function refresh() {
        if (!client || pending) return;
        const api = pending = client;
        try {
            const data = await call(api, {Action: 'status'});
            if (api === client) render(data);
        } catch (_) {
            if (api === client) $('nasState').textContent = 'NAS 监测不可用 · 已缓存片段可继续播放';
        } finally { if (pending === api) pending = null; }
    }
    $('saveGuard').onclick = async () => {
        const api = client;
        const Settings = {Enabled: $('nasEnabled').checked};
        for (const key of fields.slice(1)) {
            const input = $('nas' + key);
            if (!input.value || !input.reportValidity()) return input.focus();
            Settings[key] = Number(input.value);
        }
        if (Settings.Critical * 2 >= Settings.Reserve) {
            $('guardResult').textContent = '危险线必须低于预警线的一半。';
            return;
        }
        $('saveGuard').disabled = true;
        try {
            const status = await call(api, {Action: 'save', Settings});
            if (api !== client) return;
            render(status);
            $('guardResult').textContent = '已保存，对所有多画面客户端生效。';
        } catch (e) { $('guardResult').textContent = e.message; }
        finally { $('saveGuard').disabled = false; }
    };
    function connect(api) {
        for (const lease of leases) lease.release();
        client = api;
        scope = null;
        pending = null;
        lastLevel = 0;
        loaded = false;
        $('nasMetrics').hidden = $('nasAdmin').hidden = true;
        $('nasAdmin').open = false;
        $('guardResult').textContent = $('nasMetrics').textContent = '';
        refresh();
    }
    function wait(signal) {
        return new Promise(resolve => {
            const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
            const timer = setTimeout(done, 2500 + Math.random() * 750);
            signal.addEventListener('abort', done, {once: true});
        });
    }
    async function acquire(Kind, signal, queued, stop) {
        const api = client, Ticket = uuid();
        const check = () => call(api, {Action: 'acquire', Ticket, Kind});
        const aborted = () => released || signal?.aborted || api !== client;
        let timer, released = false, granted = false;
        function release(batch) {
            if (released) return;
            released = true;
            clearTimeout(timer);
            leases.delete(lease);
            signal?.removeEventListener('abort', release);
            if (batch !== true && Kind !== 'direct') call(api, {Action: 'release', Ticket}).catch(() => {});
        }
        async function renew() {
            try {
                const data = await check();
                if (released) return;
                render(data);
                if (!data.Granted && stop) { release(); stop(); return; }
            } catch (_) { /* A temporary API outage should not interrupt active playback. */ }
            if (!released) timer = setTimeout(renew, Kind === 'stream' ? 20000 : 5000);
        }
        const lease = {release, Ticket};
        // Register before the first POST. Closing a window can interrupt the
        // response after the server has already admitted this request.
        if (Kind !== 'direct') {
            leases.add(lease);
            signal?.addEventListener('abort', release, {once: true});
        }
        try {
            while (true) {
                if (aborted()) throw new DOMException('操作已取消', 'AbortError');
                const data = await check();
                granted = data?.Granted;
                if (aborted()) { release(); throw new DOMException('操作已取消', 'AbortError'); }
                if (data?.Level == null || typeof granted !== 'boolean') {
                    release();
                    throw new Error('NAS 保护接口不可用，请刷新播放器。');
                }
                render(data);
                if (granted) break;
                if (!queued) throw new Error(data.Level >= 2 ? 'NAS 内存保护中，请稍后再播放。' : '插件转码并发已满，请关闭闲置转码画面。');
                queued(data.Level >= 2 ? 'NAS 内存保护中，等待自动恢复…' : '正在等待服务器缓存或转码空位…');
                await wait(signal);
            }
            if (Kind !== 'direct') {
                timer = setTimeout(renew, Kind === 'stream' ? 20000 : 5000);
            }
            return lease;
        } catch (error) {
            release();
            throw error;
        }
    }
    setInterval(() => { if (lastLevel || !$('options').hidden) refresh(); }, 5000);
    window.addEventListener('pagehide', () => {
        if (leases.size > 1 && client) {
            const Tickets = Array.from(leases, l => l.Ticket);
            for (const lease of leases) lease.release(true);
            call(client, {Action: 'close', Tickets}).catch(() => {});
        } else for (const lease of leases) lease.release();
    });
    window.MWGuard = {connect, refresh, acquire, get scope() { return scope; }};
})();
