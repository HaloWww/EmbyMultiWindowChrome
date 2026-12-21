(() => {
    'use strict';
    const $ = id => document.getElementById(id);
    const root = new URL('../', location.href);
    const prefix = 'multiwindow:' + root.pathname + ':';
    const listeners = new Set();
    const defaultCacheMb = matchMedia('(pointer: coarse)').matches ? 128 : 512;
    const defaults = {
        controlsIdleSeconds: 2.5, previewWidth: 240, mediaCacheMode: 'memory', defaultMuted: true,
        mediaCacheLimitMb: defaultCacheMb, cacheTotalMb: 2048, cacheParallel: 2,
        cacheShrink: true, cacheStrategy: 'read', cacheDetails: true, deviceGuard: true, deviceMb: 0
    };
    function read(key, persistent = true) {
        try {
            return JSON.parse((persistent ? localStorage : sessionStorage).getItem(prefix + key));
        } catch (_) { return null; }
    }
    function write(key, value, persistent = true) {
        try {
            const storage = persistent ? localStorage : sessionStorage;
            if (value === null) storage.removeItem(prefix + key);
            else storage.setItem(prefix + key, JSON.stringify(value));
            return true;
        } catch (_) { return false; }
    }
    const savedSettings = read('settings');
    // Older versions persisted "off" and 128 MB even when the user only
    // changed an unrelated option. New opt-outs are recorded explicitly.
    if (savedSettings && (Object.hasOwn(savedSettings, 'clipCacheQuality') ||
        (savedSettings.mediaCacheMode === 'off' && !savedSettings.cacheChoice))) {
        delete savedSettings.clipCacheQuality;
        if (savedSettings.mediaCacheMode === 'off' && !savedSettings.cacheChoice) {
            delete savedSettings.mediaCacheMode;
            if (savedSettings.mediaCacheLimitMb === 128) delete savedSettings.mediaCacheLimitMb;
        }
        write('settings', savedSettings);
    }
    const preferences = {...defaults, ...savedSettings};
    const budget = window.MultiWindowCache;
    const cacheKeys = ['cacheTotalMb', 'cacheParallel', 'cacheShrink', 'cacheStrategy', 'cacheDetails', 'deviceGuard', 'deviceMb'];
    function syncBudget() {
        for (const key of cacheKeys) {
            const control = $(key);
            if (control.type === 'checkbox') control.checked = preferences[key] !== false;
            else {
                control.value = preferences[key];
                if (!control.value) control.value = defaults[key];
                preferences[key] = key === 'cacheStrategy' ? control.value : Number(control.value);
            }
        }
        budget.configure(preferences);
    }
    syncBudget();
    for (const key of cacheKeys) {
        const control = $(key);
        control.onchange = () => changeSettings({[key]: control.type === 'checkbox' ? control.checked : key === 'cacheStrategy' ? control.value : Number(control.value)});
    }
    $('cleanCache').onclick = () => {
        budget.clean();
        $('cleanResult').textContent = '已通知所有窗口清理闲置数据，保留循环和暂停的片段。';
    };
    function applySettings(values) {
        Object.assign(preferences, values);
        if (cacheKeys.some(key => key in values)) syncBudget();
        if (values.cacheShrink || values.cacheTotalMb || values.cacheStrategy) window.EmbyMultiWindowPlayer?.compact(false);
        const changes = {};
        for (const [key, newValue] of Object.entries(values)) changes[key] = {newValue};
        listeners.forEach(listener => listener(changes, 'sync'));
    }
    function changeSettings(values) {
        // A different window may have saved a layout since this one opened.
        const saved = write('settings', {...read('settings'), ...values});
        applySettings(values);
        if (!saved) player?.toast('设置已生效，但浏览器未允许保存');
    }
    // The shared player only needs a worker URL and per-browser preferences here.
    window.EmbyMultiWindowPlatform = {
        runtime: {getURL: name => new URL(name, location.href).href},
        storage: {
            sync: {get: async initial => ({...initial, ...preferences}), set: async values => changeSettings(values)},
            onChanged: {addListener: listener => listeners.add(listener)}
        }
    };

    const deviceId = read('device') || 'mw-' + Array.from(crypto.getRandomValues(new Uint32Array(4)),
        n => n.toString(16).padStart(8, '0')).join('');
    write('device', deviceId);
    let serverId, player, client, authKey;
    const namedPlayer = /^mw-[a-f0-9]{32}$/.test(window.name);
    const fromEmby = namedPlayer && location.hash === '#from-emby';
    const fromPlayer = namedPlayer && location.hash === '#from-player';
    let linked = false, targetKey, pending = Promise.resolve();
    let library = '', catalogRequest, searchTimer, startIndex, adding, hasHighlights = true;
    const selected = new Map();
    let applyingSelection = null;
    let receivedWhileEditing = false;
    const visible = new Map();
    const pageSize = 36;
    function makeClient({token, userId} = {}) {
        const api = {
            deviceId, token, userId,
            url(path, params = {}) {
                const url = new URL(path.replace(/^\/+/, ''), root);
                if (url.origin !== location.origin || !url.pathname.startsWith(root.pathname)) {
                    throw new Error('服务器路径无效');
                }
                for (const [key, value] of Object.entries(params)) {
                    if (value !== '' && value != null) url.searchParams.set(key, value);
                }
                return url.href;
            },
            async request(path, options = {}) {
                const headers = {
                    'X-Emby-Client': 'Emby Multi Window', 'X-Emby-Client-Version': '1.4.10',
                    'X-Emby-Device-Id': options.deviceId || deviceId,
                    'X-Emby-Device-Name': matchMedia('(pointer: coarse)').matches ? 'Mobile browser' : 'Web browser'
                };
                if (token) headers['X-Emby-Token'] = token;
                if (options.body) headers['Content-Type'] = 'application/json';
                const controller = new AbortController();
                const abort = () => controller.abort();
                const timer = setTimeout(abort, 25000);
                if (options.signal?.aborted) abort();
                options.signal?.addEventListener('abort', abort, {once: true});
                try {
                    const response = await fetch(api.url(path, options.params), {
                        headers, keepalive: !!options.keepalive, method: options.method || 'GET', signal: controller.signal,
                        mode: 'same-origin', redirect: 'error', cache: 'no-store',
                        body: options.body && JSON.stringify(options.body)
                    });
                    if (!response.ok) {
                        if (response.status === 401 && token && client === api && !options.optional) {
                            signOut('登录已失效，请重新登录。');
                        }
                        const message = response.status === 403 ? '当前账号没有访问权限。' :
                            response.status === 401 ? '请检查用户名和密码。' : '服务器请求失败（' + response.status + '）';
                        throw Object.assign(new Error(message), {status: response.status});
                    }
                    if (response.status === 204) return;
                    const data = await response.text();
                    return data ? JSON.parse(data) : undefined;
                } catch (error) {
                    if (options.signal?.aborted || error.status) throw error;
                    throw new Error('无法连接 Emby，请检查网络后重试。');
                } finally {
                    clearTimeout(timer);
                    options.signal?.removeEventListener('abort', abort);
                }
            }
        };
        return api;
    }

    function signOut(message = '') {
        const oldClient = client;
        window.MWGuard.connect(null);
        client = null;
        adding?.abort();
        catalogRequest?.abort();
        clearTimeout(searchTimer);
        player.clear();
        // Leaving a linked player must not log the original Emby tab out.
        if (!linked) {
            if (!message && oldClient) oldClient.request('Sessions/Logout', {method: 'POST'}).catch(() => {});
            for (const persistent of [true, false]) {
                if (read(authKey, persistent)?.token === oldClient?.token) write(authKey, null, persistent);
            }
        }
        forgetTarget();
        linked = false;
        $('connecting').hidden = true;
        $('picker').hidden = $('options').hidden = true;
        $('picker').inert = false;
        $('welcome').hidden = false;
        $('toast').classList.remove('visible');
        $('loginError').textContent = message;
        $('submitLogin').disabled = false;
        $('search').value = $('accountName').textContent = '';
        $('order').value = 'latest';
        library = '';
        selected.clear();
        clearCatalog();
        for (const id of ['results', 'libraries', 'selection']) $(id).replaceChildren();
    }

    function openCatalog(user, showPicker = true) {
        window.MWGuard.connect(client);
        $('accountName').textContent = user.Name;
        $('logout').textContent = linked ? '断开连接' : '退出登录';
        $('welcome').hidden = true;
        hasHighlights = true;
        if (showPicker) openPicker();
    }

    async function initLibraries() {
        const current = client;
        $('libraries').replaceChildren();
        function addLibrary(id, name) {
            const button = document.createElement('button');
            button.textContent = name;
            button.setAttribute('aria-pressed', String(library === id));
            button.onclick = () => {
                library = id;
                for (const tab of $('libraries').children) tab.setAttribute('aria-pressed', String(tab === button));
                loadPage();
            };
            $('libraries').append(button);
        }
        addLibrary('', '全部');
        try {
            const data = await current.request('Users/' + current.userId + '/Views');
            if (client !== current) return;
            for (const view of data.Items) {
                if (!['music', 'books', 'livetv', 'photos'].includes(view.CollectionType)) addLibrary(view.Id, view.Name);
            }
        } catch (_) { /* All videos remain available if the views endpoint is unavailable. */ }
    }

    function rememberTarget() {
        if (!linked || !client || !targetKey) return;
        try { localStorage.setItem(targetKey, window.name); } catch (_) { /* Private mode. */ }
    }
    function forgetTarget() {
        try {
            if (targetKey && localStorage.getItem(targetKey) === window.name) localStorage.removeItem(targetKey);
        } catch (_) { /* Private mode. */ }
        targetKey = null;
    }

    // Called only through a same-origin WindowProxy. Never persist the borrowed
    // credentials or place them in window.name, the player URL or a broadcast.
    async function receive({serverId: source, userId, token, itemId, positionTicks, extraWindow}) {
        if ((!fromEmby && !fromPlayer) || !serverId || source !== serverId || !userId || !token ||
            (client && (!linked || userId !== client.userId))) {
            throw new Error('播放器账号不同，请按住 Shift 新建窗口。');
        }
        if (client && token !== client.token) throw new Error('登录会话已改变，请重新打开多画面窗口。');
        if (!client) {
            const current = makeClient({token, userId});
            current.extraWindow = !!extraWindow;
            const user = await current.request('Users/' + encodeURIComponent(userId));
            if (String(user.Id) !== String(userId) || client) throw new Error('Emby 账号无法验证。');
            client = current;
            linked = true;
            // A standalone player's login may differ from the Emby Web tab's session.
            if (fromEmby) targetKey = 'multiwindow:target:' + location.pathname + ':' + serverId + ':' + userId;
            rememberTarget();
            openCatalog(user, !itemId);
        }
        if (!itemId) return;
        if (adding) throw new Error('正在准备其他影片，请稍后重试。');
        const items = player.items();
        if (items.some(slot => String(slot.item.Id) === String(itemId))) throw new Error('这部影片已在多画面中。');
        if (items.length >= 4) throw new Error('已满四路，请关闭一路或新建窗口。');
        const controller = adding = new AbortController();
        if (!$('picker').hidden) updateSelection();
        try {
            const payload = await window.MultiWindowPlayback.prepare(client, itemId, controller.signal);
            if (controller.signal.aborted) throw new Error('已取消加入。');
            if (Number.isSafeInteger(positionTicks) && positionTicks >= 0) {
                payload.startPositionTicks = positionTicks;
            }
            const keepDraft = !$('picker').hidden && (selectionChanged(items) || !$('options').hidden);
            if (!keepDraft) {
                if (!$('options').hidden) closeOptions();
                closePicker();
            }
            $('connecting').hidden = true;
            const joined = await player.add(payload);
            if (!joined || controller.signal.aborted) throw new Error('已取消加入。');
            if (keepDraft && !$('picker').hidden) receivedWhileEditing = true;
        } finally {
            adding = null;
            if (client && !$('picker').hidden) updateSelection();
        }
    }

    function enableEntry() {
        window.addEventListener('focus', rememberTarget);
        window.addEventListener('pagehide', forgetTarget);
        const timeout = setTimeout(() => {
            $('connecting').hidden = true;
            $('welcome').hidden = false;
            $('loginError').textContent = '未收到影片，请从 Emby 页面重试或在此登录。';
        }, 22000);
        window.EmbyMultiWindowReceive = data => {
            clearTimeout(timeout);
            const task = pending.then(() => receive(data));
            pending = task.catch(error => {
                if (!client) {
                    $('welcome').hidden = false;
                    $('loginError').textContent = error.message;
                } else {
                    if (!player.items().length && $('picker').hidden) openPicker();
                    player.toast(error.message || '影片添加失败。', 4800);
                }
            }).finally(() => { $('connecting').hidden = true; });
            return task;
        };
        window.opener?.postMessage('emby-multiwindow-ready', location.origin);
    }

    async function connect() {
        $('retry').hidden = true;
        $('loginError').textContent = '';
        $('serverName').textContent = '正在连接服务器…';
        try {
            const server = await makeClient().request('System/Info/Public');
            if (!server.Id) throw new Error('找不到 Emby 服务器。');
            serverId = server.Id;
            authKey = 'session:' + serverId;
            $('serverName').textContent = server.ServerName || 'Emby Server';
            if (fromEmby || fromPlayer) {
                // New tabs inherit a copy of the opener's sessionStorage. A
                // linked child only needs the in-memory handoff from its parent.
                if (fromPlayer) write(authKey, null, false);
                enableEntry();
                return;
            }
            const saved = read(authKey, false) || read(authKey);
            if (saved?.token && saved.userId) {
                const current = client = makeClient(saved);
                const user = await current.request('Users/' + encodeURIComponent(current.userId));
                if (current === client) openCatalog(user);
            }
        } catch (error) {
            if (error.status !== 401) {
                client = null;
                $('loginError').textContent = error.message;
                $('retry').hidden = false;
            }
        } finally {
            if (!window.EmbyMultiWindowReceive) {
                $('connecting').hidden = true;
                $('welcome').hidden = Boolean(client);
            }
            $('submitLogin').disabled = !serverId;
        }
    }

    $('login').onsubmit = async event => {
        event.preventDefault();
        if (!serverId || $('submitLogin').disabled) return;
        $('submitLogin').disabled = true;
        $('loginError').textContent = '';
        try {
            const result = await makeClient().request('Users/AuthenticateByName', {
                method: 'POST', body: {Username: $('username').value.trim(), Pw: $('password').value}
            });
            if (!result?.AccessToken || !result.User?.Id || result.ServerId && result.ServerId !== serverId) {
                throw new Error('登录信息无效，请重新连接服务器。');
            }
            const session = {userId: result.User.Id, token: result.AccessToken};
            const remember = $('remember').checked;
            write(authKey, null, !remember);
            if (!write(authKey, session, remember)) player.toast('浏览器未允许保存登录状态。');
            client = makeClient(session);
            $('password').value = '';
            openCatalog(result.User);
        } catch (error) {
            $('loginError').textContent = [400, 401, 403].includes(error.status) ?
                '无法登录，请检查账号、密码和访问权限。' : error.message;
        } finally { $('submitLogin').disabled = false; }
    };

    function imageFor(item, width) {
        const tag = item.ImageTags?.Primary;
        if (!tag) return null;
        const img = document.createElement('img');
        img.alt = '';
        img.loading = 'lazy';
        img.onerror = () => img.remove();
        img.src = client.url('Items/' + encodeURIComponent(item.Id) + '/Images/Primary',
            {MaxWidth: width, Quality: 85, Tag: tag, api_key: client.token});
        return img;
    }

    function title(item) {
        return [item.SeriesName, item.Name].filter(Boolean).join(' · ') || '未命名视频';
    }

    // Virtualize at page boundaries. Keep small metadata records so scrolling
    // back doesn't request the same Emby catalog or highlights again.
    const catalogIds = new Set(), highlights = new Set();
    let idleCatalog;
    const pageObserver = new IntersectionObserver(entries => {
        if ($('picker').hidden) return;
        for (const {target, isIntersecting} of entries) {
            if (!target.isConnected) continue;
            if (isIntersecting && !target.childElementCount) mountPage(target);
            if (!isIntersecting && target.childElementCount && target.offsetHeight &&
                !target.contains(document.activeElement)) {
                target.style.height = target.offsetHeight + 'px';
                for (const item of target.items) visible.delete(item.Id);
                target.replaceChildren();
            }
        }
    }, {root: $('catalog'), rootMargin: '600px 0px'});

    function mountPage(page) {
        page.style.height = '';
        for (const item of page.items) renderCard(item, page);
        updateBadges(Array.from(selected.keys()));
    }
    function clearCatalog() {
        clearTimeout(idleCatalog);
        clearTimeout(searchTimer);
        catalogRequest?.abort();
        catalogRequest = null;
        pageObserver.disconnect();
        catalogIds.clear();
        highlights.clear();
        visible.clear();
        $('results').replaceChildren();
        $('selection').replaceChildren();
        selected.clear();
    }
    window.addEventListener('mw-clean-idle', () => {
        if ($('picker').hidden && !adding) clearCatalog();
    });
    function renderCard(item, page) {
        const card = document.createElement('button');
        const name = title(item);
        card.className = 'film';
        card.title = name;
        card.innerHTML = '<span class="poster"><svg><use href="#playIcon"/></svg><span class="duration"></span>' +
            '<span class="badge"></span></span><span class="caption"></span>';
        card.querySelector('.caption').textContent = name;
        const seconds = Math.floor(item.RunTimeTicks / 1e7);
        if (seconds > 0) {
            const two = n => String(n).padStart(2, '0');
            card.querySelector('.duration').textContent = (seconds >= 3600 ? Math.floor(seconds / 3600) + ':' : '') +
                two(Math.floor(seconds / 60) % 60) + ':' + two(seconds % 60);
        }
        const image = imageFor(item, 480);
        if (image) card.querySelector('.poster').append(image);
        card.onclick = () => {
            if (adding) return;
            if (selected.has(item.Id)) selected.delete(item.Id);
            else if (selected.size === 4) return openOtherWindow(item.Id);
            else selected.set(item.Id, item);
            updateSelection();
        };
        visible.set(item.Id, card);
        page.append(card);
        if (highlights.has(item.Id)) markCard(card);
    }

    function selectionChanged(playing, ids = Array.from(selected.keys())) {
        return playing.length !== ids.length || playing.some((slot, i) => slot.item.Id !== ids[i]);
    }

    function updateBadges(ids) {
        for (const [id, card] of visible) {
            const index = ids.indexOf(id);
            const overflow = index < 0 && ids.length === 4;
            card.setAttribute('aria-pressed', String(index >= 0));
            card.classList.toggle('overflow', overflow);
            card.querySelector('.badge').textContent = overflow ? '↗ 分窗播放' : index < 0 ? '＋' : index + 1;
        }
    }
    function updateSelection() {
        const ids = Array.from(selected.keys());
        updateBadges(ids);
        $('selection').replaceChildren();
        for (let i = 0; i < 4; i++) {
            const id = ids[i];
            const item = selected.get(id);
            const node = document.createElement(item ? 'button' : 'span');
            node.textContent = i + 1;
            if (item) {
                const img = imageFor(item, 120);
                if (img) node.append(img);
                node.setAttribute('aria-label', '取消选择 ' + title(item));
                node.title = title(item);
                node.disabled = Boolean(adding);
                node.onclick = () => { selected.delete(id); updateSelection(); };
            }
            $('selection').append(node);
        }
        $('count').textContent = ids.length + ' / 4';
        $('watch').disabled = !ids.length || Boolean(adding);
        const playing = player.items();
        const changed = selectionChanged(playing, ids);
        const notice = $('selectionNotice');
        notice.hidden = !receivedWhileEditing || !changed;
        if (!notice.hidden) {
            const removed = playing.filter(slot => !selected.has(slot.item.Id)).map(slot => title(slot.item));
            notice.textContent = '已从 Emby 加入影片，保留了你的选择。' +
                (removed.length ? '应用后将关闭：' + removed.join('、') : '');
        }
        $('watch').querySelector('span').textContent = adding ? '准备中…' :
            !playing.length ? '开始播放' : changed ? '应用并播放' : '返回播放';
        $('cancel').title = changed ? '取消更改' : '关闭选片';
        $('cancel').setAttribute('aria-label', $('cancel').title);
        $('cancel').hidden = !player.items().length;
        $('preferences').disabled = Boolean(adding);
        $('openWindow').disabled = Boolean(adding);
    }

    function markCard(card) {
        const tag = document.createElement('span');
        tag.className = 'hasClips';
        tag.textContent = '↻ 片段';
        card.querySelector('.poster').append(tag);
    }
    async function markClips(items, signal) {
        if (!hasHighlights || !items.length) return;
        try {
            const data = await client.request('SegmentLoop/Highlights', {
                params: {ItemIds: items.map(item => item.Id).join(',')}, optional: true, signal
            });
            if (signal.aborted) return;
            for (const id of data.ItemIds || []) {
                const card = visible.get(String(id));
                highlights.add(String(id));
                if (card) markCard(card);
            }
        } catch (error) {
            // Segment Loop is optional. Older versions only expose per-item reads.
            if (!signal.aborted && [401, 403, 404].includes(error.status)) hasHighlights = false;
        }
    }

    async function loadPage(append = false) {
        if (!client) return;
        clearTimeout(searchTimer);
        catalogRequest?.abort();
        const request = catalogRequest = new AbortController();
        if (!append) {
            startIndex = 0;
            pageObserver.disconnect();
            catalogIds.clear();
            highlights.clear();
            visible.clear();
            $('catalog').scrollTop = 0;
            $('results').replaceChildren();
        }
        $('feedback').textContent = '正在加载…';
        $('more').hidden = true;
        const sort = $('order').value;
        const params = {
            Recursive: true, MediaTypes: 'Video', IsFolder: false, EnableImageTypes: 'Primary',
            ParentId: library, StartIndex: startIndex, Limit: pageSize, SearchTerm: $('search').value.trim(),
            SortBy: sort === 'name' ? 'SortName' : sort === 'recent' ? 'DatePlayed,SortName' : 'DateCreated,SortName',
            SortOrder: sort === 'name' ? 'Ascending' : 'Descending',
            Filters: sort === 'favorite' ? 'IsFavorite' : sort === 'recent' ? 'IsResumable' : ''
        };
        try {
            const data = await client.request('Users/' + client.userId + '/Items', {params, signal: request.signal});
            if (request.signal.aborted) return;
            const page = document.createElement('div');
            page.className = 'filmPage';
            page.items = [];
            for (const {Id, SeriesName, Name, ImageTags, RunTimeTicks} of data.Items) {
                if (catalogIds.has(Id)) continue;
                catalogIds.add(Id);
                page.items.push({Id, SeriesName, Name, ImageTags, RunTimeTicks});
            }
            if (page.items.length) {
                $('results').append(page);
                mountPage(page);
                pageObserver.observe(page);
            }
            startIndex += data.Items.length;
            $('feedback').textContent = catalogIds.size ? '' : '没有找到影片，请更换媒体库或搜索词。';
            $('more').textContent = '加载更多';
            $('more').hidden = !data.Items.length || startIndex >= data.TotalRecordCount || data.TotalRecordCount == null && data.Items.length < pageSize;
            updateSelection();
            markClips(data.Items, request.signal);
        } catch (error) {
            if (request.signal.aborted) return;
            $('feedback').textContent = error.message;
            $('more').hidden = false;
            $('more').textContent = '重新加载';
        }
    }

    function openPicker() {
        closePaneMenu();
        receivedWhileEditing = false;
        selected.clear();
        for (const {item} of player.items()) selected.set(item.Id, item);
        clearTimeout(idleCatalog);
        $('picker').hidden = false;
        if (!$('libraries').childElementCount) initLibraries();
        if (!catalogRequest) loadPage();
        $('grid').inert = $('windowTools').inert = true;
        updateSelection();
    }
    function closePicker() {
        clearTimeout(idleCatalog);
        idleCatalog = setTimeout(() => {
            if ($('picker').hidden && !adding) clearCatalog();
        }, 120000);
        $('grid').inert = $('windowTools').inert = false;
        $('picker').hidden = true;
        $('toast').classList.remove('visible');
        $('search').blur();
        $('stage').dispatchEvent(new Event('pointermove'));
    }
    async function openOtherWindow(itemId = null) {
        if (!client || adding) return;
        const current = client;
        try {
            await window.EmbyMultiWindowBridge.sendFromPicker({
                userId: current.userId, serverId, itemId, standalone: !linked || fromPlayer,
                getToken: () => current === client && current.token
            });
            if (current !== client) return;
            // Leave unsaved edits intact, including a first selection that has
            // not started playback. An unchanged group can keep playing in view.
            const items = player.items();
            if (!$('picker').hidden && $('options').hidden && items.length && !selectionChanged(items)) closePicker();
            player.toast(itemId == null ? '已新建播放窗口。' : '已在另一窗口播放。');
        } catch (error) {
            if (current === client) player.toast(error.message || '无法新建窗口，请重试。', 4800);
        }
    }
    // player.items() follows DOM order. Move existing tiles without recreating
    // videos, changing stream URLs or starting new playback sessions.
    function applyOrder(ids) {
        const tiles = Array.from(grid.children);
        const byId = new Map(player.items().map((slot, i) => [slot.item.Id, tiles[i]]));
        let before = null;
        for (const id of ids.slice().reverse()) {
            const tile = byId.get(id);
            if (!tile) continue; // An individual stream may have failed to join.
            if (tile.nextElementSibling !== before) {
                if (grid.moveBefore) grid.moveBefore(tile, before);
                else grid.insertBefore(tile, before);
            }
            before = tile;
        }
    }
    async function watch() {
        if (adding || !client || !selected.size) return;
        const controller = applyingSelection = adding = new AbortController();
        updateSelection();
        const existing = player.items();
        const ids = Array.from(selected.keys());
        const pending = ids.filter(id => !existing.some(slot => slot.item.Id === id));
        try {
            // Negotiate first so inaccessible replacements don't stop existing playback.
            const payloads = await Promise.all(pending.map(id =>
                window.MultiWindowPlayback.prepare(client, id, controller.signal)));
            if (controller.signal.aborted) return;
            for (const slot of existing) {
                if (!selected.has(slot.item.Id)) player.remove(slot.id);
            }
            closePicker();
            const joined = await Promise.allSettled(payloads.map(payload => player.add(payload)));
            if (controller.signal.aborted) return;
            applyOrder(ids);
            budget.panes();
            const failed = joined.find(result => result.status === 'rejected');
            if (failed) player.toast(failed.reason.message || '部分影片无法播放。', 4800);
        } catch (error) {
            if (!controller.signal.aborted) {
                player.toast(error.message, 4800);
                controller.abort();
            }
        } finally {
            applyingSelection = adding = null;
            if (client && !player.items().length && $('picker').hidden) openPicker();
            if (client && !$('picker').hidden) updateSelection();
        }
    }

    // One transient menu for the whole window. Actions always target its original tile.
    const grid = $('grid');
    grid.classList.toggle('pointing', matchMedia('(pointer: fine)').matches);
    const menu = $('paneMenu');
    const tools = $('windowTools');
    function alignTools() {
        const pane = grid.firstElementChild;
        if (!pane) return;
        const width = tools.offsetWidth;
        $('stage').style.setProperty('--tools-width', width + 18 + 'px');
        $('stage').classList.toggle('inline-tools', pane.clientWidth >= width + 242);
    }
    const toolSize = new ResizeObserver(alignTools);
    toolSize.observe(tools);
    toolSize.observe(grid);
    new MutationObserver(alignTools).observe(grid, {
        childList: true, attributes: true, attributeFilter: ['data-layout', 'style']
    });
    let menuTile = null;
    function activateTile(tile) {
        const active = grid.querySelector('.current-pane');
        if (active === tile) return;
        active?.classList.remove('current-pane');
        tile?.classList.add('current-pane');
    }
    function refreshPaneButtons() {
        if (menuTile && !menuTile.isConnected) closePaneMenu();
        if (menuTile) updateMoveButtons(menuTile);
        for (const tile of grid.querySelectorAll('.tile')) {
            if (tile.querySelector('.pane-more')) continue;
            const more = document.createElement('button');
            more.type = 'button';
            more.className = 'pane-more';
            more.textContent = '⋯';
            more.title = '更多操作';
            more.setAttribute('aria-label', '更多操作 · ' + tile.getAttribute('aria-label'));
            more.setAttribute('aria-controls', menu.id);
            more.setAttribute('aria-expanded', 'false');
            more.onclick = () => {
                if (menuTile === tile) return closePaneMenu(true);
                const rect = more.getBoundingClientRect();
                openPaneMenu(tile, rect.right, rect.top, true);
            };
            tile.querySelector('.controls').append(more);
        }
        // Keep the window action available even before a group fills up.
        $('nextWindow').hidden = !grid.childElementCount;
    }
    function closePaneMenu(restore = false) {
        if (!menuTile) return;
        const trigger = menuTile.querySelector('.pane-more');
        menuTile = null;
        menu.hidden = true;
        trigger.setAttribute('aria-expanded', 'false');
        if (restore && trigger.isConnected) trigger.focus({preventScroll: true});
    }
    function updateMoveButtons(tile) {
        menu.querySelector('[data-action="previous"]').disabled = !tile.previousElementSibling;
        menu.querySelector('[data-action="next"]').disabled = !tile.nextElementSibling;
    }
    function openPaneMenu(tile, x, y, above) {
        closePaneMenu();
        activateTile(tile);
        menuTile = tile;
        tile.querySelector('.pane-more').setAttribute('aria-expanded', 'true');
        $('paneName').textContent = tile.getAttribute('aria-label');
        const source = tile.querySelector('.segments select');
        const select = $('paneClip');
        select.replaceChildren(...Array.from(source.options, option => option.cloneNode(true)));
        select.value = source.value;
        select.parentElement.hidden = source.disabled;
        updateMoveButtons(tile);
        menu.querySelector('[data-action="zoom"]').disabled = !tile.querySelector('.embyPortraitFitToggle');
        menu.hidden = false;
        const left = above ? x - menu.offsetWidth : x;
        const top = above ? y - menu.offsetHeight - 4 : y;
        menu.style.left = Math.max(6, Math.min(left, innerWidth - menu.offsetWidth - 6)) + 'px';
        menu.style.top = Math.max(6, Math.min(top, innerHeight - menu.offsetHeight - 6)) + 'px';
        menu.scrollTop = 0;
        menu.querySelector('label:not([hidden]) select, button:enabled')?.focus({preventScroll: true});
    }
    $('paneClip').onchange = () => {
        const source = menuTile?.querySelector('.segments select');
        if (!source || source.disabled) return closePaneMenu();
        if (source.value === $('paneClip').value) return closePaneMenu(true);
        source.value = $('paneClip').value;
        closePaneMenu(true);
        if (source.selectedIndex >= 0) source.dispatchEvent(new Event('change', {bubbles: true}));
    };
    menu.onclick = event => {
        const action = event.target.dataset.action;
        if (!action || !menuTile) return;
        const tile = menuTile;
        closePaneMenu(action !== 'close');
        if (action === 'zoom') {
            const toggle = tile.querySelector('.embyPortraitFitToggle');
            if (toggle?.getAttribute('aria-expanded') === 'false') toggle.click();
            tile.querySelector('.embyPortraitFitClose')?.focus({preventScroll: true});
        }
        if (action === 'close') tile.querySelector('.close').click();
        if (action === 'settings') $('quickSettings').click();
        if (action === 'previous' || action === 'next') {
            tile.querySelector('.drag-handle').dispatchEvent(new KeyboardEvent('keydown', {
                key: action === 'previous' ? 'ArrowLeft' : 'ArrowRight'
            }));
        }
    };
    grid.addEventListener('contextmenu', event => {
        const tile = event.target.closest('.tile');
        if (!tile || event.shiftKey || event.target.closest('input, select, .embyPortraitFitPanel')) return;
        event.preventDefault();
        openPaneMenu(tile, event.clientX, event.clientY, false);
    });
    document.addEventListener('pointerdown', event => {
        if (menuTile && !menu.contains(event.target) &&
            event.target.closest('.pane-more') !== menuTile.querySelector('.pane-more')) closePaneMenu();
    }, true);
    document.addEventListener('focusin', event => {
        if (!menuTile || menu.contains(event.target) || event.target === menuTile.querySelector('.pane-more')) return;
        // Returning from Emby can restore focus to the first tile without a
        // relatedTarget. Keep the open menu anchored to the original tile.
        if (!event.relatedTarget && grid.contains(event.target)) {
            menu.querySelector('label:not([hidden]) select, button:enabled')?.focus({preventScroll: true});
        } else closePaneMenu();
    });
    window.addEventListener('resize', () => closePaneMenu());
    for (const name of ['pointermove', 'pointerdown', 'focusin']) {
        grid.addEventListener(name, event => {
            if (menuTile || (name === 'pointermove' && (event.buttons || event.pointerType === 'touch'))) return;
            if (event.pointerType) grid.classList.toggle('pointing', event.pointerType !== 'touch');
            activateTile(event.target.closest('.tile'));
        });
    }
    grid.addEventListener('pointerleave', event => {
        if (event.pointerType === 'mouse' && !event.buttons && !menuTile &&
            !grid.querySelector(':focus-visible')) activateTile(null);
    });
    function closeOptions() {
        $('options').hidden = true;
        $('picker').inert = false;
        const inPlayer = $('picker').hidden;
        $('grid').inert = $('windowTools').inert = !inPlayer;
        (inPlayer ? $('quickSettings') : $('preferences')).focus();
    }
    function back() {
        if (!$('options').hidden) closeOptions();
        else if (!$('picker').hidden && player.items().length) {
            applyingSelection?.abort();
            closePicker();
        }
    }
    $('retry').onclick = connect;
    $('logout').onclick = () => { closeOptions(); signOut(); };
    $('more').onclick = () => loadPage(true);
    $('order').onchange = () => loadPage();
    $('search').oninput = () => {
        clearTimeout(searchTimer);
        catalogRequest?.abort();
        searchTimer = setTimeout(() => loadPage(), 320);
    };
    $('search').onkeydown = event => {
        if (event.key === 'Enter') { $('search').blur(); loadPage(); }
    };
    $('watch').onclick = watch;
    $('nextWindow').onclick = $('openWindow').onclick = $('optionsWindow').onclick = () => openOtherWindow();
    $('newWindow').onclick = $('empty').onclick = event => {
        if (!client || adding) return;
        if (event.shiftKey) openOtherWindow();
        else openPicker();
    };
    $('cancel').onclick = $('done').onclick = back;
    $('quickSettings').onclick = $('preferences').onclick = () => {
        closePaneMenu();
        $('grid').inert = $('windowTools').inert = true;
        $('options').hidden = false;
        budget.render();
        window.MWGuard.refresh();
        $('picker').inert = true;
        $('done').focus();
    };
    $('options').onclick = event => { if (event.target === $('options')) closeOptions(); };
    // Handle the top overlay before the zoom editor's document capture listener.
    window.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || event.isComposing) return;
        const optionsOpen = !$('options').hidden;
        const pickerOpen = !$('picker').hidden;
        if (menu.hidden && !optionsOpen && !pickerOpen) return;
        event.stopImmediatePropagation();
        if (event.repeat) return;
        if (pickerOpen && !optionsOpen && event.target === $('search') && $('search').value) return;
        event.preventDefault();
        if (!menu.hidden) closePaneMenu(true);
        else back();
    }, true);
    document.addEventListener('keydown', event => {
        if (!$('picker').hidden || !$('welcome').hidden || !$('options').hidden || !menu.hidden) event.stopImmediatePropagation();
    });
    $('defaultMuted').checked = preferences.defaultMuted !== false;
    $('defaultMuted').onchange = () => changeSettings({defaultMuted: $('defaultMuted').checked});
    window.addEventListener('storage', event => {
        if (event.key !== prefix + 'settings') return;
        // Loop caching and sound defaults apply across groups. Each window
        // keeps its own layout and each running video keeps its mute state.
        const saved = {...defaults, ...read('settings')};
        const changes = {};
        for (const key of ['defaultMuted', 'mediaCacheMode', 'mediaCacheLimitMb', ...cacheKeys]) {
            if (saved[key] !== preferences[key]) changes[key] = saved[key];
        }
        if (!Object.keys(changes).length) return;
        applySettings(changes);
        $('defaultMuted').checked = preferences.defaultMuted !== false;
        if (!$('cache').disabled) $('cache').value = preferences.mediaCacheMode === 'memory' ? preferences.mediaCacheLimitMb : 0;
    });
    for (const key of ['controlsIdleSeconds', 'previewWidth']) {
        $(key).value = preferences[key];
        $(key).onchange = () => changeSettings({[key]: Number($(key).value)});
    }
    $('cache').value = preferences.mediaCacheMode === 'memory' ? preferences.mediaCacheLimitMb : 0;
    $('cache').onchange = () => {
        const limit = Number($('cache').value);
        changeSettings(limit ? {mediaCacheMode: 'memory', mediaCacheLimitMb: limit, cacheChoice: true} :
            {mediaCacheMode: 'off', cacheChoice: true});
    };
    window.addEventListener('multiwindowchange', () => {
        refreshPaneButtons();
        if (client && !adding && !player.items().length && $('picker').hidden) openPicker();
    });
    window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
    document.addEventListener('DOMContentLoaded', () => {
        player = window.EmbyMultiWindowPlayer;
        $('grid').inert = $('windowTools').inert = true;
        if (!player || !window.MultiWindowPlayback) {
            $('connecting').hidden = true;
            $('welcome').hidden = false;
            $('serverName').textContent = '播放器加载失败，请刷新页面。';
            return;
        }
        if (!player.canCache()) {
            $('cacheNote').textContent = '当前浏览器无法缓存片段。若需要在线循环，请手动关闭缓存。';
        } else if (!window.Hls?.isSupported?.()) {
            $('cacheNote').textContent = '当前浏览器只支持缓存兼容的 MP4 原片片段。未缓存成功时只播放一遍。';
        }
        connect();
    });
})();
