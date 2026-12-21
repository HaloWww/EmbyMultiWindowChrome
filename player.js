(function (web, chrome) {
    'use strict';

    // Keep the extension API local. Chrome on mobile may expose window.chrome
    // without any extension APIs, and the userscript supplies its own shim.
    if (web) {
        chrome = window.EmbyMultiWindowPlatform;
    }
    var MAX_SLOTS = 4;
    var PROGRESS_INTERVAL_MS = 10000;
    var DEFAULT_CONTROLS_IDLE_MS = 2500;
    var MIN_CONTROLS_IDLE_MS = 500;
    var MAX_CONTROLS_IDLE_MS = 30000;
    var CLIP_CACHE_GUARD_SECONDS = 30;
    var CLIP_CACHE_MAX_GUARD_SECONDS = 60;
    var CLIP_READY_TIMEOUT_MS = 12000;
    var LOOP_SEEK_TIMEOUT_MS = 5000;
    var MSE_TARGET_BUFFER_BYTES = 48 * 1024 * 1024;
    var DIAGNOSTIC_ENDPOINT = 'http://127.0.0.1:47831/v1/logs';
    var DIAGNOSTIC_FLUSH_MS = 250;
    var DIAGNOSTIC_REQUEST_TIMEOUT_MS = 3000;
    var DIAGNOSTIC_RETRY_MS = 5000;
    var DIAGNOSTIC_MAX_QUEUE = 1000;
    var PENDING_PREFIX = 'embyMultiWindow.pending.';
    var DEFAULT_MEDIA_CACHE_LIMIT_MB = web ? 512 : 4096;
    var MIN_MEDIA_CACHE_LIMIT_MB = web ? 32 : 256;
    var MAX_MEDIA_CACHE_LIMIT_MB = 16384;
    var MEDIA_CACHE_LIMIT_VERSION = 2;
    var stage = document.getElementById('stage');
    var grid = document.getElementById('grid');
    var empty = document.getElementById('empty');
    var toast = document.getElementById('toast');
    var newWindowButton = document.getElementById('newWindow');
    var fullscreenButton = document.getElementById('fullscreen');
    var windowTools = document.getElementById('windowTools');
    // Keep the toolbar out of the picture until a mouse approaches the top.
    stage.classList.toggle('toolbar-away', !!window.matchMedia?.('(pointer: fine)').matches);
    var fullscreenDisplay = window.matchMedia && window.matchMedia('(display-mode: fullscreen)');
    var layoutControl = document.getElementById('layoutControl');
    var layoutMode = document.getElementById('layoutMode');
    var touchPlayer = web || !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
    stage.classList.toggle('touch-player', touchPlayer);
    var slots = new Map();
    var cacheBudget = web && window.MultiWindowCache;
    var memoryGuard = web && window.MWGuard;
    function releaseStreamLease(slot) {
        slot.streamGuard?.abort();
        slot.streamGuard = null;
    }
    var encodingStops = new WeakMap();
    var playerWindowIdPromise = !web && chrome.windows.getCurrent().then(function (windowInfo) {
        return windowInfo.id;
    });
    var dragState = null;
    var diagnosticSessionId = (crypto.randomUUID ?
        crypto.randomUUID() : Date.now().toString(36) +
        Math.random().toString(36).slice(2));
    var diagnosticQueue = [];
    var diagnosticFlushTimer = null;
    var diagnosticRetryAt = 0;
    var diagnosticFlushInFlight = false;
    var diagnosticFetch = window.fetch.bind(window);

    function diagnosticSafeUrl(value) {
        if (!value) {
            return '';
        }
        try {
            var url = new URL(String(value), location.href);
            [
                'api_key',
                'X-Emby-Token',
                'token',
                'auth',
                'Authorization'
            ].forEach(function (name) {
                if (url.searchParams.has(name)) {
                    url.searchParams.set(name, '[redacted]');
                }
            });
            return url.href;
        } catch (error) {
            return String(value).replace(
                /((?:api_key|token|auth)=)[^&\s]+/ig,
                '$1[redacted]'
            );
        }
    }

    function diagnosticError(error) {
        if (!error) {
            return null;
        }
        return {
            name: error.name || '',
            message: error.message || String(error),
            stack: error.stack ? String(error.stack).slice(0, 4000) : ''
        };
    }

    function diagnosticFragment(fragment) {
        if (!fragment) {
            return null;
        }
        return {
            sn: fragment.sn,
            level: fragment.level,
            type: fragment.type || '',
            start: Number.isFinite(Number(fragment.start)) ?
                Number(Number(fragment.start).toFixed(3)) : null,
            duration: Number.isFinite(Number(fragment.duration)) ?
                Number(Number(fragment.duration).toFixed(3)) : null,
            url: diagnosticSafeUrl(fragment.url)
        };
    }

    function diagnosticRanges(ranges) {
        var result = [];
        if (!ranges) {
            return result;
        }
        for (var index = 0; index < ranges.length && index < 12; index += 1) {
            try {
                result.push([
                    Number(ranges.start(index).toFixed(3)),
                    Number(ranges.end(index).toFixed(3))
                ]);
            } catch (error) {
                break;
            }
        }
        return result;
    }

    function diagnosticSlotState(slot) {
        var video = slot && slot.video;
        var quality = null;
        try {
            quality = video && video.getVideoPlaybackQuality ?
                video.getVideoPlaybackQuality() : null;
        } catch (error) {}
        var hls = slot && slot.hls;
        var controller = hls && hls.streamController;
        var fragment = controller && controller.fragCurrent;
        return {
            slotId: slot && slot.id || '',
            itemId: slot && slot.item && slot.item.Id || '',
            itemName: slot && slot.item &&
                (slot.item.Name || slot.item.OriginalTitle) || '',
            currentTime: video ? Number((video.currentTime || 0).toFixed(3)) : 0,
            duration: video && Number.isFinite(video.duration) ?
                Number(video.duration.toFixed(3)) : null,
            paused: video ? !!video.paused : null,
            seeking: video ? !!video.seeking : null,
            readyState: video ? video.readyState : null,
            networkState: video ? video.networkState : null,
            buffered: diagnosticRanges(video && video.buffered),
            seekable: diagnosticRanges(video && video.seekable),
            videoWidth: video ? video.videoWidth : 0,
            videoHeight: video ? video.videoHeight : 0,
            totalFrames: quality ? quality.totalVideoFrames : null,
            droppedFrames: quality ? quality.droppedVideoFrames : null,
            hlsVersion: window.Hls && Hls.version || '',
            hlsState: controller && controller.state || '',
            hlsLoading: hls ? !!hls.loadingEnabled : null,
            hlsBuffering: hls ? !!hls.bufferingEnabled : null,
            fragment: diagnosticFragment(fragment),
            cacheReady: !!(slot && slot.clipCacheReady),
            cacheLoading: !!(slot && slot.clipCacheLoading),
            cacheBytes: slot && slot.mediaCacheBytes || 0,
            cacheEntries: slot && slot.mediaCache ?
                slot.mediaCache.size : 0,
            cacheHits: slot && slot.cacheHits || 0,
            cacheNetworkLoads: slot && slot.cacheNetworkLoads || 0,
            lastCacheHitAgeMs: slot && slot.lastCacheHitAt ?
                Math.round(performance.now() - slot.lastCacheHitAt) : null,
            activeSegment: slot && slot.activeSegment ? {
                id: slot.activeSegment.id,
                name: slot.activeSegment.name,
                startMs: slot.activeSegment.startMs,
                endMs: slot.activeSegment.endMs
            } : null,
            playbackPhase: slot && slot.playbackPhase || '',
            lastHlsError: slot && slot.lastHlsError || null
        };
    }

    function scheduleDiagnosticFlush(delay) {
        if (diagnosticFlushTimer) {
            return;
        }
        diagnosticFlushTimer = setTimeout(function () {
            diagnosticFlushTimer = null;
            flushDiagnosticLogs();
        }, delay == null ? DIAGNOSTIC_FLUSH_MS : delay);
    }

    function diagnosticLog(eventName, data, level) {
        // The desktop diagnostic collector belongs to the extension only.
        if (web) { return; }
        diagnosticQueue.push({
            timestamp: new Date().toISOString(),
            sessionId: diagnosticSessionId,
            page: location.href,
            level: level || 'info',
            event: eventName,
            data: data || {}
        });
        if (diagnosticQueue.length > DIAGNOSTIC_MAX_QUEUE) {
            diagnosticQueue.splice(
                0,
                diagnosticQueue.length - DIAGNOSTIC_MAX_QUEUE
            );
        }
        scheduleDiagnosticFlush();
    }

    function diagnosticHlsEvent(slot, eventName, data, level) {
        if (web) { return; }
        var stats = data && data.stats;
        diagnosticLog(eventName, {
            fragment: diagnosticFragment(data && data.frag),
            part: data && data.part ? {
                index: data.part.index,
                start: data.part.start,
                duration: data.part.duration
            } : null,
            details: String(data && data.details || ''),
            type: String(data && data.type || ''),
            parent: String(data && data.parent || ''),
            fatal: !!(data && data.fatal),
            reason: String(data && data.reason || ''),
            bytes: data && data.payload && data.payload.byteLength ||
                data && data.data && data.data.byteLength ||
                stats && (stats.loaded || stats.total) || 0,
            stats: stats ? {
                loaded: stats.loaded || 0,
                total: stats.total || 0,
                loadingStart: stats.loading && stats.loading.start || 0,
                loadingFirst: stats.loading && stats.loading.first || 0,
                loadingEnd: stats.loading && stats.loading.end || 0,
                parsingStart: stats.parsing && stats.parsing.start || 0,
                parsingEnd: stats.parsing && stats.parsing.end || 0,
                bufferingStart: stats.buffering && stats.buffering.start || 0,
                bufferingEnd: stats.buffering && stats.buffering.end || 0
            } : null,
            error: diagnosticError(data && data.error),
            httpStatus: data && data.response && data.response.code ||
                data && data.networkDetails && data.networkDetails.status || null,
            state: diagnosticSlotState(slot)
        }, level);
    }

    function flushDiagnosticLogs() {
        if (!diagnosticQueue.length || diagnosticFlushInFlight) {
            return;
        }
        if (Date.now() < diagnosticRetryAt) {
            scheduleDiagnosticFlush(diagnosticRetryAt - Date.now());
            return;
        }
        // Chrome limits keepalive request bodies. Keep each batch small enough
        // to survive a window close while still preserving detailed snapshots.
        var batch = diagnosticQueue.splice(0, 20);
        diagnosticFlushInFlight = true;
        var requestController = new AbortController();
        var requestTimer = setTimeout(function () {
            requestController.abort();
        }, DIAGNOSTIC_REQUEST_TIMEOUT_MS);
        diagnosticFetch(DIAGNOSTIC_ENDPOINT, {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify(batch),
            cache: 'no-store',
            credentials: 'omit',
            keepalive: true,
            signal: requestController.signal
        }).then(function (response) {
            if (!response.ok) {
                throw new Error('diagnostic collector HTTP ' + response.status);
            }
            diagnosticRetryAt = 0;
        }).catch(function () {
            diagnosticQueue = batch.concat(diagnosticQueue).slice(
                -DIAGNOSTIC_MAX_QUEUE
            );
            diagnosticRetryAt = Date.now() + DIAGNOSTIC_RETRY_MS;
        }).finally(function () {
            clearTimeout(requestTimer);
            diagnosticFlushInFlight = false;
            if (diagnosticQueue.length) {
                scheduleDiagnosticFlush(
                    diagnosticRetryAt ?
                        Math.max(0, diagnosticRetryAt - Date.now()) :
                        DIAGNOSTIC_FLUSH_MS
                );
            }
        });
    }

    function flushDiagnosticLogsOnPageHide() {
        if (!diagnosticQueue.length || !navigator.sendBeacon) {
            flushDiagnosticLogs();
            return;
        }
        while (diagnosticQueue.length) {
            var batch = diagnosticQueue.splice(0, 20);
            var accepted = navigator.sendBeacon(
                DIAGNOSTIC_ENDPOINT,
                new Blob([JSON.stringify(batch)], {type: 'text/plain;charset=UTF-8'})
            );
            if (!accepted) {
                diagnosticQueue = batch.concat(diagnosticQueue).slice(
                    -DIAGNOSTIC_MAX_QUEUE
                );
                break;
            }
        }
    }
    diagnosticLog('player-start', {
        extensionVersion: !web && chrome.runtime.getManifest ?
            chrome.runtime.getManifest().version : '',
        hlsVersion: window.Hls && Hls.version || '',
        userAgent: navigator.userAgent
    });
    var draining = false;
    var drainAgain = false;
    var controlsTimer = null;
    var sliderPointers = new Map();
    var keyboardControl = null;
    var toastTimer = null;
    var settingsReadyPromise = null;
    var settings = {
        previewWidth: 280,
        controlsIdleMs: DEFAULT_CONTROLS_IDLE_MS,
        playerLayout: 'auto',
        defaultMuted: touchPlayer,
        mediaCacheMode: 'memory',
        mediaCacheLimitMb: DEFAULT_MEDIA_CACHE_LIMIT_MB
    };

    function clampMediaCacheLimit(value) {
        return Math.max(MIN_MEDIA_CACHE_LIMIT_MB,
            Math.min(MAX_MEDIA_CACHE_LIMIT_MB,
                Number(value) || DEFAULT_MEDIA_CACHE_LIMIT_MB));
    }

    function clampControlsIdleMs(seconds) {
        var milliseconds = Number(seconds) * 1000;
        if (!Number.isFinite(milliseconds)) {
            milliseconds = DEFAULT_CONTROLS_IDLE_MS;
        }
        return Math.max(
            MIN_CONTROLS_IDLE_MS,
            Math.min(
                MAX_CONTROLS_IDLE_MS,
                Math.round(milliseconds / 500) * 500
            )
        );
    }

    function showToast(message, duration) {
        toast.textContent = message;
        toast.classList.add('visible');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(function () {
            toast.classList.remove('visible');
        }, duration || 3600);
    }

    function formatTime(seconds) {
        seconds = Math.max(0, Math.floor(Number(seconds) || 0));
        var hours = Math.floor(seconds / 3600);
        var minutes = Math.floor(seconds % 3600 / 60);
        var secs = seconds % 60;
        return (hours ? hours + ':' + String(minutes).padStart(2, '0') : String(minutes)) +
            ':' + String(secs).padStart(2, '0');
    }

    function setPlaybackStatus(slot, phase, message) {
        if (!slot || !slot.status) {
            return;
        }
        clearTimeout(slot.statusHideTimer);
        slot.statusHideTimer = null;
        slot.playbackPhase = phase || '';
        slot.status.hidden = false;
        slot.status.textContent = message || '';
        if (slot.status.dataset) {
            slot.status.dataset.phase = slot.playbackPhase;
        }
    }

    function showTransientPlaybackStatus(slot, phase, message, duration) {
        setPlaybackStatus(slot, phase, message);
        slot.statusHideTimer = setTimeout(function () {
            if (slot.playbackPhase !== phase) {
                return;
            }
            slot.status.hidden = true;
            slot.playbackPhase = '';
            if (slot.status.dataset) {
                slot.status.dataset.phase = '';
            }
            slot.statusHideTimer = null;
        }, duration || 1800);
    }

    function bufferedRangeAt(video, seconds) {
        var ranges = video && video.buffered;
        if (!ranges || !Number.isFinite(seconds)) {
            return null;
        }
        for (var index = 0; index < ranges.length; index += 1) {
            var start = ranges.start(index);
            var end = ranges.end(index);
            if (seconds >= start - 0.05 && seconds < end - 0.05) {
                return {
                    start: start,
                    end: end,
                    ahead: Math.max(0, end - seconds)
                };
            }
        }
        return null;
    }

    function clipBufferSettings(slot) {
        var segment = slot && slot.activeSegment;
        var duration = segment ?
            Math.max(1, (segment.endMs - segment.startMs) / 1000) : 12;
        var source = slot && slot.mediaSource || {};
        var streamBitrate = (source.MediaStreams || []).reduce(function (
            total,
            stream
        ) {
            return total + (Number(stream.BitRate) || 0);
        }, 0);
        var bitrate = Number(source.Bitrate) || streamBitrate;
        var durationTarget = Math.min(20, Math.max(12, duration + 3));
        var byteTargetSeconds = bitrate > 0 ?
            MSE_TARGET_BUFFER_BYTES * 8 / bitrate : durationTarget;
        var forward = Math.max(6, Math.min(durationTarget, byteTargetSeconds));
        var back = Math.max(3, Math.min(8, forward / 2));
        return {
            maxBufferLength: forward,
            maxMaxBufferLength: Math.min(26, Math.max(12, forward + 6)),
            backBufferLength: back,
            maxBufferSize: MSE_TARGET_BUFFER_BYTES
        };
    }

    function createHlsConfig(slot, startPositionSeconds) {
        var hlsConfig = {
            manifestLoadingTimeOut: 20000,
            debug: false,
            testBandwidth: false,
            // Keep TS demuxing and MP4 remuxing off the playback/UI thread.
            // The worker is packaged with the extension, so it does not
            // depend on a blob URL or remote code.
            enableWorker: true,
            workerPath: chrome.runtime.getURL('hls.worker.js'),
            loader: slot.mediaCacheEnabled ?
                createMemoryLoaderClass(slot) : Hls.DefaultConfig.loader,
            emeEnabled: false
        };
        if (Number.isFinite(Number(startPositionSeconds)) &&
            Number(startPositionSeconds) >= 0) {
            // Start on the selected clip instead of downloading from the
            // beginning and then aborting that request with a second seek.
            hlsConfig.startPosition = Number(startPositionSeconds);
        }
        if (slot.forceClipCache) {
            if (slot.clipOfflinePlaylist) {
                hlsConfig.timelineOffset = slot.clipOfflinePlaylist.start;
            }
            // The raw HLS fragments stay in our ArrayBuffer cache. MSE has a
            // separate Chrome quota, so size the decoded window by bitrate
            // and let evicted fragments be re-appended from memory.
            var bufferSettings = clipBufferSettings(slot);
            hlsConfig.maxBufferLength = bufferSettings.maxBufferLength;
            hlsConfig.maxMaxBufferLength =
                bufferSettings.maxMaxBufferLength;
            hlsConfig.backBufferLength =
                bufferSettings.backBufferLength;
            hlsConfig.maxBufferSize = bufferSettings.maxBufferSize;
        } else {
            // Bound read-ahead for ordinary multi-pane HLS. Keep the back buffer for
            // online loops so short repeats don't seek back to the server.
            hlsConfig.backBufferLength = 20;
            hlsConfig.maxBufferLength = 15;
            hlsConfig.maxMaxBufferLength = 30;
            hlsConfig.maxBufferSize = MSE_TARGET_BUFFER_BYTES;
        }
        return hlsConfig;
    }

    function releaseMediaCache(slot) {
        slot.compacting?.abort();
        slot.compacting = null;
        slot.cacheBlocked = false;
        slot.rangePool = null;
        slot.ticket?.release();
        slot.ticket = null;
        if (slot.originalClip) {
            URL.revokeObjectURL(slot.originalClip.url);
            slot.originalClip = null;
        }
        slot.mediaCacheEnabled = false;
        if (slot.mediaCache) {
            slot.mediaCache.clear();
        }
        if (slot.mediaCacheInflight) {
            slot.mediaCacheInflight.clear();
        }
        slot.mediaCacheBytes = 0;
        slot.clipCacheBytes = 0;
        slot.clipCacheReady = false;
        slot.clipCacheProtectedKeys = null;
        slot.clipCacheWindow = null;
        slot.clipOfflinePlaylist = null;
        slot.lastHlsError = null;
    }

    function cancelLoopSeek(slot) {
        clearTimeout(slot.loopSeekTimer);
        slot.loopSeekTimer = null;
        slot.loopSeeking = false;
    }

    function removeMediaCacheEntry(slot, key) {
        var entry = slot.mediaCache && slot.mediaCache.get(key);
        if (!entry) {
            return;
        }
        slot.mediaCache.delete(key);
        slot.mediaCacheBytes -= entry.size || 0;
    }

    function trimMediaCache(slot, protectedKeys) {
        if (!slot.mediaCache) {
            return false;
        }
        while (slot.mediaCacheBytes > slot.mediaCacheLimitBytes &&
            slot.mediaCache.size) {
            var removableKey = Array.from(slot.mediaCache.keys()).find(function (key) {
                return !protectedKeys || !protectedKeys.has(key);
            });
            if (!removableKey) {
                return false;
            }
            removeMediaCacheEntry(slot, removableKey);
        }
        return slot.mediaCacheBytes <= slot.mediaCacheLimitBytes;
    }

    function canonicalMediaUrl(value) {
        try {
            var parsed = new URL(String(value || ''), location.href);
            parsed.hash = '';
            Array.from(parsed.searchParams.keys()).forEach(function (name) {
                if (['api_key', 'deviceid', 'mediasourceid', 'x-emby-token']
                    .includes(name.toLowerCase())) {
                    parsed.searchParams.delete(name);
                }
            });
            var sorted = Array.from(parsed.searchParams.entries())
                .sort(function (first, second) {
                    return first[0].localeCompare(second[0]) ||
                        first[1].localeCompare(second[1]);
                });
            parsed.search = '';
            sorted.forEach(function (entry) {
                parsed.searchParams.append(entry[0], entry[1]);
            });
            return parsed.href;
        } catch (error) {
            return String(value || '');
        }
    }

    function mediaCacheKey(context) {
        return canonicalMediaUrl(context.url) + '|bytes=' +
            (Number(context.rangeStart) || 0) + '-' +
            (Number(context.rangeEnd) || 0);
    }

    function fragmentMetadata(fragment, url) {
        var start = Number(fragment && fragment.start);
        var duration = Number(fragment && fragment.duration);
        start = Number.isFinite(start) ? start : 0;
        duration = Number.isFinite(duration) && duration > 0 ? duration : 0;
        return {
            url: url,
            start: start,
            duration: duration,
            end: start + duration
        };
    }

    function putMediaCache(slot, key, data, metadata, protectedKeys) {
        if (!slot.mediaCache || !(data instanceof ArrayBuffer)) {
            return false;
        }
        var previous = slot.mediaCache.get(key);
        if (previous) {
            removeMediaCacheEntry(slot, key);
        }
        var size = data.byteLength;
        if (!size || size > slot.mediaCacheLimitBytes) {
            if (previous) {
                slot.mediaCache.set(key, previous);
                slot.mediaCacheBytes += previous.size || 0;
            }
            return false;
        }
        // This is the immutable cache master. The HLS loader returns a copy
        // because the transmuxing worker transfers and detaches its input.
        slot.mediaCache.set(key, Object.assign({
            data: data,
            size: size
        }, metadata || {}));
        slot.mediaCacheBytes += size;
        if (!trimMediaCache(slot, protectedKeys)) {
            removeMediaCacheEntry(slot, key);
            if (previous) {
                slot.mediaCache.set(key, previous);
                slot.mediaCacheBytes += previous.size || 0;
            }
            return false;
        }
        return true;
    }

    function shouldCacheLoaderContext(slot, context) {
        return slot.mediaCacheEnabled &&
            context &&
            context.responseType === 'arraybuffer';
    }

    function createMemoryLoaderClass(slot) {
        var BaseLoader = Hls.DefaultConfig.loader;
        return function () {
            function MemoryLoader(config) {
                this.inner = new BaseLoader(config);
                this.stats = this.inner.stats;
                this.context = null;
                this.callbacks = null;
                this.cacheHit = false;
            }

            MemoryLoader.prototype.load = function (context, config, callbacks) {
                var loader = this;
                this.context = context;
                this.callbacks = callbacks;
                var offline = slot.mediaCacheEnabled && slot.clipOfflinePlaylist;
                if (offline && context.responseType === 'text' &&
                    canonicalMediaUrl(context.url) === canonicalMediaUrl(offline.url)) {
                    this.cacheHit = true;
                    var now = performance.now();
                    this.stats.loading.start = now;
                    this.stats.loading.first = now;
                    this.stats.loading.end = now;
                    this.stats.loaded = this.stats.total = offline.text.length;
                    queueMicrotask(function () {
                        if (loader.callbacks && !loader.stats.aborted) {
                            callbacks.onSuccess({url: context.url, data: offline.text, code: 200},
                                loader.stats, context, null);
                        }
                    });
                    return;
                }
                if (!shouldCacheLoaderContext(slot, context)) {
                    if (offline) {
                        failOfflineLoad(slot, loader, context, callbacks);
                        return;
                    }
                    this.inner.load(context, config, callbacks);
                    return;
                }
                var key = mediaCacheKey(context);
                var cached = slot.mediaCache.get(key);
                if (cached) {
                    slot.mediaCache.delete(key);
                    slot.mediaCache.set(key, cached);
                    this.cacheHit = true;
                    slot.cacheHits = (slot.cacheHits || 0) + 1;
                    slot.lastCacheHitAt = performance.now();
                    slot.lastCacheHitKey = key;
                    slot.lastCacheHitBytes = cached.size;
                    var now = performance.now();
                    this.stats.loading.start = now;
                    this.stats.loading.first = now;
                    this.stats.loading.end = now;
                    this.stats.loaded = cached.size;
                    this.stats.total = cached.size;
                    diagnosticLog('cache-hit', {
                        state: diagnosticSlotState(slot),
                        url: diagnosticSafeUrl(context.url),
                        rangeStart: Number(context.rangeStart) || 0,
                        rangeEnd: Number(context.rangeEnd) || 0,
                        bytes: cached.size
                    });
                    queueMicrotask(function () {
                        if (!loader.callbacks || loader.stats.aborted) {
                            return;
                        }
                        callbacks.onSuccess({
                            url: context.url,
                            // Give every HLS.js load its own buffer. Some
                            // demux/decode paths may retain or transfer the
                            // supplied ArrayBuffer; reusing the cache's master
                            // instance can leave later loops undecodable.
                            data: cached.data.slice(0),
                            code: 200
                        }, loader.stats, context, null);
                    });
                    return;
                }
                if (offline || slot.clipCacheReady) {
                    var missedUrl = canonicalMediaUrl(context.url);
                    slot.status.hidden = false;
                    slot.status.textContent = '内存缓存未命中：' +
                        missedUrl.replace(/^https?:\/\/[^/]+/i, '');
                    console.warn(
                        '[Emby Multi Window] clip cache miss after encoding stop:',
                        key
                    );
                    diagnosticLog('cache-miss-after-encoding-stop', {
                        state: diagnosticSlotState(slot),
                        url: diagnosticSafeUrl(context.url),
                        rangeStart: Number(context.rangeStart) || 0,
                        rangeEnd: Number(context.rangeEnd) || 0
                    }, 'error');
                    failOfflineLoad(slot, loader, context, callbacks);
                    return;
                }
                var wrappedCallbacks = Object.assign({}, callbacks, {
                    onSuccess: function (response, stats, loadedContext, networkDetails) {
                        var data = response && response.data;
                        if (slot.mediaCacheEnabled &&
                            data instanceof ArrayBuffer && data.byteLength &&
                            data.byteLength <= slot.mediaCacheLimitBytes) {
                            putMediaCache(
                                slot,
                                key,
                                // HLS.js transfers response.data to its Worker.
                                // Keep a separate, non-detached cache master.
                                data.slice(0),
                                fragmentMetadata(context.frag, context.url),
                                slot.clipCacheProtectedKeys
                            );
                        }
                        slot.cacheNetworkLoads = (slot.cacheNetworkLoads || 0) + 1;
                        diagnosticLog('cache-network-load', {
                            state: diagnosticSlotState(slot),
                            url: diagnosticSafeUrl(context.url),
                            rangeStart: Number(context.rangeStart) || 0,
                            rangeEnd: Number(context.rangeEnd) || 0,
                            bytes: data instanceof ArrayBuffer ?
                                data.byteLength : 0
                        });
                        callbacks.onSuccess(response, stats, loadedContext, networkDetails);
                    }
                });
                this.inner.load(context, config, wrappedCallbacks);
            };
            MemoryLoader.prototype.abort = function () {
                if (this.cacheHit) {
                    this.stats.aborted = true;
                    if (this.callbacks && this.callbacks.onAbort) {
                        this.callbacks.onAbort(this.stats, this.context, null);
                    }
                } else {
                    this.inner.abort();
                }
            };
            MemoryLoader.prototype.destroy = function () {
                this.callbacks = null;
                this.context = null;
                if (this.inner) {
                    this.inner.destroy();
                }
                this.inner = null;
            };
            MemoryLoader.prototype.getCacheAge = function () {
                return this.cacheHit ? 0 :
                    (this.inner.getCacheAge ? this.inner.getCacheAge() : null);
            };
            MemoryLoader.prototype.getResponseHeader = function (name) {
                return this.inner.getResponseHeader ?
                    this.inner.getResponseHeader(name) : null;
            };
            return MemoryLoader;
        }();
    }

    function failOfflineLoad(slot, loader, context, callbacks) {
        // An offline resource set must never silently restart a stopped encoder.
        loader.cacheHit = true;
        queueMicrotask(function () {
            if (!loader.callbacks || loader.stats.aborted) {
                return;
            }
            callbacks.onError({code: 0, text: '本地片段资源缺失'}, context, null, loader.stats);
            if (slot.clipCacheReady && !slot.recoveringCache && !slot.stopped) {
                slot.recoveringCache = true;
                restoreOnlinePlayback(slot, '内存资源缺失 · 正在恢复在线播放…')
                    .catch(function (error) {
                        setPlaybackStatus(slot, 'cache-recovery-failed', error.message);
                    }).finally(function () { slot.recoveringCache = false; });
            }
        });
    }

    if (new URLSearchParams(location.search).has('cacheTest') && !web) {
        window.__embyMultiWindowCacheTest = {
            createLoaderClass: createMemoryLoaderClass,
            release: releaseMediaCache,
            put: putMediaCache,
            plan: clipFragmentPlan,
            playbackFragment: clipPlaybackFragment,
            planWindow: clipCacheWindow,
            planCoversWindow: planCoversWindow,
            createCacheStream: createClipCacheStream,
            planStream: waitForClipFragmentPlan,
            fetchFragment: fetchClipFragment,
            cacheSegment: cacheActiveSegment,
            shouldUseHlsJs: shouldUseHlsJs,
            cacheKey: mediaCacheKey,
            parsePlaylist: parseMediaPlaylist,
            offlinePlaylist: createOfflinePlaylist,
            dependencies: clipPlanDependencies,
            restoreOnline: restoreOnlinePlayback,
            addPayload: addPayload,
            getSlots: function () { return Array.from(slots.values()); },
            bufferedRangeAt: bufferedRangeAt,
            bufferSettings: clipBufferSettings,
            hlsConfig: createHlsConfig,
            attachStream: attachStream,
            waitPlaybackReady: waitForClipPlaybackReady,
            restartLoop: restartSegmentLoop,
            finishLoopSeek: finishSegmentLoopSeek,
            transientStatus: showTransientPlaybackStatus,
            diagnosticState: diagnosticSlotState,
            diagnosticUrl: diagnosticSafeUrl
        };
    }

    function displayName(item) {
        var parts = [];
        if (item.SeriesName) {
            parts.push(item.SeriesName);
        }
        if (item.ParentIndexNumber != null && item.IndexNumber != null) {
            parts.push('S' + String(item.ParentIndexNumber).padStart(2, '0') +
                'E' + String(item.IndexNumber).padStart(2, '0'));
        }
        if (item.Name && !parts.includes(item.Name)) {
            parts.push(item.Name);
        }
        return parts.join(' · ') || item.Name || item.Id || '未知视频';
    }

    function normalizeSegment(segment, index) {
        return {
            id: String(segment.id || segment.Id || index + 1),
            name: segment.name || segment.Name || ('片段 ' + (index + 1)),
            startMs: Math.max(0, Number(segment.startMs != null ? segment.startMs : segment.StartMs) || 0),
            endMs: Math.max(0, Number(segment.endMs != null ? segment.endMs : segment.EndMs) || 0),
            order: Number(segment.order != null ? segment.order : segment.Order) || index + 1
        };
    }

    function postJson(url, body, keepalive) {
        return fetch(url, {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify(body),
            keepalive: !!keepalive
        }).then(function (response) {
            if (!response.ok) {
                throw new Error('HTTP ' + response.status);
            }
        });
    }

    function playbackReport(slot, eventName) {
        var video = slot.video;
        return {
            ItemId: slot.item.Id,
            MediaSourceId: slot.mediaSource.Id,
            PlaySessionId: slot.stream.playSessionId,
            PositionTicks: Math.max(0, Math.round(sourceTime(slot) * 10000000)),
            IsPaused: video.paused,
            IsMuted: video.muted,
            VolumeLevel: Math.round((video.volume == null ? 1 : video.volume) * 100),
            CanSeek: Number.isFinite(video.duration) && video.duration > 0,
            PlayMethod: slot.stream.playMethod,
            AudioStreamIndex: slot.mediaSource.DefaultAudioStreamIndex,
            SubtitleStreamIndex: slot.mediaSource.DefaultSubtitleStreamIndex == null ?
                -1 : slot.mediaSource.DefaultSubtitleStreamIndex,
            EventName: eventName || undefined
        };
    }

    function reportStart(slot) {
        if (slot.startReported || slot.stopped) {
            return;
        }
        slot.startReported = true;
        postJson(slot.endpoints.reportStart, playbackReport(slot)).catch(function (error) {
            console.warn('[Emby Multi Window] start report failed', error);
        });
    }

    function reportProgress(slot, eventName) {
        if (!slot.startReported || slot.stopped) {
            return;
        }
        postJson(slot.endpoints.reportProgress, playbackReport(slot, eventName || 'timeupdate'))
            .catch(function (error) {
                console.warn('[Emby Multi Window] progress report failed', error);
            });
    }

    function reportStopped(slot, keepalive) {
        if (slot.stopped) {
            return Promise.resolve();
        }
        slot.stopped = true;
        releaseStreamLease(slot);
        clearInterval(slot.progressTimer);
        var requests = [];
        if (slot.startReported) {
            requests.push(postJson(
                slot.endpoints.reportStopped,
                playbackReport(slot),
                keepalive
            ).catch(function () {}));
        }
        requests.push(stopActiveEncoding(slot, slot.stream, keepalive).catch(function () {}));
        return Promise.allSettled(requests);
    }

    function seek(video, milliseconds) {
        var seconds = Math.max(0, Number(milliseconds) / 1000 || 0);
        try {
            if (typeof video.fastSeek === 'function') {
                video.fastSeek(seconds);
            } else {
                video.currentTime = seconds;
            }
        } catch (error) {
            video.currentTime = seconds;
        }
    }

    function seekExact(video, milliseconds) {
        video.currentTime = Math.max(0, Number(milliseconds) / 1000 || 0);
    }

    // Local MP4 time starts at the preceding keyframe. Keep UI, loop
    // boundaries, server progress and handoff on the original timeline.
    function sourceTime(slot, localTime) {
        if (slot.preparingClipAt != null) return slot.preparingClipAt / 1000;
        return (Number.isFinite(localTime) ? localTime : slot.video.currentTime || 0) +
            (slot.originalClip ? slot.originalClip.offset : 0);
    }

    function seekSource(slot, ms) {
        seekExact(slot.video, ms - (slot.originalClip ? slot.originalClip.offset * 1000 : 0));
    }

    function localClip(slot) {
        return slot.originalClip || slot.clipOfflinePlaylist;
    }

    function layoutPreference(value) {
        return value === 'grid' || value === 'column' ? value : 'auto';
    }

    function currentLayout() {
        // Keep the preference separate from the orientation of this window.
        return settings.playerLayout === 'auto' ?
            (window.innerHeight > window.innerWidth ? 'column' : 'grid') : settings.playerLayout;
    }

    function updateGrid() {
        var count = slots.size;
        var layout = currentLayout();
        empty.hidden = count > 0;
        if (layoutControl && layoutMode) {
            layoutControl.hidden = count < 2;
            layoutMode.value = settings.playerLayout;
            stage.classList.toggle('has-layout-control', count >= 2);
        }
        grid.setAttribute('data-layout', layout);
        var columns = layout === 'column' || count <= 1 ? 1 : 2;
        var rows = Math.max(1, Math.ceil(count / columns));
        grid.style.gridTemplateColumns = 'repeat(' + columns + ', minmax(0, 1fr))';
        grid.style.gridTemplateRows = 'repeat(' + rows + ', minmax(0, 1fr))';
        if (!web) { document.title = '\u200b'; }
    }

    function notifyPlayerChange() {
        if (web) {
            revealControls();
            window.dispatchEvent(new Event('multiwindowchange'));
        } else {
            // Share occupancy, never the playback URLs or authentication data.
            var panes = Array.from(slots.values(), function (slot) {
                return {requestId: slot.id, itemId: String(slot.item.Id), origin: new URL(slot.endpoints.reportStart, location.href).origin};
            });
            playerWindowIdPromise.then(function (id) {
                return chrome.storage.session.set({['embyMultiWindow.panes.' + id]: panes});
            }).catch(function () {});
        }
    }

    function canCacheHls() {
        return !!(window.Hls && Hls.isSupported());
    }

    function canCacheOriginal(slot) {
        if (typeof EmbyOriginalClip === 'undefined' || typeof Blob !== 'function' ||
            typeof URL.createObjectURL !== 'function') return false;
        if (!slot) return true;
        return !!(slot.directStream && !isHlsStream(slot.directStream) && !slot.directPlaybackFailed &&
            !slot.originalClipFailed && /^(mp4|mov|m4v)$/i.test(slot.mediaSource?.Container));
    }

    function canCache() {
        return canCacheOriginal() || canCacheHls();
    }

    function clearDragState() {
        grid.querySelectorAll('.dragging,.drop-before,.drop-after').forEach(function (element) {
            element.classList.remove('dragging', 'drop-before', 'drop-after');
        });
        dragState = null;
    }

    function moveTile(tile, before) {
        // Preserve a playing video when the browser implements atomic DOM moves.
        if (grid.moveBefore) {
            grid.moveBefore(tile, before);
        } else {
            grid.insertBefore(tile, before);
        }
        notifyPlayerChange();
    }

    function markDropTarget(target) {
        grid.querySelectorAll('.drop-before,.drop-after').forEach(function (element) {
            element.classList.remove('drop-before', 'drop-after');
        });
        dragState.target = target === dragState.tile ? null : target;
        if (dragState.target) {
            var tiles = Array.from(grid.querySelectorAll('.tile'));
            // Dragging the first of two videos over the second should swap them.
            dragState.after = tiles.indexOf(dragState.tile) < tiles.indexOf(target);
            target.classList.add(dragState.after ? 'drop-after' : 'drop-before');
        }
    }

    function bindTouchSort(handle, tile) {
        // Safari does not always dispatch dragover on another <video>. Capture
        // pointer events on the handle and hit-test the tile underneath.
        handle.style.touchAction = 'none';
        handle.addEventListener('pointerdown', function (event) {
            if (!event.isPrimary || event.button !== 0 || dragState || slots.size < 2) { return; }
            handle.setPointerCapture(event.pointerId);
            dragState = {tile: tile, pointerId: event.pointerId};
            tile.classList.add('dragging');
        });
        handle.addEventListener('pointermove', function (event) {
            if (!dragState || event.pointerId !== dragState.pointerId) { return; }
            var element = document.elementFromPoint(event.clientX, event.clientY);
            var target = element && element.closest('#grid > .tile');
            if (target !== dragState.target) { markDropTarget(target); }
        });
        // A native fling after sorting can swallow the next tap on a zoom button.
        handle.addEventListener('touchmove', function (event) {
            if (dragState && dragState.tile === tile && event.cancelable) event.preventDefault();
        }, {passive: false});
        handle.addEventListener('pointerup', function (event) {
            if (dragState && event.pointerId === dragState.pointerId) { commitDragState(); }
        });
        handle.addEventListener('lostpointercapture', function (event) {
            if (dragState && event.pointerId === dragState.pointerId) { clearDragState(); }
        });
    }

    function commitDragState() {
        if (!dragState || !dragState.target || dragState.tile === dragState.target) {
            clearDragState();
            return false;
        }
        moveTile(
            dragState.tile,
            dragState.after ? dragState.target.nextSibling : dragState.target
        );
        clearDragState();
        showToast('已调整画面顺序');
        return true;
    }

    function moveTileByKeyboard(tile, direction) {
        var tiles = Array.from(grid.querySelectorAll('.tile'));
        var index = tiles.indexOf(tile);
        var nextIndex = index + direction;
        if (index < 0 || nextIndex < 0 || nextIndex >= tiles.length) {
            return;
        }
        moveTile(tile, direction < 0 ? tiles[nextIndex] : tiles[nextIndex].nextSibling);
        showToast('已调整画面顺序');
    }

    function destroyLoaders(slot) {
        if (slot.rangePlayer) {
            slot.rangePlayer.destroy();
            slot.rangePlayer = null;
        }
        if (slot.cancelHlsAttach) {
            slot.cancelHlsAttach();
            slot.cancelHlsAttach = null;
        }
        if (slot.hls) {
            try {
                slot.hls.destroy();
            } catch (error) {}
            slot.hls = null;
            slot.hlsMemoryLoaderEnabled = false;
        }
    }

    function destroyMedia(slot) {
        releaseStreamLease(slot);
        cacheBudget?.drop?.(slot);
        clearInterval(slot.progressTimer);
        clearInterval(slot.diagnosticTimer);
        clearTimeout(slot.videoDecodeTimer);
        clearTimeout(slot.waitingTimer);
        clearTimeout(slot.statusHideTimer);
        if (slot.metadataController) slot.metadataController.abort();
        cancelSegmentBoundaryMonitor(slot);
        cancelLoopSeek(slot);
        cancelClipCache(slot, false);
        destroyLoaders(slot);
        releaseMediaCache(slot);
        try {
            slot.video.pause();
            slot.video.removeAttribute('src');
            slot.video.load();
        } catch (error) {}
    }

    function streamMatches(first, second) {
        return !!first && !!second &&
            (first === second || first.url === second.url);
    }

    function isHlsStream(stream) {
        return !!stream && (!!stream.isHls ||
            /\.m3u8(?:$|[?#])/i.test(String(stream.url || '')));
    }

    function shouldUseHlsJs(slot, stream) {
        return isHlsStream(stream) &&
            (slot.mediaCacheEnabled ||
                !(slot.video.canPlayType('application/vnd.apple.mpegurl') ||
                    (web && slot.video.canPlayType('application/x-mpegURL'))));
    }

    function labelNetworkPlayback(slot) {
        if (!slot.activeSegment) return;
        if (settings.mediaCacheMode === 'off') setSegmentCacheLabel(slot, '在线', '正在在线循环');
        else setSegmentCacheLabel(slot, '在线单次', '当前一遍播放结束后暂停，避免重复读取服务器');
    }

    function detachStream(slot, preserveClipCache) {
        releaseStreamLease(slot);
        if (!preserveClipCache) {
            cancelClipCache(slot, false);
            slot.forceClipCache = false;
            labelNetworkPlayback(slot);
        }
        clearTimeout(slot.videoDecodeTimer);
        clearTimeout(slot.waitingTimer);
        clearTimeout(slot.statusHideTimer);
        cancelLoopSeek(slot);
        destroyLoaders(slot);
        if (!preserveClipCache) {
            releaseMediaCache(slot);
        }
        try {
            slot.video.pause();
            slot.video.removeAttribute('src');
            slot.video.load();
        } catch (error) {}
    }

    function switchSlotStream(
        slot,
        targetStream,
        reason,
        automaticFallback,
        startPositionMs,
        preserveClipCache
    ) {
        if (!targetStream || slot.stopped || (slot.preparingClipAt == null && streamMatches(slot.stream, targetStream))) {
            return Promise.resolve(false);
        }
        var resumeMs = Number.isFinite(Number(startPositionMs)) ?
            Math.max(0, Number(startPositionMs)) :
            Math.max(0, sourceTime(slot) * 1000);
        var previousStream = slot.stream;
        slot.preparingClipAt = null;
        slot.switchingStream = true;
        slot.fallbackStarted = !!automaticFallback;
        slot.status.hidden = false;
        slot.status.textContent = reason || '正在切换播放方式…';
        detachStream(slot, preserveClipCache);
        // The old session has no consumer once detached. Waiting for the
        // next manifest would leak it on attach failure or rapid switching.
        if (previousStream && previousStream.playMethod === 'Transcode' &&
            previousStream.playSessionId !== targetStream.playSessionId) {
            stopActiveEncoding(slot, previousStream).catch(function () {});
        }
        // Opening a pane defaults to direct play. HLS memory caching is enabled
        // only for an explicitly selected clip or a manual cache-first switch.
        slot.mediaCacheEnabled = isHlsStream(targetStream) &&
            slot.forceClipCache;
        slot.stream = targetStream;
        slot.restartHls = false;
        slot.fallbackStream = streamMatches(targetStream, slot.directStream) ?
            slot.cacheStream : null;
        return attachStream(
            slot,
            targetStream,
            resumeMs / 1000
        ).then(function () {
            if (slot.stream !== targetStream || slot.stopped) return false;
            slot.switchingStream = false;
            return true;
        }).catch(function (error) {
            if (slot.stream !== targetStream || slot.stopped) return false;
            slot.switchingStream = false;
            setPlaybackStatus(slot, isHlsStream(targetStream) ? 'hls-fatal' : 'media-error',
                (error.message || '切换播放方式失败') + (web ? '，轻触重试' : ''));
            throw error;
        });
    }

    function switchToFallback(slot, reason) {
        if (slot.fallbackStarted || slot.stopped || isHlsStream(slot.stream)) {
            return Promise.resolve(false);
        }
        slot.directPlaybackFailed = true;
        // A previous clip session may already have been stopped.
        var fallbackStream = createClipCacheStream(slot, {start: slot.video.currentTime || 0}) ||
            slot.fallbackStream;
        if (!fallbackStream) return Promise.resolve(false);
        console.warn('[Emby Multi Window] Native video fallback:', reason);
        return switchSlotStream(
            slot,
            fallbackStream,
            '原始视频无法正常解码，正在切换兼容播放…',
            true
        );
    }

    function scheduleNativeDecodeCheck(slot) {
        if (!slot.cacheStream || !slot.stream.nativeTrial || slot.fallbackStarted) {
            return;
        }
        clearTimeout(slot.videoDecodeTimer);
        var startTime = slot.video.currentTime || 0;
        var startFrames = 0;
        if (slot.video.getVideoPlaybackQuality) {
            startFrames = slot.video.getVideoPlaybackQuality().totalVideoFrames || 0;
        }
        var renderedFrame = false;
        if (typeof slot.video.requestVideoFrameCallback === 'function') {
            slot.video.requestVideoFrameCallback(function () {
                renderedFrame = true;
            });
        }
        slot.videoDecodeTimer = setTimeout(function () {
            var advanced = (slot.video.currentTime || 0) - startTime > 1;
            var currentFrames = slot.video.getVideoPlaybackQuality ?
                slot.video.getVideoPlaybackQuality().totalVideoFrames || 0 : 0;
            var hasVideoFrame = renderedFrame || currentFrames > startFrames ||
                (!slot.video.requestVideoFrameCallback && !slot.video.getVideoPlaybackQuality);
            if (!document.hidden && !slot.video.paused && advanced && (slot.video.videoWidth === 0 || !hasVideoFrame)) {
                switchToFallback(slot, 'audio advanced without decoded video frames')
                    .catch(function () {});
            }
        }, 3500);
    }

    function removeSlot(id, keepalive) {
        var slot = slots.get(id);
        if (!slot) {
            return;
        }
        if (dragState && (dragState.tile === slot.tile || dragState.target === slot.tile)) {
            clearDragState();
        }
        // Removing a tile can end a gesture without a pointerup or focusout.
        if (keyboardControl && slot.tile.contains(keyboardControl)) {
            keyboardControl = null;
            scheduleControlsIdle();
        }
        sliderPointers.forEach(function (drag, pointerId) {
            if (drag.slot === slot) finishSliderDrag(pointerId);
        });
        reportStopped(slot, keepalive);
        slots.delete(id);
        destroyMedia(slot);
        slot.tile.remove();
        updateGrid();
        notifyPlayerChange();
    }

    function populateSegments(slot) {
        var select = slot.segmentSelect;
        select.innerHTML = '';
        var full = document.createElement('option');
        full.value = '';
        full.textContent = slot.segments.length ? '完整视频（不循环）' : '没有已保存片段';
        select.appendChild(full);
        slot.segments.forEach(function (segment) {
            var option = document.createElement('option');
            option.value = segment.id;
            option.textContent = segment.name + '  ' + formatTime(segment.startMs / 1000) +
                '–' + formatTime(segment.endMs / 1000);
            option.dataset.originalText = option.textContent;
            select.appendChild(option);
        });
        select.disabled = !slot.segments.length;
    }

    function loadSegments(slot) {
        return fetch(slot.endpoints.segments, {signal: slot.metadataController.signal}).then(function (response) {
            if (!response.ok) {
                throw new Error('HTTP ' + response.status);
            }
            return response.json();
        }).catch(function () {
            return slot.localSegments || [];
        }).then(function (segments) {
            if (slot.metadataController.signal.aborted) return;
            slot.segments = (Array.isArray(segments) ? segments : [])
                .map(normalizeSegment)
                .filter(function (segment) {
                    return segment.endMs > segment.startMs;
                })
                .sort(function (a, b) {
                    return a.order - b.order || a.startMs - b.startMs;
                });
            populateSegments(slot);
        });
    }

    function formatBytes(bytes) {
        bytes = Math.max(0, Number(bytes) || 0);
        if (bytes < 1024 * 1024) {
            return (bytes / 1024).toFixed(bytes < 10240 ? 1 : 0) + ' KB';
        }
        return (bytes / 1024 / 1024).toFixed(bytes < 100 * 1024 * 1024 ? 1 : 0) +
            ' MB';
    }

    function setSegmentCacheLabel(slot, prefix, title) {
        if (!slot.segmentSelect) {
            return;
        }
        Array.from(slot.segmentSelect.options).forEach(function (option) {
            if (option.dataset.originalText) {
                option.textContent = option.dataset.originalText;
            }
        });
        var selected = slot.segmentSelect.selectedOptions[0];
        if (prefix && selected && selected.dataset.originalText) {
            selected.textContent = prefix + ' · ' + selected.dataset.originalText;
        }
        slot.segmentSelect.title = title || '';
    }

    function cancelClipCache(slot, resumeHls) {
        slot.clipCacheGeneration = (slot.clipCacheGeneration || 0) + 1;
        if (slot.clipCacheController) {
            slot.clipCacheController.abort();
            slot.clipCacheController = null;
        }
        var abandonedStream = slot.clipCacheStream;
        slot.clipCacheStream = null;
        if (abandonedStream && !streamMatches(slot.stream, abandonedStream)) {
            stopActiveEncoding(slot, abandonedStream, web && slot.stopped).catch(function () {});
        }
        slot.clipCacheLoading = false;
        slot.clipCacheReady = false;
        slot.clipCacheProtectedKeys = null;
        if (resumeHls && slot.hls && !slot.stopped) {
            try {
                slot.hls.startLoad(slot.video.currentTime || -1);
            } catch (error) {}
        }
    }

    function currentLevelDetails(slot) {
        if (!slot.hls) {
            return null;
        }
        if (slot.hls.latestLevelDetails) {
            return slot.hls.latestLevelDetails;
        }
        var levelIndex = slot.hls.currentLevel;
        if (levelIndex < 0) {
            levelIndex = slot.hls.loadLevel;
        }
        var level = slot.hls.levels && slot.hls.levels[levelIndex];
        return level && level.details || null;
    }

    function mediaDurationSeconds(slot) {
        var runtimeTicks = Number(slot && slot.item && slot.item.RunTimeTicks) ||
            Number(slot && slot.mediaSource && slot.mediaSource.RunTimeTicks);
        if (runtimeTicks > 0) {
            return runtimeTicks / 10000000;
        }
        if (slot && slot.originalClip) return slot.originalClip.duration;
        var videoDuration = Number(slot && slot.video && slot.video.duration);
        return Number.isFinite(videoDuration) && videoDuration > 0 ?
            videoDuration : 0;
    }

    function clipCacheWindow(slot, segment, details, aligned) {
        var fragments = details && details.fragments || [];
        var longestFragment = fragments.reduce(function (longest, fragment) {
            return Math.max(longest, Number(fragment.duration) || 0);
        }, 0);
        // A forced keyframe-aligned transcode with a frozen local VOD needs
        // only a few complete fragments on either side. Unknown encoders and
        // stream-copy playlists keep the larger long-GOP margin.
        var guard = Math.min(
            CLIP_CACHE_MAX_GUARD_SECONDS,
            Math.max(aligned ? 12 : CLIP_CACHE_GUARD_SECONDS, Math.round(longestFragment * 4))
        );
        var start = Math.max(0, segment.startMs / 1000 - guard);
        var end = segment.endMs / 1000 + guard;
        var duration = mediaDurationSeconds(slot);
        if (duration > 0) {
            end = Math.min(duration, end);
        }
        return {
            start: start,
            end: Math.max(start, end),
            guardSeconds: guard
        };
    }

    function clipFragmentPlan(
        slot,
        segment,
        suppliedDetails,
        suppliedWindow
    ) {
        var details = suppliedDetails || currentLevelDetails(slot);
        var windowRange = suppliedWindow ||
            clipCacheWindow(slot, segment, details);
        return (details && details.fragments || []).map(function (fragment) {
            var metadata = fragmentMetadata(fragment, fragment.url);
            var rangeStart = Number(fragment.byteRangeStartOffset);
            var rangeEnd = Number(fragment.byteRangeEndOffset);
            rangeStart = Number.isFinite(rangeStart) ? rangeStart : 0;
            rangeEnd = Number.isFinite(rangeEnd) ? rangeEnd : 0;
            return Object.assign(metadata, {
                fragment: fragment,
                rangeStart: rangeStart,
                rangeEnd: rangeEnd,
                key: mediaCacheKey({
                    url: fragment.url,
                    rangeStart: rangeStart,
                    rangeEnd: rangeEnd
                })
            });
        }).filter(function (entry) {
            // HLS.js may request preceding keyframe/decode data and can buffer
            // slightly beyond the loop boundary. Cache a bounded guard area so
            // those requests still hit memory after the encoding is stopped.
            return entry.end > windowRange.start &&
                entry.start < windowRange.end;
        }).sort(function (first, second) {
            return first.start - second.start;
        });
    }

    function clipPlaybackFragment(plan, segment) {
        var startSeconds = Math.max(0, Number(segment && segment.startMs) || 0) /
            1000;
        return (plan || []).find(function (entry) {
            return entry.start <= startSeconds && entry.end > startSeconds;
        }) || (plan || []).find(function (entry) {
            return entry.end > startSeconds;
        }) || null;
    }

    function planCoversWindow(plan, windowRange) {
        if (!plan.length) {
            return false;
        }
        if (plan[0].start > windowRange.start + 0.5 ||
            plan[plan.length - 1].end < windowRange.end - 0.5) {
            return false;
        }
        return !plan.some(function (entry, index) {
            return index > 0 && entry.start > plan[index - 1].end + 0.5;
        });
    }

    function createPlaybackSessionId() {
        if (crypto.randomUUID) {
            return crypto.randomUUID().replace(/-/g, '');
        }
        return Date.now().toString(36) +
            Math.random().toString(36).slice(2) +
            Math.random().toString(36).slice(2);
    }

    function createClipCacheStream(slot, windowRange) {
        var template = slot.cacheStreamTemplate || slot.cacheStream;
        if (!template || !isHlsStream(template)) {
            return null;
        }
        var playSessionId = createPlaybackSessionId();
        var url = new URL(template.url, location.href);
        // A clip changes only the transcode session and starting position.
        // Leave all negotiated tracks, resolution and bitrate parameters intact.
        Array.from(url.searchParams.keys()).forEach(function (key) {
            if (/^(playsessionid|starttimeticks)$/i.test(key)) url.searchParams.delete(key);
        });
        url.searchParams.set('PlaySessionId', playSessionId);
        url.searchParams.set(
            'StartTimeTicks',
            String(Math.max(0, Math.round(windowRange.start * 10000000)))
        );
        return Object.assign({}, template, {
            url: url.href,
            playSessionId: playSessionId,
            isHls: true,
            cacheWindowStart: windowRange.start
        });
    }

    function restoreOnlinePlayback(slot, reason, positionMs) {
        var resumeMs = Number.isFinite(positionMs) ? positionMs :
            Math.max(0, sourceTime(slot) * 1000);
        var target = !slot.directPlaybackFailed && slot.directStream ||
            createClipCacheStream(slot, {start: resumeMs / 1000});
        if (!target) {
            return Promise.reject(new Error('没有可恢复的在线播放流。'));
        }
        slot.forceClipCache = false;
        cancelClipCache(slot, false);
        releaseMediaCache(slot);
        labelNetworkPlayback(slot);
        if (slot.preparingClipAt == null && Number.isFinite(positionMs) && streamMatches(slot.stream, target)) {
            seekExact(slot.video, positionMs);
        }
        return switchSlotStream(slot, target, reason, false, resumeMs);
    }

    function playlistVariantUrl(text, baseUrl, cacheStream) {
        var lines = String(text || '').split(/\r?\n/);
        var best = null;
        var attributes = null;
        var mse = window.ManagedMediaSource || window.MediaSource;
        for (var index = 0; index < lines.length; index += 1) {
            var line = lines[index].trim();
            if (/^#EXT-X-STREAM-INF:/i.test(line)) {
                attributes = line.slice(line.indexOf(':') + 1).trim();
                continue;
            }
            if (attributes === null || !line || line.charAt(0) === '#') continue;
            // The first rendition may be a low-bandwidth preview. Compare the
            // variants offered by this negotiated master, never the tile size.
            var resolution = /(?:^|,)\s*RESOLUTION=(\d+)x(\d+)/i.exec(attributes);
            var bandwidth = /(?:^|,)\s*BANDWIDTH=(\d+)/i.exec(attributes);
            var codecs = /(?:^|,)\s*CODECS="([^"]+)"/i.exec(attributes);
            attributes = null;
            if (codecs) {
                var videoCodec = codecs[1].split(',').map(function (value) { return value.trim(); })
                    .find(function (value) { return /^(avc[13]|hev1|hvc1|av01|vp0?9)/i.test(value); });
                if (!videoCodec && !resolution && /^(mp4a|ac-3|ec-3|opus)/i.test(codecs[1])) continue;
                if (videoCodec && mse && mse.isTypeSupported &&
                    !mse.isTypeSupported('video/mp4; codecs="' + videoCodec + '"')) continue;
            }
            var pixels = resolution ? Number(resolution[1]) * Number(resolution[2]) : 0;
            var rate = bandwidth ? Number(bandwidth[1]) : 0;
            if (!best || pixels > best.pixels || (pixels === best.pixels && rate > best.rate)) {
                best = {uri: line, pixels: pixels, rate: rate};
            }
        }
        return best ? authenticatedFragmentUrl(null, new URL(best.uri, baseUrl).href, cacheStream) : '';
    }

    function parseMediaPlaylist(text, playlistUrl) {
        var lines = String(text || '').split(/\r?\n/);
        var fragments = [];
        var mediaSequence = 0;
        var timeline = 0;
        var pendingDuration = null;
        var pendingRange = null;
        var nextRangeStart = 0;
        var targetDuration = 0;
        var keyTag = '';
        var keyResource = null;
        var initSegment = null;
        var discontinuity = 0;
        var version = 3;
        if (/#EXT-X-(?:DEFINE|SKIP|PART|GAP|I-FRAMES-ONLY)(?=:|\s|$)/im.test(text)) {
            throw new Error('当前 HLS 清单包含暂不支持离线缓存的标签');
        }
        lines.forEach(function (rawLine) {
            var line = rawLine.trim();
            var match;
            if (!line) {
                return;
            }
            match = /^#EXT-X-VERSION:(\d+)/i.exec(line);
            if (match) { version = Number(match[1]); return; }
            match = /^#EXT-X-DISCONTINUITY-SEQUENCE:(\d+)/i.exec(line);
            if (match) { discontinuity = Number(match[1]); return; }
            if (line === '#EXT-X-DISCONTINUITY') { discontinuity += 1; return; }
            if (/^#EXT-X-KEY:/i.test(line)) {
                var method = /(?:^|,)METHOD=([^,]+)/i.exec(line.slice(line.indexOf(':') + 1));
                if (!method || !/^(NONE|AES-128)$/i.test(method[1])) {
                    throw new Error('当前 HLS 加密方式不支持片段离线缓存');
                }
                keyTag = rewritePlaylistUris(line, playlistUrl);
                var keyUri = /URI="([^"]+)"/i.exec(keyTag);
                keyResource = method[1].toUpperCase() === 'NONE' ? null :
                    Object.assign(playlistResource(keyUri && keyUri[1], 0, 0), {resourceType: 'key'});
                return;
            }
            if (/^#EXT-X-MAP:/i.test(line)) {
                var mapTag = rewritePlaylistUris(line, playlistUrl);
                var mapUri = /URI="([^"]+)"/i.exec(mapTag);
                var mapRange = /BYTERANGE="(\d+)@(\d+)"/i.exec(mapTag);
                if (/BYTERANGE=/i.test(mapTag) && !mapRange) {
                    throw new Error('初始化段字节范围缺少显式偏移');
                }
                initSegment = Object.assign(playlistResource(mapUri && mapUri[1],
                    mapRange ? Number(mapRange[2]) : 0,
                    mapRange ? Number(mapRange[2]) + Number(mapRange[1]) : 0),
                    {tag: mapTag, keyTag: keyTag, keyResource: keyResource});
                return;
            }
            match = /^#EXT-X-MEDIA-SEQUENCE:(\d+)/i.exec(line);
            if (match) {
                mediaSequence = Number(match[1]) || 0;
                return;
            }
            match = /^#EXT-X-TARGETDURATION:([\d.]+)/i.exec(line);
            if (match) {
                targetDuration = Number(match[1]) || 0;
                return;
            }
            match = /^#EXTINF:([\d.]+)/i.exec(line);
            if (match) {
                pendingDuration = Number(match[1]) || 0;
                return;
            }
            match = /^#EXT-X-BYTERANGE:(\d+)(?:@(\d+))?/i.exec(line);
            if (match) {
                var length = Number(match[1]) || 0;
                var offset = match[2] == null ?
                    nextRangeStart : Number(match[2]) || 0;
                pendingRange = {
                    start: offset,
                    end: offset + length
                };
                nextRangeStart = offset + length;
                return;
            }
            if (line.charAt(0) === '#' || pendingDuration == null) {
                return;
            }
            var duration = Math.max(0, pendingDuration);
            fragments.push({
                sn: mediaSequence + fragments.length,
                cc: discontinuity,
                keyTag: keyTag,
                keyResource: keyResource,
                initSegment: initSegment,
                start: timeline,
                duration: duration,
                url: new URL(line, playlistUrl).href,
                byteRangeStartOffset: pendingRange ?
                    pendingRange.start : 0,
                byteRangeEndOffset: pendingRange ?
                    pendingRange.end : 0
            });
            timeline += duration;
            pendingDuration = null;
            pendingRange = null;
        });
        if (!fragments.length) {
            throw new Error('HLS 媒体清单中没有分片');
        }
        return {
            fragments: fragments,
            targetduration: targetDuration,
            version: version
        };
    }

    function rewritePlaylistUris(line, baseUrl) {
        return line.replace(/URI="([^"]+)"/g, function (_, uri) {
            return 'URI="' + new URL(uri, baseUrl).href + '"';
        });
    }

    function playlistResource(url, rangeStart, rangeEnd) {
        if (!url) { throw new Error('HLS 依赖资源缺少 URI'); }
        return {url: url, rangeStart: rangeStart, rangeEnd: rangeEnd,
            key: mediaCacheKey({url: url, rangeStart: rangeStart, rangeEnd: rangeEnd})};
    }

    function clipPlanDependencies(plan) {
        var resources = new Map();
        plan.forEach(function (entry) {
            var fragment = entry.fragment;
            [fragment.keyResource, fragment.initSegment,
                fragment.initSegment && fragment.initSegment.keyResource].forEach(function (resource) {
                if (resource) { resources.set(resource.key, resource); }
            });
        });
        return Array.from(resources.values());
    }

    function createOfflinePlaylist(plan, details, url) {
        if (!plan.length) { throw new Error('本地清单没有分片'); }
        var first = plan[0].fragment;
        var target = Math.ceil(Math.max.apply(null, plan.map(function (entry) {
            return entry.duration;
        })));
        var lines = ['#EXTM3U', '#EXT-X-VERSION:' + Math.max(7, details.version || 3),
            '#EXT-X-TARGETDURATION:' + target, '#EXT-X-PLAYLIST-TYPE:VOD',
            '#EXT-X-MEDIA-SEQUENCE:' + (Number(first.sn) || 0),
            '#EXT-X-DISCONTINUITY-SEQUENCE:' + (Number(first.cc) || 0)];
        var lastCc = first.cc;
        var lastKey = '';
        var lastMap = '';
        plan.forEach(function (entry) {
            var fragment = entry.fragment;
            if (fragment.cc !== lastCc) { lines.push('#EXT-X-DISCONTINUITY'); lastCc = fragment.cc; }
            var map = fragment.initSegment;
            if (map && map.tag !== lastMap) {
                if (map.keyTag && map.keyTag !== lastKey) {
                    lines.push(map.keyTag); lastKey = map.keyTag;
                }
                lines.push(map.tag); lastMap = map.tag;
            }
            if (fragment.keyTag && fragment.keyTag !== lastKey) {
                lines.push(fragment.keyTag); lastKey = fragment.keyTag;
            }
            lines.push('#EXTINF:' + entry.duration.toFixed(6) + ',');
            if (entry.rangeEnd > entry.rangeStart) {
                lines.push('#EXT-X-BYTERANGE:' + (entry.rangeEnd - entry.rangeStart) + '@' + entry.rangeStart);
            }
            lines.push(entry.url);
        });
        lines.push('#EXT-X-ENDLIST');
        return {url: url, text: lines.join('\n') + '\n', start: plan[0].start,
            end: plan[plan.length - 1].end};
    }

    async function fetchPlaylistText(url, cacheStream, signal) {
        var response = await fetch(
            authenticatedFragmentUrl(null, url, cacheStream),
            {
                method: 'GET',
                cache: 'no-store',
                mode: web ? 'same-origin' : 'cors',
                credentials: 'omit',
                signal: signal
            }
        );
        if (!response.ok) {
            throw new Error('HLS 清单 HTTP ' + response.status);
        }
        return {text: await response.text(), url: response.url || url};
    }

    async function loadClipPlaylistDetails(slot, cacheStream, signal) {
        var master = await fetchPlaylistText(
            cacheStream.url,
            cacheStream,
            signal
        );
        var masterText = master.text;
        if (/#EXT-X-MEDIA:.*TYPE=AUDIO.*URI=/i.test(masterText) ||
            /#EXT-X-MEDIA:.*URI=.*TYPE=AUDIO/i.test(masterText)) {
            throw new Error('当前 HLS 使用独立音轨，保留在线播放');
        }
        var mediaUrl = master.url;
        var mediaText = masterText;
        if (!/#EXTINF:/i.test(masterText)) {
            mediaUrl = playlistVariantUrl(
                masterText,
                master.url,
                cacheStream
            );
            if (!mediaUrl) {
                throw new Error('HLS 主清单中没有媒体清单地址');
            }
            var media = await fetchPlaylistText(
                mediaUrl,
                cacheStream,
                signal
            );
            mediaText = media.text;
            mediaUrl = media.url;
        }
        var details = parseMediaPlaylist(mediaText, mediaUrl);
        diagnosticLog('clip-cache-playlist-loaded', {
            masterUrl: diagnosticSafeUrl(cacheStream.url),
            mediaUrl: diagnosticSafeUrl(mediaUrl),
            fragmentCount: details.fragments.length,
            targetDuration: details.targetduration,
            state: diagnosticSlotState(slot)
        });
        return details;
    }

    async function waitForClipFragmentPlan(
        slot,
        segment,
        cacheStream,
        windowRange,
        signal
    ) {
        if (typeof slot.clipCachePlanProvider === 'function') {
            return Promise.resolve(
                slot.clipCachePlanProvider(cacheStream, windowRange, signal)
            ).then(function (details) {
                var testPlan = clipFragmentPlan(
                    slot,
                    segment,
                    details,
                    windowRange
                );
                if (!planCoversWindow(testPlan, windowRange)) {
                    throw new Error('测试清单没有覆盖片段保护区');
                }
                return {
                    plan: testPlan,
                    details: details,
                    windowRange: windowRange
                };
            });
        }
        var details = await loadClipPlaylistDetails(
            slot,
            cacheStream,
            signal
        );
        var plan = clipFragmentPlan(
            slot,
            segment,
            details,
            windowRange
        );
        if (!planCoversWindow(plan, windowRange)) {
            throw new Error('HLS 清单没有覆盖片段保护区');
        }
        return {
            plan: plan,
            details: details,
            windowRange: windowRange
        };
    }

    function authenticatedFragmentUrl(slot, fragmentUrl, cacheStream) {
        cacheStream = cacheStream || slot.clipCacheStream || slot.cacheStream;
        var parsed = new URL(fragmentUrl, cacheStream.url);
        var source = new URL(cacheStream.url);
        if (web && (parsed.origin !== location.origin || source.origin !== location.origin)) {
            throw new Error('片段资源不在当前 Emby 服务器上，已保留在线播放。');
        }
        ['api_key', 'DeviceId', 'MediaSourceId', 'PlaySessionId'].forEach(function (name) {
            if (!parsed.searchParams.has(name) && source.searchParams.has(name)) {
                parsed.searchParams.set(name, source.searchParams.get(name));
            }
        });
        return parsed.href;
    }

    function waitForRetry(milliseconds, signal) {
        return new Promise(function (resolve, reject) {
            var timer = setTimeout(function () {
                if (signal) signal.removeEventListener('abort', abort);
                resolve();
            }, milliseconds);
            function abort() {
                clearTimeout(timer);
                reject(new DOMException('已取消缓存', 'AbortError'));
            }
            if (signal && signal.aborted) abort();
            else if (signal) signal.addEventListener('abort', abort, {once: true});
        });
    }

    async function readClipResource(response, entry, remaining) {
        var expected = entry.rangeEnd - entry.rangeStart;
        var length = Number(response.headers.get('Content-Length'));
        function rejectBody(message) {
            if (response.body) response.body.cancel().catch(function () {});
            throw new Error(message);
        }
        if (expected > 0) {
            // A server ignoring Range could send the entire movie for
            // every fragment. Reject before allocating its ArrayBuffer.
            var range = response.headers.get('Content-Range');
            var match = range && /^bytes (\d+)-(\d+)\/(?:\d+|\*)$/i.exec(range);
            if (response.status !== 206 || (range && (!match ||
                Number(match[1]) !== entry.rangeStart || Number(match[2]) + 1 !== entry.rangeEnd))) {
                rejectBody('服务器没有返回指定的分片范围');
            }
        }
        if (length > remaining || expected > remaining) rejectBody('片段超过当前内存上限');
        const ceiling = Math.min(remaining, expected > 0 ? expected : Infinity,
            entry.resourceType === 'key' ? 16 : Infinity);
        let data;
        if (response.body?.getReader) {
            const reader = response.body.getReader();
            const parts = [];
            let size = 0;
            try {
                while (true) {
                    const part = await reader.read();
                    if (part.done) break;
                    size += part.value.byteLength;
                    if (size > ceiling) {
                        reader.cancel().catch(function () {});
                        throw new Error('片段超过当前内存上限');
                    }
                    parts.push(part.value);
                }
            } finally { reader.releaseLock(); }
            const result = new Uint8Array(size);
            let offset = 0;
            for (const part of parts) { result.set(part, offset); offset += part.byteLength; }
            data = result.buffer;
        } else {
            data = await response.arrayBuffer();
            if (data.byteLength > ceiling) throw new Error('片段超过当前内存上限');
        }
        if (expected > 0 && data.byteLength !== expected) throw new Error('分片字节范围响应不完整');
        if (entry.resourceType === 'key' && data.byteLength !== 16) throw new Error('AES-128 密钥长度不正确');
        return data;
    }

    async function fetchClipFragment(
        slot,
        entry,
        protectedKeys,
        signal,
        cacheStream
    ) {
        if (!slot.mediaCacheInflight) {
            slot.mediaCacheInflight = new Map();
        }
        var existing = slot.mediaCache.get(entry.key);
        if (existing) {
            return existing.size || 0;
        }
        var inflight = slot.mediaCacheInflight &&
            slot.mediaCacheInflight.get(entry.key);
        if (inflight) {
            await inflight;
            existing = slot.mediaCache.get(entry.key);
            if (existing) {
                return existing.size || 0;
            }
        }
        var headers = {};
        if (entry.rangeEnd > entry.rangeStart) {
            headers.Range = 'bytes=' + entry.rangeStart + '-' + (entry.rangeEnd - 1);
        }
        diagnosticLog('clip-fragment-fetch-start', {
            url: diagnosticSafeUrl(entry.url),
            start: entry.start,
            end: entry.end,
            rangeStart: entry.rangeStart,
            rangeEnd: entry.rangeEnd,
            state: diagnosticSlotState(slot)
        });
        var requestStartedAt = performance.now();
        var request = (async function () {
            var response;
            var attempt = 0;
            for (attempt = 0; attempt < 7; attempt += 1) {
                response = await fetch(
                    authenticatedFragmentUrl(slot, entry.url, cacheStream),
                    {
                        method: 'GET',
                        headers: headers,
                        cache: 'no-store',
                        mode: web ? 'same-origin' : 'cors',
                        credentials: 'omit',
                        signal: signal
                    }
                );
                if (response.ok) {
                    break;
                }
                if (response.body) response.body.cancel().catch(function () {});
                diagnosticLog('clip-fragment-fetch-retry', {
                    url: diagnosticSafeUrl(entry.url),
                    status: response.status,
                    attempt: attempt + 1,
                    state: diagnosticSlotState(slot)
                }, 'warn');
                if (![404, 409, 425, 500, 503].includes(response.status) ||
                    attempt === 6) {
                    throw new Error('分片 HTTP ' + response.status);
                }
                await waitForRetry(Math.min(2000, 250 * Math.pow(2, attempt)), signal);
            }
            var allowance = Math.min(slot.mediaCacheLimitBytes, slot.ticket?.bytes ?? Infinity);
            var data = await readClipResource(response, entry, allowance - slot.mediaCacheBytes);
            if (signal && signal.aborted) throw new DOMException('已取消缓存', 'AbortError');
            slot.cacheNetworkLoads = (slot.cacheNetworkLoads || 0) + 1;
            if (!putMediaCache(slot, entry.key, data, {
                url: entry.url,
                start: entry.start,
                duration: entry.duration,
                end: entry.end,
                clipPrefetched: true
            }, protectedKeys)) {
                throw new Error('片段超过当前 ' +
                    Math.round(slot.mediaCacheLimitBytes / 1024 / 1024) +
                    ' MB 内存上限');
            }
            diagnosticLog('clip-fragment-fetch-complete', {
                url: diagnosticSafeUrl(entry.url),
                start: entry.start,
                end: entry.end,
                bytes: data.byteLength,
                attempts: attempt + 1,
                durationMs: Math.round(performance.now() - requestStartedAt),
                state: diagnosticSlotState(slot)
            });
            return data.byteLength;
        }());
        slot.mediaCacheInflight.set(entry.key, request);
        try {
            return await request;
        } finally {
            if (slot.mediaCacheInflight.get(entry.key) === request) {
                slot.mediaCacheInflight.delete(entry.key);
            }
        }
    }

    async function prefetchClipFragments(
        slot,
        plan,
        protectedKeys,
        controller,
        generation,
        cacheStream
    ) {
        var completed = 0;
        var cachedBytes = 0;
        var mediaSeconds = 0;
        var totalSeconds = plan.reduce(function (sum, entry) {
            return sum + (entry.duration || 0);
        }, 0);
        var startedAt = performance.now();
        for (var index = 0; index < plan.length; index += 1) {
            if (slot.clipCacheGeneration !== generation) {
                return {
                    bytes: cachedBytes,
                    durationMs: performance.now() - startedAt
                };
            }
            var bytes = await fetchClipFragment(
                slot,
                plan[index],
                protectedKeys,
                controller.signal,
                cacheStream
            );
            if (slot.clipCacheGeneration !== generation) break;
            cachedBytes += bytes;
            slot.ticket?.progress(cachedBytes);
            mediaSeconds += plan[index].duration || 0;
            completed += 1;
            var elapsedSeconds = Math.max(
                0.001,
                (performance.now() - startedAt) / 1000
            );
            var speedText = formatBytes(cachedBytes / elapsedSeconds) + '/s';
            if (mediaSeconds > 0) {
                var rate = mediaSeconds / elapsedSeconds;
                speedText += ' · 缓存 ' + rate.toFixed(1) + '×';
                if (completed > 1 && mediaSeconds < totalSeconds) {
                    speedText += ' · 剩约 ' + Math.ceil((totalSeconds - mediaSeconds) / rate) + ' 秒';
                }
            }
            slot.status.textContent = '缓存分片 ' + completed + '/' +
                plan.length + ' · ' + formatBytes(cachedBytes) +
                ' · ' + speedText;
            setSegmentCacheLabel(
                slot,
                '缓存 ' + completed + '/' + plan.length,
                '已缓存 ' + formatBytes(cachedBytes) +
                    '，平均 ' + speedText
            );
        }
        return {
            bytes: cachedBytes,
            mediaSeconds: mediaSeconds,
            durationMs: performance.now() - startedAt
        };
    }

    function waitForClipPlaybackReady(slot, segment, signal) {
        var video = slot.video;
        if (signal.aborted) return Promise.reject(new DOMException('已取消缓存', 'AbortError'));
        var startSeconds = segment.startMs / 1000;
        if (!video.addEventListener || !video.removeEventListener) {
            seekExact(video, segment.startMs);
            return Promise.resolve(video.play()).then(function () {});
        }
        return new Promise(function (resolve, reject) {
            var settled = false;
            var decodedFrame = false;
            var playRequested = false;
            var events = [
                'loadedmetadata',
                'canplay',
                'playing',
                'progress',
                'seeked',
                'timeupdate'
            ];
            var timer = setTimeout(function () {
                finish(new Error(
                    '片段起点已缓存，但 ' +
                    Math.round(CLIP_READY_TIMEOUT_MS / 1000) +
                    ' 秒内没有开始播放'
                ));
            }, CLIP_READY_TIMEOUT_MS);

            function cleanup() {
                clearTimeout(timer);
                signal.removeEventListener('abort', abort);
                events.forEach(function (eventName) {
                    video.removeEventListener(eventName, check);
                });
            }

            function abort() {
                finish(new DOMException('已取消缓存', 'AbortError'));
            }

            function finish(error) {
                if (settled) {
                    return;
                }
                settled = true;
                cleanup();
                if (error) {
                    reject(error);
                } else {
                    resolve();
                }
            }

            function requestPlayback() {
                if (playRequested || settled) {
                    return;
                }
                if (slot.userPaused) {
                    finish();
                    return;
                }
                playRequested = true;
                diagnosticLog('clip-play-request-after-buffer', {
                    state: diagnosticSlotState(slot)
                });
                var playPromise;
                try {
                    playPromise = video.play();
                } catch (error) {
                    finish(error);
                    return;
                }
                if (typeof video.requestVideoFrameCallback === 'function') {
                    video.requestVideoFrameCallback(function () {
                        if (settled) {
                            return;
                        }
                        diagnosticLog('clip-first-frame-after-buffer', {
                            state: diagnosticSlotState(slot)
                        });
                        finish();
                    });
                }
                Promise.resolve(playPromise).then(function () {
                    diagnosticLog('clip-play-started-after-buffer', {
                        state: diagnosticSlotState(slot)
                    });
                    finish();
                }).catch(function (error) {
                    if (settled) return;
                    if (error.name === 'NotAllowedError' || (error.name === 'AbortError' && video.paused)) {
                        slot.status.hidden = false;
                        slot.status.textContent = '片段已缓冲，点击画面开始播放';
                        finish();
                        return;
                    }
                    finish(error);
                });
            }

            function check(event) {
                if (playRequested && event && event.type === 'playing') {
                    diagnosticLog('clip-playing-after-buffer', {
                        state: diagnosticSlotState(slot)
                    });
                    finish();
                    return;
                }
                var range = bufferedRangeAt(video, startSeconds);
                var hasDecodedDimensions = video.videoWidth > 0 &&
                    video.videoHeight > 0;
                var hasCurrentData = video.readyState >=
                    HTMLMediaElement.HAVE_CURRENT_DATA;
                if (range && range.ahead >= 0.35 && !video.seeking &&
                    (decodedFrame || hasDecodedDimensions || hasCurrentData)) {
                    requestPlayback();
                }
            }

            signal.addEventListener('abort', abort, {once: true});
            events.forEach(function (eventName) {
                video.addEventListener(eventName, check);
            });
            if (typeof video.requestVideoFrameCallback === 'function') {
                video.requestVideoFrameCallback(function () {
                    decodedFrame = true;
                    check();
                });
            }
            seekExact(video, segment.startMs);
            check();
        });
    }

    function restartSegmentLoop(slot, boundaryMs) {
        if (!slot.activeSegment || slot.loopSeeking || slot.userPaused || slot.switchingStream || slot.stopped) {
            return;
        }
        if (slot.clipCacheLoading || slot.preparingClipAt != null) return;
        // The rendered frame may lead video.currentTime. Use the same clock
        // that triggered the boundary so an uncached clip never seeks back.
        if (settings.mediaCacheMode !== 'off' && !localClip(slot) &&
            (slot.video.ended || boundaryMs >= slot.activeSegment.endMs)) {
            slot.userPaused = true;
            slot.loopHeld = true;
            slot.video.pause();
            setSegmentCacheLabel(slot, '未缓存', '已暂停重复读取，请提高缓存上限或选择在线循环');
            setPlaybackStatus(slot, 'cache-failed', '片段未能缓存，已暂停循环。可提高缓存上限或手动开启在线循环。');
            return;
        }
        diagnosticLog('loop-seek-start', {
            targetSeconds: slot.activeSegment.startMs / 1000,
            state: diagnosticSlotState(slot)
        });
        slot.loopSeeking = true;
        clearTimeout(slot.loopSeekTimer);
        seekSource(slot, slot.activeSegment.startMs);
        // A seek itself makes HLS.js choose the required fragment. Repeatedly
        // stopping and restarting its controllers here races SourceBuffer
        // updates and can leave audio and video on different append cycles.
        slot.video.play().catch(function () {});
        slot.loopSeekTimer = setTimeout(function () {
            diagnosticLog('loop-seek-timeout', {
                state: diagnosticSlotState(slot)
            }, 'warn');
            slot.loopSeeking = false;
            slot.loopSeekTimer = null;
        }, LOOP_SEEK_TIMEOUT_MS);
    }

    function cancelSegmentBoundaryMonitor(slot) {
        if (slot && slot.segmentFrameCallbackId != null &&
            slot.video &&
            typeof slot.video.cancelVideoFrameCallback === 'function') {
            try {
                slot.video.cancelVideoFrameCallback(slot.segmentFrameCallbackId);
            } catch (error) {}
        }
        if (slot) {
            slot.segmentFrameCallbackId = null;
        }
    }

    function startSegmentBoundaryMonitor(slot) {
        var video = slot && slot.video;
        if (!video || !slot.activeSegment ||
            typeof video.requestVideoFrameCallback !== 'function' ||
            slot.segmentFrameCallbackId != null) {
            return;
        }
        function checkFrame(now, metadata) {
            slot.segmentFrameCallbackId = null;
            slot.lastSegmentFrameAt = performance.now();
            if (slot.stopped || !slot.activeSegment) return;
            if (!slot.loopSeeking && !video.seeking) {
                var mediaTime = Number(metadata && metadata.mediaTime);
                var currentMs = sourceTime(slot, mediaTime) * 1000;
                if (currentMs < slot.activeSegment.startMs - 500 ||
                    currentMs >= slot.activeSegment.endMs) {
                    restartSegmentLoop(slot, currentMs);
                }
            }
            slot.segmentFrameCallbackId =
                video.requestVideoFrameCallback(checkFrame);
        }
        slot.segmentFrameCallbackId =
            video.requestVideoFrameCallback(checkFrame);
    }

    function finishSegmentLoopSeek(slot) {
        clearTimeout(slot.loopSeekTimer);
        slot.loopSeekTimer = null;
        slot.loopSeeking = false;
        diagnosticLog('loop-seek-complete', {
            state: diagnosticSlotState(slot)
        });
    }

    function stopActiveEncoding(slot, stream, keepalive) {
        if (!stream || stream.playMethod !== 'Transcode' || !stream.playSessionId) {
            return Promise.resolve();
        }
        if (encodingStops.has(stream)) return encodingStops.get(stream);
        var url = new URL(slot.endpoints.stopEncoding, location.href);
        url.searchParams.set('PlaySessionId', stream.playSessionId);
        var controller = new AbortController();
        var timer = setTimeout(function () { controller.abort(); }, 8000);
        var stop = fetch(url.href, {
            method: 'POST',
            signal: controller.signal,
            keepalive: !!keepalive
        }).then(function (response) {
            if (!response.ok) {
                throw new Error('停止转码 HTTP ' + response.status);
            }
        }).catch(function (error) {
            encodingStops.delete(stream);
            throw error;
        }).finally(function () { clearTimeout(timer); });
        encodingStops.set(stream, stop);
        return stop;
    }

    function canReuseClip(slot, segment) {
        if (slot.originalClip) {
            return slot.clipCacheReady && !slot.clipCacheLoading && !slot.switchingStream &&
                !slot.video.error && slot.stream.url === slot.originalClip.url &&
                segment.startMs >= slot.originalClip.start * 1000 - 0.001 &&
                segment.endMs <= slot.originalClip.end * 1000 + 0.001;
        }
        var offline = slot.clipOfflinePlaylist;
        if (!offline || slot.clipCacheLoading || !slot.clipCacheReady || !slot.mediaCacheEnabled ||
            slot.switchingStream || slot.recoveringCache || !slot.clipCacheProtectedKeys ||
            slot.video.error || slot.playbackPhase === 'hls-fatal' || slot.playbackPhase === 'media-error' ||
            !slot.clipCacheWindow) return false;
        // Keep a complete keyframe/decode margin around the new seek. At
        // either end of the source no extra fragments exist to fetch.
        var margin = slot.clipCacheWindow.guardSeconds / 2;
        if (!(segment.startMs >= 0 && segment.endMs > segment.startMs) ||
            segment.endMs / 1000 > offline.end + 0.001) return false;
        var from = Math.max(0, segment.startMs / 1000 - margin);
        var to = Math.min(mediaDurationSeconds(slot) || Infinity, segment.endMs / 1000 + margin);
        if (from < offline.start - 0.001 || to > offline.end + 0.001) return false;
        return slot.clipCacheProtectedKeys.size > 0 &&
            Array.from(slot.clipCacheProtectedKeys).every(function (key) { return slot.mediaCache.has(key); });
    }

    function waitForOriginalFrame(video, signal) {
        return new Promise(function (resolve, reject) {
            var events = ['loadeddata', 'canplay', 'seeked', 'error'];
            var timer = setTimeout(function () { finish(new Error('原片解码超时')); }, CLIP_READY_TIMEOUT_MS);
            function finish(error) {
                clearTimeout(timer);
                events.forEach(function (name) { video.removeEventListener(name, check); });
                signal.removeEventListener('abort', check);
                if (error) reject(error);
                else resolve();
            }
            function check() {
                if (signal.aborted) return finish(new DOMException('取消缓存', 'AbortError'));
                if (video.error) return finish(new Error('无法解码原片'));
                if (!video.seeking && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
                    video.videoWidth && video.videoHeight) finish();
            }
            events.forEach(function (name) { video.addEventListener(name, check); });
            signal.addEventListener('abort', check);
            check();
        });
    }

    async function guardDownload(slot, ticket, kind, signal) {
        if (!memoryGuard || signal.aborted) return;
        const fail = () => {
            if (slot.ticket === ticket && !signal.aborted)
                stopOverBudget(slot, '内存保护已停止读取，恢复后可点播放重试');
        };
        try {
            if (cacheBudget.heapHigh()) { fail(); return; }
            ticket.server(true);
            ticket.lease = await memoryGuard.acquire(kind, signal,
                message => setPlaybackStatus(slot, 'clip-cache', message), fail);
            ticket.server(false);
            if (!signal.aborted) setPlaybackStatus(slot, 'clip-cache', '正在缓存片段…');
        } catch (_) { fail(); }
    }

    function stopOverBudget(slot, reason) {
        if (!slot.clipCacheLoading || slot.stopped) return;
        cancelClipCache(slot, false);
        detachStream(slot, true);
        releaseMediaCache(slot);
        slot.preparingClipAt = slot.activeSegment.startMs;
        slot.cacheBlocked = true;
        slot.playButton.textContent = '▶';
        slot.playButton.title = '重试缓存';
        setSegmentCacheLabel(slot, reason ? '内存保护' : '容量不足', reason || '已停止读取，请提高上限或选择较短的片段');
        setPlaybackStatus(slot, 'cache-failed', reason || '已停止读取，请提高缓存上限或选择较短的片段');
    }

    function beginTicket(slot) {
        if (!cacheBudget) return;
        slot.ticket?.release();
        const ticket = cacheBudget.create(slot.tile, () => {
            if (slot.ticket === ticket) stopOverBudget(slot);
        });
        slot.ticket = ticket;
        return ticket;
    }

    function originalKey(slot, start, end) {
        if (!slot.cacheIdentity || !memoryGuard?.scope) return null;
        return JSON.stringify([memoryGuard.scope, slot.cacheIdentity, start, end]);
    }

    function waitForSelection(signal) {
        return new Promise(resolve => {
            const done = () => {
                clearTimeout(timer);
                signal.removeEventListener('abort', done);
                resolve();
            };
            const timer = setTimeout(done, 220);
            signal.addEventListener('abort', done, {once: true});
        });
    }

    // Re-index the existing local MP4. No URL fetch or server seek is involved.
    // Keep the old URL valid until a frame from its replacement is available.
    async function compactOriginal(slot, manual) {
        const old = slot.originalClip, segment = slot.activeSegment;
        if (!cacheBudget || !old?.blob || !segment || !slot.clipCacheReady ||
            slot.compacting || slot.stopped || slot.switchingStream) return;
        const start = segment.startMs / 1000, end = segment.endMs / 1000;
        if (start < old.start || end > old.end || (start === old.start && end === old.end)) return;
        if (!manual && (!cacheBudget.shrink || (old.blob.size <= Math.min(slot.mediaCacheLimitBytes, cacheBudget.total) &&
            !cacheBudget.pressure()))) return;
        if (!manual && old.blob.size <= slot.mediaCacheLimitBytes &&
            (old.blob.size < 8 * 1024 * 1024 || end - start > (old.end - old.start) / 3)) return;
        const controller = new AbortController();
        slot.compacting = controller;
        const ticket = slot.ticket;
        const retained = slot.rangePool?.index || 0;
        let next, locked = false, index = 65536;
        async function reserve(temp) {
            if (!ticket || controller.signal.aborted ||
                !await ticket.work(index + retained, temp)) throw new Error('暂不缩减');
            locked = true;
            if (controller.signal.aborted) throw new Error('已取消');
        }
        try {
            await reserve(0);
            const clip = await EmbyOriginalClip.create({
                indexBudget: async length => { index = 65536 + length * 3; await reserve(0); },
                reserve: size => reserve(size + Math.min(size, 8 * 1024 * 1024)),
                url: old.blob, start: start - old.offset, end: end - old.offset,
                signal: controller.signal, limit: Math.floor(old.blob.size * 0.95)
            });
            if (controller.signal.aborted || slot.originalClip !== old ||
                clip.blob.size >= old.blob.size * 0.95) return;
            const time = Math.max(start, Math.min(end - 0.05, sourceTime(slot)));
            next = {url: URL.createObjectURL(clip.blob), blob: clip.blob, start, end,
                duration: old.duration, offset: old.offset + clip.offset};
            slot.originalClip = next;
            cancelLoopSeek(slot);
            await switchSlotStream(slot, {...slot.stream, url: next.url}, '正在缩减本地缓存…',
                false, (time - next.offset) * 1000, true);
            if (controller.signal.aborted) return;
            await waitForOriginalFrame(slot.video, controller.signal);
            if (slot.originalClip !== next) return;
            slot.clipCacheBytes = clip.blob.size;
            ticket.ready(slot.clipCacheBytes, clip, originalKey(slot, start, end), retained);
            locked = false;
            setSegmentCacheLabel(slot, '✓ 原片内存', '已在本地缩减至 ' + formatBytes(slot.clipCacheBytes));
        } catch (error) {
            if (next && !controller.signal.aborted && slot.originalClip === next) {
                slot.originalClip = old;
                await switchSlotStream(slot, {...slot.stream, url: old.url}, '正在恢复本地缓存…',
                    false, (start - old.offset) * 1000, true).catch(() => {});
            }
        } finally {
            if (next && controller.signal.aborted && slot.originalClip === next) {
                // Another selection reused the replacement before its first frame.
                slot.clipCacheBytes = next.blob.size;
                const {url, ...local} = next;
                ticket.ready(slot.clipCacheBytes, local, originalKey(slot, start, end), retained);
                locked = false;
            }
            if (locked) await ticket.work(retained, 0, true);
            if (next) URL.revokeObjectURL(slot.originalClip === old ? next.url : old.url);
            if (slot.compacting === controller) slot.compacting = null;
        }
    }

    // A false result asks the caller to use its existing HLS path. Aborted
    // operations belong to an old selection and must never start a session.
    async function cacheOriginal(slot, segment, handoff) {
        var startedAt = performance.now();
        var generation = ++slot.clipCacheGeneration;
        var controller = new AbortController();
        slot.clipCacheController = controller;
        slot.clipCacheLoading = true;
        var timer;
        const ticket = beginTicket(slot);
        function watchdog() {
            clearTimeout(timer);
            timer = setTimeout(function () { controller.abort(); }, 30000);
        }
        function current() {
            return !slot.stopped && slot.activeSegment === segment && slot.clipCacheGeneration === generation;
        }
        setSegmentCacheLabel(slot, '读取原片', '按需读取原文件，不进行转码');
        setPlaybackStatus(slot, 'clip-cache', '正在读取原片索引…');
        try {
            if (ticket) {
                setPlaybackStatus(slot, 'clip-cache', '正在等待缓存空位…');
                var pool = slot.rangePool = handoff?.pool || {entries: [], index: 0, media: 0, saved: 0};
                pool.saved = 0;
                const key = originalKey(slot, segment.startMs / 1000, segment.endMs / 1000);
                const carry = pool.index + pool.media;
                ticket.discard = () => {
                    pool.entries = [];
                    pool.index = pool.media = 0;
                };
                var shared = await ticket.request(0, false, {probe: true, key, cap: slot.mediaCacheLimitBytes,
                    carry, previous: handoff?.id});
                if (!current()) return true;
                if (shared) {
                    ticket.discard();
                } else {
                    await waitForSelection(controller.signal);
                    if (!current()) return true;
                }
                if (!current()) return true;
            }
            watchdog();
            var clip = shared || await EmbyOriginalClip.create({
                pool,
                beforeFetch: async () => {
                    if (!ticket || ticket.lease) return;
                    clearTimeout(timer);
                    await guardDownload(slot, ticket, 'cache', controller.signal);
                    if (!current() || controller.signal.aborted) throw new DOMException('已取消', 'AbortError');
                    watchdog();
                },
                indexBudget: async length => {
                    if (ticket && !await ticket.work(65536 + length * 3, 0))
                        throw new RangeError('原片超过单画面索引预算');
                },
                url: slot.directStream.url,
                start: segment.startMs / 1000, end: segment.endMs / 1000,
                limit: slot.mediaCacheLimitBytes, signal: controller.signal,
                currentLimit: () => slot.mediaCacheLimitBytes,
                reserve: async size => {
                    if (!ticket) return;
                    clearTimeout(timer);
                    if (!current() || controller.signal.aborted) throw new DOMException('已取消', 'AbortError');
                    if (size > slot.mediaCacheLimitBytes) throw new RangeError('原片超过单画面缓存上限');
                    setPlaybackStatus(slot, 'clip-cache', '等待缓存空间 · ' + formatBytes(size));
                    // Never hold a server permit while waiting for device capacity.
                    ticket.lease?.release();
                    ticket.lease = null;
                    await ticket.request(size, false, {carry: pool.media});
                    if (!current()) throw new DOMException('已取消', 'AbortError');
                    if (current()) watchdog();
                },
                progress: function (loaded, length) {
                    if (!current()) return;
                    ticket?.progress(loaded);
                    watchdog();
                    var elapsed = Math.max(0.001, (performance.now() - startedAt) / 1000);
                    slot.status.textContent = '正在缓存原片 · ' + Math.floor(loaded * 100 / length) +
                        '% · ' + formatBytes(loaded / elapsed) + '/s';
                }
            });
            clearTimeout(timer);
            if (!current()) return true;
            if (clip.blob.size > slot.mediaCacheLimitBytes) throw new RangeError('原片超过单画面缓存上限');
            var resume = sourceTime(slot);
            if (resume < clip.start || resume >= clip.end - 0.15) resume = clip.start;
            var url = URL.createObjectURL(clip.blob);
            slot.originalClip = {url: url, blob: ticket ? clip.blob : null, offset: clip.offset, duration: clip.duration, start: clip.start, end: clip.end};
            slot.clipCacheBytes = clip.blob.size;
            var stream = Object.assign({}, slot.directStream, {url: url, nativeTrial: false});
            await switchSlotStream(slot, stream, '正在打开原片缓存…', false, (resume - clip.offset) * 1000, true);
            if (!current()) return true;
            await waitForOriginalFrame(slot.video, controller.signal);
            if (!current()) return true;
            slot.clipCacheReady = true;
            if (ticket) {
                if (pool.saved) ticket.hit(pool.saved);
                pool.entries = pool.entries.filter(r => !r.media);
                pool.media = 0;
                if (pool.index > 1024 * 1024) ticket.discard();
                ticket.ready(slot.clipCacheBytes, shared ? undefined : clip,
                    originalKey(slot, clip.start, clip.end), pool.index);
            }
            var seconds = Math.max(0.001, (performance.now() - startedAt) / 1000);
            var summary = formatBytes(slot.clipCacheBytes) + ' · 平均 ' + formatBytes(slot.clipCacheBytes / seconds) + '/s';
            setSegmentCacheLabel(slot, '✓ 原片内存', '原片已缓存，无需转码 · ' + summary);
            showTransientPlaybackStatus(slot, 'memory-ready', '原片缓存已就绪 · ' + summary);
            return true;
        } catch (error) {
            if (!current()) return true;
            diagnosticLog('original-clip-unavailable', {reason: error.message}, 'warn');
            if (slot.originalClip) {
                // Do not reopen the original before trying an HLS copy.
                slot.originalClipFailed = true;
                slot.preparingClipAt = segment.startMs;
                detachStream(slot, true);
                releaseMediaCache(slot);
                return false;
            }
            if (error instanceof RangeError && /超过单画面/.test(error.message)) {
                if (ticket) {
                    stopOverBudget(slot);
                    return true;
                }
                await restoreOnlinePlayback(slot, '片段超过缓存上限，正在恢复播放…', segment.startMs);
                setSegmentCacheLabel(slot, '在线单次', '原片超过单画面缓存上限');
                showTransientPlaybackStatus(slot, 'online', '片段超过缓存上限，本次播放结束后暂停');
                return true;
            }
            return false;
        } finally {
            clearTimeout(timer);
            if (current()) {
                slot.clipCacheLoading = false;
                slot.clipCacheController = null;
            }
        }
    }

    async function cacheActiveSegment(slot) {
        var segment = slot.activeSegment;
        if (!segment || slot.stopped) {
            return;
        }
        if (canReuseClip(slot, segment)) {
            cancelLoopSeek(slot);
            seekSource(slot, segment.startMs);
            slot.video.play().catch(function () {});
            setSegmentCacheLabel(slot, slot.originalClip ? '✓ 原片内存' : '✓ 内存', '已复用当前画面的内存片段');
            showTransientPlaybackStatus(slot, 'memory-ready', '已复用内存片段，无需重新转码');
            if (slot.originalClip && slot.ticket) {
                const fraction = (segment.endMs - segment.startMs) / 1000 / (slot.originalClip.end - slot.originalClip.start);
                slot.ticket.hit(Math.floor(slot.clipCacheBytes * Math.min(1, fraction)));
            }
            compactOriginal(slot, false);
            return;
        }
        diagnosticLog('clip-cache-start', {
            segment: {
                id: segment.id,
                name: segment.name,
                startMs: segment.startMs,
                endMs: segment.endMs
            },
            state: diagnosticSlotState(slot)
        });
        var cacheTemplate = slot.cacheStreamTemplate || slot.cacheStream;
        var levelDetails = currentLevelDetails(slot);
        const original = canCacheOriginal(slot);
        let handoff;
        if (original && slot.ticket && slot.rangePool && (slot.rangePool.index || slot.rangePool.media)) {
            handoff = {id: slot.ticket.id, pool: slot.rangePool};
            slot.ticket.release(true);
            slot.ticket = null;
        }
        cancelClipCache(slot, false);
        releaseMediaCache(slot);
        slot.forceClipCache = false;
        // Stop the old consumer before either cache path starts. A parallel
        // online seek would read the same section again and may start a
        // second transcode. Retain the target for progress and cancellation.
        slot.preparingClipAt = segment.startMs;
        detachStream(slot, true);
        stopActiveEncoding(slot, slot.stream).catch(function () {});
        if (original) {
            if (await cacheOriginal(slot, segment, handoff)) return;
            if (slot.stopped || slot.activeSegment !== segment || settings.mediaCacheMode === 'off') return;
        }
        if (!isHlsStream(cacheTemplate) || !canCacheHls()) {
            await restoreOnlinePlayback(slot, '无法缓存，正在恢复在线播放…', segment.startMs);
            if (slot.stopped || slot.activeSegment !== segment || settings.mediaCacheMode === 'off') return;
            setSegmentCacheLabel(slot, '在线单次', '当前媒体不支持片段缓存');
            showTransientPlaybackStatus(slot, 'online', '无法缓存片段，本次播放结束后暂停');
            return;
        }
        cacheTemplate.isHls = true;
        // A fresh session starts before the guard window and only moves forward.
        var aligned = /[?&]AllowVideoStreamCopy=false(?:&|$)/i.test(cacheTemplate.url) &&
            /[?&]VideoCodec=h264(?:&|$)/i.test(cacheTemplate.url);
        var sessionWindow = clipCacheWindow(slot, segment, levelDetails, aligned);
        var cacheStream = createClipCacheStream(slot, sessionWindow);
        if (!cacheStream) {
            await restoreOnlinePlayback(slot, '无法创建缓存会话，正在恢复在线播放…', segment.startMs);
            return;
        }
        slot.clipCacheStream = cacheStream;
        slot.mediaCacheEnabled = false;
        slot.clipCacheLoading = true;
        slot.clipCacheReady = false;
        var generation = (slot.clipCacheGeneration || 0) + 1;
        slot.clipCacheGeneration = generation;
        var controller = new AbortController();
        slot.clipCacheController = controller;
        setPlaybackStatus(
            slot,
            'clip-cache',
            '正在建立片段缓存会话…'
        );
        setSegmentCacheLabel(
            slot,
            '缓存中',
            '正在顺序缓存 HLS 分片，就绪后从内存播放'
        );
        var cacheStage = '建立独立 HLS 缓存会话';
        try {
            const ticket = beginTicket(slot);
            if (ticket) {
                // HLS lengths may be unknown until download. Reserve a bounded
                // allowance up front so two partial sessions cannot deadlock.
                setPlaybackStatus(slot, 'clip-cache', '正在等待 HLS 缓存空间…');
                if (!cacheBudget.total) return stopOverBudget(slot);
                await ticket.request(Math.min(slot.mediaCacheLimitBytes, cacheBudget.total), true);
                await guardDownload(slot, ticket, 'both', controller.signal);
                if (slot.clipCacheGeneration !== generation) return;
            }
            diagnosticLog('clip-cache-session-created', {
                url: diagnosticSafeUrl(cacheStream.url),
                sessionStart: sessionWindow.start,
                sessionEnd: sessionWindow.end,
                state: diagnosticSlotState(slot)
            });
            var planResult = await waitForClipFragmentPlan(
                slot,
                segment,
                cacheStream,
                sessionWindow,
                controller.signal
            );
            if (slot.clipCacheGeneration !== generation || slot.activeSegment !== segment) return;
            // The first manifest reveals the actual GOP cadence. For long
            // fragments, request a matching earlier session before any media
            // fetch, rather than seeking backwards inside a running transcode.
            var required = clipCacheWindow(slot, segment, planResult.details, aligned);
            if (required.start < sessionWindow.start) {
                await stopActiveEncoding(slot, cacheStream).catch(function () {});
                if (slot.clipCacheGeneration !== generation || slot.activeSegment !== segment) return;
                cacheStream = createClipCacheStream(slot, required);
                slot.clipCacheStream = cacheStream;
                planResult = await waitForClipFragmentPlan(slot, segment, cacheStream, required, controller.signal);
                if (slot.clipCacheGeneration !== generation || slot.activeSegment !== segment) return;
            } else if (required.guardSeconds !== sessionWindow.guardSeconds) {
                // The current manifest also covers the end of the video.
                // A changed trailing guard doesn't require a new session.
                planResult.plan = clipFragmentPlan(slot, segment, planResult.details, required);
                if (!planCoversWindow(planResult.plan, required)) throw new Error('HLS 清单没有覆盖片段保护区');
                planResult.windowRange = required;
            }
            var plan = planResult.plan;
            var dependencies = clipPlanDependencies(plan);
            var resources = dependencies.concat(plan);
            var cachedWindow = planResult.windowRange;
            slot.clipCacheWindow = cachedWindow;
            diagnosticLog('clip-cache-plan', {
                fragmentCount: plan.length,
                windowStart: cachedWindow.start,
                windowEnd: cachedWindow.end,
                guardSeconds: cachedWindow.guardSeconds,
                state: diagnosticSlotState(slot)
            });
            if (slot.clipCacheGeneration !== generation || slot.activeSegment !== segment) {
                return;
            }
            var protectedKeys = new Set(resources.map(function (entry) {
                return entry.key;
            }));
            slot.clipCacheProtectedKeys = protectedKeys;
            var playbackFragment = clipPlaybackFragment(plan, segment);
            if (!playbackFragment) {
                throw new Error('HLS 清单中没有覆盖片段起点的分片');
            }
            slot.status.textContent = '正在从保护区起点顺序缓存';
            cacheStage = '下载 HLS 分片';
            var prefetchResult = await prefetchClipFragments(
                slot,
                resources,
                protectedKeys,
                controller,
                generation,
                cacheStream
            );
            if (slot.clipCacheGeneration !== generation || slot.activeSegment !== segment) return;
            diagnosticLog('clip-cache-prefetch-complete', {
                bytes: prefetchResult.bytes,
                durationMs: Math.round(prefetchResult.durationMs),
                fragments: plan.length,
                state: diagnosticSlotState(slot)
            });
            slot.clipCacheBytes = resources.reduce(function (total, entry) {
                var cached = slot.mediaCache.get(entry.key);
                return total + (cached ? cached.size || 0 : 0);
            }, 0);
            var cacheComplete = resources.every(function (entry) {
                return slot.mediaCache.has(entry.key);
            });
            if (!cacheComplete) {
                throw new Error('片段缓存不完整');
            }
            slot.clipCacheReady = false;
            if (slot.clipCacheGeneration !== generation ||
                slot.activeSegment !== segment) {
                return;
            }
            cacheStage = '切换到内存片段';
            slot.status.textContent = '缓存完整 · 正在切换到内存播放…';
            slot.cacheStream = cacheStream;
            slot.clipOfflinePlaylist = createOfflinePlaylist(plan, planResult.details, cacheStream.url);
            slot.forceClipCache = true;
            slot.mediaCacheEnabled = true;
            if (typeof slot.clipCacheActivationProvider === 'function') {
                slot.preparingClipAt = null;
                await slot.clipCacheActivationProvider(cacheStream, segment);
            } else {
                await switchSlotStream(
                    slot,
                    cacheStream,
                    '缓存完整 · 正在切换到内存播放…',
                    false,
                    segment.startMs,
                    true
                );
                await waitForClipPlaybackReady(slot, segment, controller.signal);
            }
            if (slot.clipCacheGeneration !== generation ||
                slot.activeSegment !== segment) {
                return;
            }
            slot.clipCacheReady = true;
            ticket?.ready(slot.mediaCacheBytes);
            // A slow cleanup response must not prevent immediate local reuse.
            slot.clipCacheLoading = false;
            slot.clipCacheController = null;
            slot.clipCacheStream = null;
            setSegmentCacheLabel(slot, '✓ 内存', '当前片段已完整缓存到内存');
            showTransientPlaybackStatus(slot, 'memory-ready', '内存片段已就绪');
            cacheStage = '停止服务器转码';
            var stopEncodingWarning = '';
            try {
                await stopActiveEncoding(slot, cacheStream);
            } catch (stopError) {
                // The media bytes are already complete in memory. A failure of
                // the cleanup endpoint must not discard a valid clip cache.
                stopEncodingWarning = stopError.message || String(stopError);
                console.warn(
                    '[Emby Multi Window] 片段已缓存，但停止转码请求失败：',
                    stopError
                );
            }
            if (slot.clipCacheGeneration !== generation || slot.activeSegment !== segment) {
                return;
            }
            cacheStage = '启动内存循环';
            diagnosticLog('clip-cache-ready', {
                bytes: slot.clipCacheBytes,
                stopEncodingWarning: stopEncodingWarning,
                state: diagnosticSlotState(slot)
            });
            if (slot.userPaused) {
                showTransientPlaybackStatus(slot, 'memory-ready', '内存片段已就绪 · 已暂停');
            } else if (web && slot.video.paused) {
                setPlaybackStatus(slot, 'tap-to-play', '片段已缓冲，轻触画面播放');
            } else {
                showTransientPlaybackStatus(slot, 'memory-ready', '内存片段已就绪 · ' +
                    formatBytes(slot.clipCacheBytes) +
                    ' · 保护 ' + Math.round(cachedWindow.guardSeconds) + ' 秒' +
                    (stopEncodingWarning ? ' · 转码停止请求失败' : ''), 1800);
            }
            setSegmentCacheLabel(
                slot,
                '✓ 内存',
                '当前片段已完整缓存到内存：' + formatBytes(slot.clipCacheBytes) +
                    '；片段前后保护区目标 ' +
                    Math.round(cachedWindow.guardSeconds) + ' 秒' +
                    (stopEncodingWarning ?
                        '；服务器转码停止请求失败：' + stopEncodingWarning : '')
            );
            showToast('片段已缓存到内存：' + formatBytes(slot.clipCacheBytes) +
                ' · 保护 ' + Math.round(cachedWindow.guardSeconds) + ' 秒' +
                ' · 缓存用时 ' + (prefetchResult.durationMs / 1000).toFixed(1) + ' 秒' +
                ' · ' + (prefetchResult.mediaSeconds * 1000 / Math.max(1, prefetchResult.durationMs)).toFixed(1) + '×' +
                (stopEncodingWarning ? '；但转码停止请求失败' : ''));
        } catch (error) {
            if (controller.signal.aborted ||
                slot.clipCacheGeneration !== generation) {
                return;
            }
            if (slot.ticket && /超过当前.*上限/.test(error.message)) {
                stopOverBudget(slot);
                return;
            }
            slot.clipCacheLoading = false;
            slot.clipCacheReady = false;
            slot.clipCacheController = null;
            slot.clipCacheProtectedKeys = null;
            if (cacheStream) {
                stopActiveEncoding(slot, cacheStream).catch(function () {});
            }
            slot.clipCacheStream = null;
            if ((slot.preparingClipAt != null || streamMatches(slot.stream, cacheStream)) && !slot.stopped) {
                await restoreOnlinePlayback(slot, '内存缓存失败 · 正在恢复在线播放…',
                    segment.startMs).catch(function () {});
                if (slot.activeSegment !== segment || slot.stopped || settings.mediaCacheMode === 'off') return;
            } else {
                releaseMediaCache(slot);
            }
            diagnosticLog('clip-cache-failed', {
                stage: cacheStage,
                error: diagnosticError(error),
                state: diagnosticSlotState(slot)
            }, 'error');
            setSegmentCacheLabel(
                slot,
                '在线单次',
                cacheStage + '失败：' + (error.message || error)
            );
            if (web && !slot.video.paused) {
                showTransientPlaybackStatus(slot, 'cache-failed', '未能缓存，本次播放结束后暂停');
            } else {
                setPlaybackStatus(
                    slot,
                    'cache-failed',
                    '片段缓存失败（' + cacheStage + '）：' +
                        (error.message || error)
                );
            }
            showToast('片段缓存失败（' + cacheStage + '）：' +
                (error.message || error), 10000);
        }
    }

    function loadThumbnails(slot) {
        slot.chapters = (Array.isArray(slot.item.Chapters) ? slot.item.Chapters : []).slice().sort(function (a, b) {
            return Number(a.StartPositionTicks) - Number(b.StartPositionTicks);
        });
        return fetch(slot.endpoints.thumbnailSet, {signal: slot.metadataController.signal}).then(function (response) {
            if (!response.ok) {
                throw new Error('HTTP ' + response.status);
            }
            return response.json();
        }).then(function (result) {
            slot.thumbnails = (result && Array.isArray(result.Thumbnails) ?
                result.Thumbnails : []).slice().sort(function (a, b) {
                return Number(a.PositionTicks) - Number(b.PositionTicks);
            });
        }).catch(function () {
            slot.thumbnails = [];
        });
    }

    function findEntry(entries, ticks, field) {
        var selected = null;
        (entries || []).some(function (entry) {
            if ((Number(entry[field]) || 0) <= ticks) {
                selected = entry;
                return false;
            }
            return !!selected;
        });
        return selected;
    }

    function updatePreview(slot, value) {
        var percent = Math.max(0, Math.min(1, Number(value) / 1000 || 0));
        var runtimeTicks = mediaDurationSeconds(slot) * 10000000;
        var ticks = Math.max(0, runtimeTicks * percent);
        var thumbnail = findEntry(slot.thumbnails, ticks, 'PositionTicks');
        var chapter = findEntry(slot.chapters, ticks, 'StartPositionTicks');
        var previewLabel = (chapter && chapter.Name ? chapter.Name + ' · ' : '') +
            formatTime(ticks / 10000000);
        var hasImage = !!(thumbnail && thumbnail.ImageTag);
        var requestedWidth = hasImage ? settings.previewWidth :
            Math.max(82, Math.min(220, previewLabel.length * 7 + 22));
        var width = Math.min(requestedWidth, Math.max(80, slot.tile.clientWidth - 20));
        slot.preview.style.width = width + 'px';
        slot.preview.style.left = 'clamp(' + Math.round(width / 2) + 'px,' +
            (percent * 100) + '%,calc(100% - ' + Math.round(width / 2) + 'px))';
        slot.previewText.textContent = previewLabel;
        slot.preview.classList.toggle('no-image', !hasImage);
        if (hasImage) {
            var imageUrl = new URL(slot.endpoints.thumbnailImage);
            imageUrl.searchParams.set('MaxWidth', String(settings.previewWidth));
            imageUrl.searchParams.set('Tag', thumbnail.ImageTag);
            imageUrl.searchParams.set('PositionTicks', thumbnail.PositionTicks);
            slot.previewImage.style.backgroundImage =
                'url("' + imageUrl.href.replace(/"/g, '%22') + '")';
            slot.previewImage.hidden = false;
        } else {
            slot.previewImage.style.backgroundImage = '';
            slot.previewImage.hidden = true;
        }
        slot.preview.hidden = false;
    }

    function resumeFinishedSlot(slot) {
        // Seeking after the end clears video.ended, so check membership instead.
        if (slot.stopped && slots.get(slot.id) === slot) {
            slot.stopped = false;
            slot.restartHls = isHlsStream(slot.stream);
            slot.startReported = false;
            startProgressTimer(slot);
            startSegmentBoundaryMonitor(slot);
        }
    }

    function requestUserPlayback(slot) {
        resumeFinishedSlot(slot);
        slot.userPaused = false;
        if (slot.cacheBlocked && slot.activeSegment) {
            cacheActiveSegment(slot).catch(error => showToast(error.message));
            return;
        }
        if (slot.preparingClipAt != null) return;
        if (slot.loopHeld && slot.activeSegment) {
            slot.loopHeld = false;
            seekSource(slot, slot.activeSegment.startMs);
        }
        if (!slot.stopped && !slot.switchingStream &&
            (slot.restartHls || slot.video.error || slot.playbackPhase === 'media-error' || slot.playbackPhase === 'hls-fatal' || slot.playbackPhase === 'network-stalled')) {
            var resumeMs = slot.activeSegment ? slot.activeSegment.startMs :
                (slot.video.ended ? 0 : sourceTime(slot) * 1000);
            cancelLoopSeek(slot);
            if (isHlsStream(slot.stream) || slot.originalClip) {
                // Do not try to resume a failed or expired transcode.
                restoreOnlinePlayback(slot, '正在重新连接…', resumeMs).catch(function () {
                    setPlaybackStatus(slot, 'hls-fatal', '重新连接失败，轻触画面重试');
                });
                return;
            }
            setPlaybackStatus(slot, 'reconnecting', '正在重新连接…');
            // A native WebKit video may be back in HAVE_NOTHING after a stalled
            // seek. Restore its position only after the new metadata arrives.
            attachStream(slot, slot.stream, resumeMs / 1000).catch(error =>
                setPlaybackStatus(slot, 'media-error', error.message));
            return;
        }
        if (!web || !slot.stopped) {
            slot.video.play().catch(function (error) {
                if (!web || slot.stopped || error.name === 'AbortError') { return; }
                setPlaybackStatus(slot, 'tap-to-play', error.name === 'NotAllowedError' ?
                    '轻触画面播放' : '暂时无法播放，轻触画面重试');
            });
        }
    }

    function addAudioControls(video, volume, slider) {
        if (touchPlayer) {
            // iOS can leave volume fixed at 1, while muted is still user-controllable.
            try {
                video.volume = 0.5;
                volume.hidden = video.volume !== 0.5;
                video.volume = 1;
            } catch (error) { volume.hidden = true; }
        }
        var mute = document.createElement('button');
        mute.type = 'button';
        mute.className = 'mute';
        var icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        icon.setAttribute('viewBox', '0 0 24 24');
        icon.setAttribute('width', '18');
        icon.setAttribute('height', '18');
        icon.setAttribute('fill', 'none');
        icon.setAttribute('stroke', 'currentColor');
        icon.setAttribute('stroke-width', '2');
        icon.setAttribute('stroke-linecap', 'round');
        icon.setAttribute('stroke-linejoin', 'round');
        icon.setAttribute('aria-hidden', 'true');
        var path = document.createElementNS(icon.namespaceURI, 'path');
        icon.appendChild(path);
        mute.appendChild(icon);
        volume.before(mute);
        function updateAudio() {
            mute.title = video.muted ? '打开声音' : '静音';
            mute.setAttribute('aria-label', mute.title);
            mute.setAttribute('aria-pressed', String(video.muted));
            path.setAttribute('d', 'M11 4 5 9H2V15H5L11 20Z ' +
                (video.muted ? 'M16 9l6 6M22 9l-6 6' : 'M15 8q4 4 0 8M18 5q7 7 0 14'));
            slider.value = String(!touchPlayer && video.muted ? 0 : video.volume);
        }
        mute.addEventListener('click', function () {
            if (video.muted && !volume.hidden && video.volume === 0) { video.volume = 1; }
            // Keep unmute synchronous with the gesture for Safari.
            video.muted = !video.muted;
            updateAudio();
        });
        video.addEventListener('volumechange', updateAudio);
        updateAudio();
    }

    function createTile(slot) {
        var tile = document.createElement('section');
        tile.className = 'tile';
        tile.setAttribute('data-emby-portrait-viewport', '');
        tile.setAttribute('aria-label', displayName(slot.item));
        var video = document.createElement('video');
        video.controls = false;
        // attachStream requests play after the initial seek. Native autoplay
        // could fire earlier, including during a paused switch to cached HLS.
        video.autoplay = false;
        video.defaultMuted = settings.defaultMuted;
        video.muted = settings.defaultMuted;
        video.playsInline = true;
        video.preload = 'auto';
        var title = document.createElement('div');
        title.className = 'title';
        title.textContent = displayName(slot.item);
        title.title = title.textContent;
        var dragHandle = document.createElement('button');
        dragHandle.type = 'button';
        dragHandle.className = 'drag-handle';
        dragHandle.title = '拖动调整画面顺序';
        dragHandle.setAttribute('aria-label', '拖动调整画面顺序');
        dragHandle.draggable = !touchPlayer;
        dragHandle.textContent = '⠿';
        var close = document.createElement('button');
        close.type = 'button';
        close.className = 'close';
        close.title = '关闭此视频';
        close.setAttribute('aria-label', '关闭此视频');
        close.textContent = '×';
        var status = document.createElement('div');
        status.className = 'status';
        status.textContent = '正在连接 Emby…';

        var segmentHost = document.createElement('div');
        segmentHost.className = 'segments';
        var segmentSelect = document.createElement('select');
        segmentSelect.setAttribute('aria-label', '选择循环片段');
        segmentHost.appendChild(segmentSelect);

        var seekHost = document.createElement('div');
        seekHost.className = 'seek';
        var seekSlider = document.createElement('input');
        seekSlider.type = 'range';
        seekSlider.min = '0';
        seekSlider.max = '1000';
        seekSlider.step = '1';
        seekSlider.value = '0';
        seekSlider.setAttribute('aria-label', '播放进度');
        var preview = document.createElement('div');
        preview.className = 'preview';
        preview.hidden = true;
        var previewImage = document.createElement('div');
        previewImage.className = 'preview-image';
        previewImage.hidden = true;
        var previewText = document.createElement('div');
        previewText.className = 'preview-text';
        preview.append(previewImage, previewText);
        seekHost.append(seekSlider, preview);

        var transport = document.createElement('div');
        transport.className = 'transport';
        var play = document.createElement('button');
        play.type = 'button';
        play.className = 'play';
        play.title = '播放';
        play.textContent = '▶';
        var volume = document.createElement('label');
        volume.className = 'volume';
        var volumeSlider = document.createElement('input');
        volumeSlider.type = 'range';
        volumeSlider.min = '0';
        volumeSlider.max = '1';
        volumeSlider.step = '0.01';
        volumeSlider.setAttribute('aria-label', '音量');
        volume.append(volumeSlider);
        var time = document.createElement('div');
        time.className = 'time';
        time.textContent = '0:00';
        transport.append(play, volume, time);
        addAudioControls(video, volume, volumeSlider);
        if (touchPlayer) {
            bindTouchSort(dragHandle, tile);
        }

        var controls = document.createElement('div');
        controls.className = 'controls';
        controls.append(segmentHost, seekHost, transport);
        tile.append(video, title, dragHandle, close, status, controls);
        Object.assign(slot, {
            tile: tile,
            video: video,
            status: status,
            segmentSelect: segmentSelect,
            seekSlider: seekSlider,
            preview: preview,
            previewImage: previewImage,
            previewText: previewText,
            playButton: play,
            volumeSlider: volumeSlider,
            seekDragging: false
        });

        close.addEventListener('click', function () {
            removeSlot(slot.id);
        });
        dragHandle.addEventListener('dragstart', function (event) {
            dragState = {
                tile: tile,
                target: null,
                after: false
            };
            tile.classList.add('dragging');
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData('text/plain', slot.id);
        });
        // Some Chrome builds omit `drop` when the target contains a video or
        // an overlay. Commit the last valid hover target on dragend as a
        // fallback, which is especially important for a two-tile grid.
        dragHandle.addEventListener('dragend', commitDragState);
        dragHandle.addEventListener('keydown', function (event) {
            if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
                event.preventDefault();
                moveTileByKeyboard(tile, -1);
            } else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
                event.preventDefault();
                moveTileByKeyboard(tile, 1);
            }
        });
        tile.addEventListener('dragover', function (event) {
            if (!dragState || dragState.tile === tile) {
                return;
            }
            event.preventDefault();
            event.dataTransfer.dropEffect = 'move';
            markDropTarget(tile);
        });
        tile.addEventListener('drop', function (event) {
            if (!dragState || dragState.tile === tile) {
                return;
            }
            event.preventDefault();
            commitDragState();
        });
        status.addEventListener('click', function () {
            requestUserPlayback(slot);
        });
        play.addEventListener('click', function () {
            if (slot.cacheBlocked) return requestUserPlayback(slot);
            if (slot.preparingClipAt != null) {
                slot.userPaused = !slot.userPaused;
                play.textContent = slot.userPaused ? '▶' : '❚❚';
                play.title = slot.userPaused ? '播放' : '暂停';
            } else if (video.paused) {
                requestUserPlayback(slot);
            } else {
                slot.userPaused = true;
                video.pause();
            }
        });
        volumeSlider.addEventListener('input', function () {
            video.volume = Number(volumeSlider.value);
            video.muted = video.volume === 0;
        });
        segmentSelect.addEventListener('change', function () {
            setSegmentCacheLabel(slot, '', '');
            slot.loopHeld = false;
            slot.activeSegment = slot.segments.find(function (segment) {
                return segment.id === segmentSelect.value;
            }) || null;
            slot.compacting?.abort();
            slot.compacting = null;
            if (slot.activeSegment) startSegmentBoundaryMonitor(slot);
            else cancelSegmentBoundaryMonitor(slot);
            if (slot.activeSegment) {
                resumeFinishedSlot(slot);
                slot.userPaused = false;
                var enabled = settings.mediaCacheMode !== 'off' && (canCacheOriginal(slot) ||
                    (canCacheHls() && isHlsStream(slot.cacheStreamTemplate)));
                if (!enabled && !localClip(slot) && !slot.clipCacheLoading) {
                    // Reuse the active online session, including native Safari HLS.
                    if (!slot.restartHls) seekExact(video, slot.activeSegment.startMs);
                    requestUserPlayback(slot);
                    labelNetworkPlayback(slot);
                } else if (!enabled) {
                    restoreOnlinePlayback(slot, '正在恢复在线播放…', slot.activeSegment.startMs)
                        .then(function () { if (!slot.userPaused) video.play().catch(function () {}); })
                        .catch(function (error) { showToast(error.message, 4800); });
                } else {
                    cacheActiveSegment(slot).catch(function (error) { showToast(error.message, 4800); });
                }
            } else if (localClip(slot) || slot.clipCacheLoading || slot.cacheBlocked) {
                restoreOnlinePlayback(slot, '正在恢复在线播放…')
                    .catch(function (error) { showToast(error.message, 4800); });
            }
            reportProgress(slot, 'seek');
        });
        function pointerValue(event) {
            var rect = seekSlider.getBoundingClientRect();
            return Math.max(0, Math.min(1000,
                (event.clientX - rect.left) / Math.max(1, rect.width) * 1000));
        }
        function startSliderDrag(event) {
            if (event.button !== 0) return;
            var seeking = event.currentTarget === seekSlider;
            if (seeking) slot.seekDragging = true;
            sliderPointers.set(event.pointerId, {slot: slot, seeking: seeking});
        }
        seekSlider.addEventListener('pointerdown', startSliderDrag);
        volumeSlider.addEventListener('pointerdown', startSliderDrag);
        seekSlider.addEventListener('pointerenter', function (event) {
            updatePreview(slot, pointerValue(event));
        });
        seekSlider.addEventListener('pointermove', function (event) {
            updatePreview(slot, slot.seekDragging ? seekSlider.value : pointerValue(event));
        });
        seekSlider.addEventListener('pointerleave', function () {
            if (!slot.seekDragging) {
                preview.hidden = true;
            }
        });
        seekSlider.addEventListener('input', function () {
            updatePreview(slot, seekSlider.value);
            if (Number.isFinite(video.duration) && video.duration > 0) {
                var seekDuration = localClip(slot) ? mediaDurationSeconds(slot) : video.duration;
                var seconds = seekDuration * Number(seekSlider.value) / 1000;
                if (localClip(slot) && slot.activeSegment) {
                    seconds = Math.max(slot.activeSegment.startMs / 1000,
                        Math.min(slot.activeSegment.endMs / 1000 - 0.05, seconds));
                }
                seekSource(slot, seconds * 1000);
            }
        });
        seekSlider.addEventListener('change', function () {
            preview.hidden = true;
            reportProgress(slot, 'seek');
        });
        video.addEventListener('loadedmetadata', function () {
            diagnosticLog('video-loadedmetadata', {
                state: diagnosticSlotState(slot)
            });
        });
        video.addEventListener('timeupdate', function () {
            // requestVideoFrameCallback enforces the boundary at rendered-frame
            // cadence. Use timeupdate when background rendering suppresses frames too.
            if ((typeof video.requestVideoFrameCallback !== 'function' ||
                performance.now() - (slot.lastSegmentFrameAt || 0) > 500) &&
                slot.activeSegment && !slot.loopSeeking && !video.seeking) {
                var currentMs = sourceTime(slot) * 1000;
                if (currentMs < slot.activeSegment.startMs - 500 ||
                    currentMs >= slot.activeSegment.endMs) {
                    restartSegmentLoop(slot, currentMs);
                }
            }
            var displayDuration = localClip(slot) ? mediaDurationSeconds(slot) : video.duration;
            time.textContent = formatTime(sourceTime(slot)) +
                (Number.isFinite(displayDuration) ? ' / ' + formatTime(displayDuration) : '');
            if (!slot.seekDragging && Number.isFinite(displayDuration) && displayDuration > 0) {
                seekSlider.value = String(Math.round(sourceTime(slot) / displayDuration * 1000));
            }
        });
        video.addEventListener('playing', function () {
            clearTimeout(slot.waitingTimer);
            if (!slot.clipCacheLoading) {
                status.hidden = true;
                slot.playbackPhase = '';
            }
            play.textContent = '❚❚';
            play.title = '暂停';
            reportStart(slot);
            scheduleNativeDecodeCheck(slot);
            diagnosticLog('video-playing', {
                state: diagnosticSlotState(slot)
            });
        });
        video.addEventListener('waiting', function () {
            diagnosticLog('video-waiting', {
                state: diagnosticSlotState(slot)
            }, 'warn');
            clearTimeout(slot.waitingTimer);
            slot.waitingTimer = setTimeout(function () {
                if (video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) {
                    return;
                }
                if (!slot.clipCacheReady) {
                    if (web && ['media-error', 'hls-fatal', 'tap-to-play'].includes(slot.playbackPhase)) { return; }
                    setPlaybackStatus(slot, 'network-buffering', '网络缓冲中…');
                    if (web) {
                        slot.waitingTimer = setTimeout(function () {
                            if (!slot.stopped && !slot.switchingStream && !slot.clipCacheLoading &&
                                slot.playbackPhase === 'network-buffering' &&
                                video.readyState < HTMLMediaElement.HAVE_FUTURE_DATA) {
                                setPlaybackStatus(slot, 'network-stalled', '缓冲时间较长，轻触画面重新连接');
                            }
                        }, 6000);
                    }
                    diagnosticLog('video-waiting-confirmed', {
                        source: 'network',
                        state: diagnosticSlotState(slot)
                    }, 'warn');
                    return;
                }
                if (slot.originalClip) {
                    setPlaybackStatus(slot, 'decode-waiting', '正在解码原片缓存…');
                    return;
                }
                var range = bufferedRangeAt(video, video.currentTime || 0);
                var recentCacheHit = slot.lastCacheHitAt &&
                    performance.now() - slot.lastCacheHitAt < 2000;
                setPlaybackStatus(
                    slot,
                    range ? 'decode-waiting' : 'mse-waiting',
                    range ?
                        '内存数据已写入，正在等待视频解码…' :
                        (recentCacheHit ?
                            '已从内存读取分片，正在写入播放缓冲…' :
                            '播放缓冲缺失，等待 HLS.js 从内存追加…')
                );
                diagnosticLog('video-waiting-confirmed', {
                    source: range ? 'decoder' :
                        (recentCacheHit ? 'mse-after-cache-hit' :
                            'mse-before-cache-hit'),
                    state: diagnosticSlotState(slot)
                }, 'warn');
            }, 350);
        });
        video.addEventListener('stalled', function () {
            diagnosticLog('video-stalled', {
                state: diagnosticSlotState(slot)
            }, 'warn');
        });
        video.addEventListener('pause', function () {
            if (slot.preparingClipAt != null) return;
            play.textContent = '▶';
            play.title = '播放';
            reportProgress(slot, 'pause');
            diagnosticLog('video-pause', {
                state: diagnosticSlotState(slot)
            });
        });
        video.addEventListener('play', function () {
            resumeFinishedSlot(slot);
            reportProgress(slot, 'unpause');
            diagnosticLog('video-play', {
                state: diagnosticSlotState(slot)
            });
        });
        video.addEventListener('seeking', function () {
            diagnosticLog('video-seeking', {
                state: diagnosticSlotState(slot)
            });
        });
        video.addEventListener('seeked', function () {
            finishSegmentLoopSeek(slot);
            reportProgress(slot, 'seek');
            diagnosticLog('video-seeked', {
                state: diagnosticSlotState(slot)
            });
        });
        video.addEventListener('volumechange', function () {
            reportProgress(slot, 'volumechange');
        });
        video.addEventListener('ended', function () {
            diagnosticLog('video-ended', {
                state: diagnosticSlotState(slot)
            });
            if (slot.activeSegment) {
                restartSegmentLoop(slot, slot.activeSegment.endMs);
            } else {
                // WebKit can report ended=true and paused=false, then silently
                // resume when the user drags the seek slider back.
                if (!video.paused) { video.pause(); }
                reportStopped(slot);
            }
        });
        video.addEventListener('error', function () {
            diagnosticLog('video-error', {
                mediaError: video.error ? {
                    code: video.error.code,
                    message: video.error.message || ''
                } : null,
                state: diagnosticSlotState(slot)
            }, 'error');
            if (slot.switchingStream) {
                return;
            }
            if (slot.originalClip) {
                if (!slot.clipCacheLoading && !slot.compacting && !slot.stopped) {
                    slot.originalClipFailed = true;
                    restoreOnlinePlayback(slot, '原片缓存解码失败，正在恢复在线播放…',
                        slot.activeSegment && slot.activeSegment.startMs)
                        .catch(function (error) { setPlaybackStatus(slot, 'media-error', error.message); });
                }
                return;
            }
            if (slot.rangePlayer) {
                slot.rangePlayer.fail();
                return;
            }
            if (slot.cacheStream && slot.stream.nativeTrial &&
                !slot.fallbackStarted) {
                switchToFallback(slot, 'native media error').catch(function () {});
                return;
            }
            var message = video.error ?
                '播放失败（媒体错误 ' + video.error.code + '）' : '视频播放失败';
            setPlaybackStatus(slot, 'media-error', message + (web ? '，轻触重试' : ''));
        });
        populateSegments(slot);
        return tile;
    }

    async function attachStream(slot, stream, startPositionSeconds) {
        stream = stream || slot.stream;
        if (memoryGuard && !localClip(slot) && !slot.streamGuard) {
            const owner = slot.streamGuard = new AbortController();
            try {
                await memoryGuard.acquire(stream.playMethod === 'Transcode' ? 'stream' : 'direct', owner.signal);
            } catch (error) {
                if (slot.streamGuard === owner) releaseStreamLease(slot);
                if (owner.signal.aborted && (slot.stopped || slot.stream !== stream || slot.clipCacheLoading)) return;
                throw error;
            }
            if (slot.stopped || owner.signal.aborted || slot.stream !== stream) return;
        }
        return attachMedia(slot, stream, startPositionSeconds);
    }

    function attachMedia(slot, stream, startPositionSeconds) {
        stream = stream || slot.stream;
        if (shouldUseHlsJs(slot, stream)) {
            if (!window.Hls || (typeof Hls.isSupported === 'function' && !Hls.isSupported())) {
                return Promise.reject(new Error('当前浏览器无法播放此 HLS 转码流。'));
            }
            var hlsConfig = createHlsConfig(slot, startPositionSeconds);
            if (touchPlayer && window.ManagedMediaSource) {
                // iPhone requires either an AirPlay fallback or disabled remote
                // playback before ManagedMediaSource can start streaming.
                slot.video.disableRemotePlayback = true;
                hlsConfig.preferManagedMediaSource = true;
            }
            var hls = new Hls(hlsConfig);
            slot.hls = hls;
            slot.hlsMemoryLoaderEnabled = slot.mediaCacheEnabled;
            diagnosticLog('hls-attach', {
                url: diagnosticSafeUrl(stream.url),
                memoryLoader: slot.hlsMemoryLoaderEnabled,
                forceClipCache: !!slot.forceClipCache,
                config: {
                    enableWorker: hlsConfig.enableWorker,
                    workerPath: diagnosticSafeUrl(hlsConfig.workerPath),
                    maxBufferLength: hlsConfig.maxBufferLength,
                    maxMaxBufferLength: hlsConfig.maxMaxBufferLength,
                    backBufferLength: hlsConfig.backBufferLength,
                    maxBufferSize: hlsConfig.maxBufferSize,
                    startPosition: hlsConfig.startPosition
                },
                state: diagnosticSlotState(slot)
            });
            return new Promise(function (resolve, reject) {
                var settled = false;
                slot.cancelHlsAttach = function () {
                    if (!settled) {
                        settled = true;
                        reject(new DOMException('已取消加载视频', 'AbortError'));
                    }
                };
                hls.on(Hls.Events.MANIFEST_PARSED, function (event, data) {
                    diagnosticLog('hls-manifest-parsed', {
                        levels: data && data.levels ? data.levels.length : 0,
                        audioTracks: data && data.audioTracks ?
                            data.audioTracks.length : 0,
                        state: diagnosticSlotState(slot)
                    });
                    if (settled) {
                        return;
                    }
                    settled = true;
                    slot.cancelHlsAttach = null;
                    // Manifest attachment is complete. Do not make callers wait
                    // for play() to resolve; that promise can remain pending
                    // until HLS has buffered the selected time position.
                    resolve();
                    if (slot.forceClipCache || slot.userPaused) {
                        diagnosticLog('hls-play-deferred-for-clip-cache', {
                            startPosition: hlsConfig.startPosition,
                            state: diagnosticSlotState(slot)
                        });
                        return;
                    }
                    var playPromise;
                    try {
                        playPromise = slot.video.play();
                    } catch (error) {
                        diagnosticLog('hls-play-request-failed', {
                            error: diagnosticError(error),
                            state: diagnosticSlotState(slot)
                        }, 'warn');
                        return;
                    }
                    Promise.resolve(playPromise).catch(function (error) {
                        if (slot.stopped || slot.hls !== hls) { return; }
                        if (error.name === 'NotAllowedError') {
                            setPlaybackStatus(slot, 'tap-to-play', '点击画面开始播放');
                        } else {
                            diagnosticLog('hls-play-request-failed', {
                                error: diagnosticError(error),
                                state: diagnosticSlotState(slot)
                            }, 'warn');
                        }
                    });
                });
                if (Hls.Events.LEVEL_LOADED) {
                    hls.on(Hls.Events.LEVEL_LOADED, function (event, data) {
                        var details = data && data.details;
                        var fragments = details && details.fragments || [];
                        diagnosticLog('hls-level-loaded', {
                            level: data && data.level,
                            fragmentCount: fragments.length,
                            start: fragments.length ? fragments[0].start : null,
                            end: fragments.length ?
                                fragments[fragments.length - 1].start +
                                fragments[fragments.length - 1].duration : null,
                            targetDuration: details && details.targetduration,
                            state: diagnosticSlotState(slot)
                        });
                    });
                }
                [
                    ['FRAG_LOADING', 'hls-frag-loading'],
                    ['FRAG_LOADED', 'hls-frag-loaded'],
                    ['FRAG_BUFFERED', 'hls-frag-buffered'],
                    ['BUFFER_APPENDING', 'hls-buffer-appending'],
                    ['BUFFER_APPENDED', 'hls-buffer-appended']
                ].forEach(function (entry) {
                    var eventName = Hls.Events[entry[0]];
                    if (eventName) {
                        hls.on(eventName, function (event, data) {
                            diagnosticHlsEvent(slot, entry[1], data);
                        });
                    }
                });
                hls.on(Hls.Events.ERROR, function (event, data) {
                    var details = String(data && data.details || '');
                    var type = String(data && data.type || '');
                    var expectedClipAbort = details === 'aborted' &&
                        slot.clipCacheLoading && !(data && data.fatal);
                    if (expectedClipAbort) {
                        diagnosticHlsEvent(
                            slot,
                            'hls-load-aborted-for-clip-cache',
                            data,
                            'info'
                        );
                        return;
                    }
                    slot.lastHlsError = {
                        at: Date.now(),
                        details: details,
                        type: type,
                        fatal: !!(data && data.fatal)
                    };
                    diagnosticHlsEvent(
                        slot,
                        'hls-error',
                        data,
                        data && data.fatal ? 'error' : 'warn'
                    );
                    if (slot.clipCacheReady && !(data && data.fatal) &&
                        /buffer.*(?:stall|full)|stall.*buffer/i.test(details)) {
                        console.warn(
                            '[Emby Multi Window] cached clip HLS buffer warning:',
                            slot.lastHlsError
                        );
                    }
                    if (data && data.fatal) {
                        var error = new Error('HLS 播放失败：' +
                            (data.details || data.type || '未知错误'));
                        if (!settled) {
                            settled = true;
                            reject(error);
                        } else {
                            setPlaybackStatus(slot, 'hls-fatal', error.message + (web ? '，轻触重试' : ''));
                        }
                    }
                });
                hls.loadSource(stream.url);
                hls.attachMedia(slot.video);
            });
        }
        diagnosticLog('native-stream-attach', {
            url: diagnosticSafeUrl(stream.url),
            startPosition: Number.isFinite(Number(startPositionSeconds)) ?
                Number(startPositionSeconds) : 0,
            state: diagnosticSlotState(slot)
        });
        var startSeconds = Number.isFinite(Number(startPositionSeconds)) ?
            Math.max(0, Number(startPositionSeconds)) : 0;
        // On HTTP/1.1, Chromium can hold six long-lived native requests open
        // and starve every other tab, including the Emby API. Only extra
        // windows need bounded reads. HTTP/2 and the first window stay native.
        if (slot.rangePlayer) destroyLoaders(slot);
        var ranged;
        if (slot.extraWindow && !slot.rangeFailed && stream === slot.directStream &&
            typeof EmbyOriginalClip !== 'undefined' && EmbyOriginalClip.stream && window.MediaSource && /Chrom(e|ium)\//.test(navigator.userAgent) &&
            /^http\/1\./.test(performance.getEntriesByType('navigation')[0]?.nextHopProtocol || 'http/1.1') &&
            /^(mp4|mov|m4v)$/i.test(slot.mediaSource?.Container || '')) {
            ranged = slot.rangePlayer = EmbyOriginalClip.stream(slot.video, stream.url, startSeconds, function () {
                if (slot.stopped || slot.rangePlayer !== ranged) return;
                slot.rangeFailed = true;
                var resume = slot.video.readyState ? slot.video.currentTime : startSeconds;
                destroyLoaders(slot);
                attachStream(slot, stream, resume).catch(error =>
                    setPlaybackStatus(slot, 'media-error', error.message));
            });
        }
        slot.video.src = ranged ? ranged.url : stream.url;
        var started = false;

        function requestPlay() {
            if (slot.userPaused || slot.stopped || slot.stream && !streamMatches(slot.stream, stream)) {
                return;
            }
            var playPromise;
            try {
                playPromise = slot.video.play();
            } catch (error) {
                diagnosticLog('native-play-request-failed', {
                    error: diagnosticError(error),
                    state: diagnosticSlotState(slot)
                }, 'error');
                slot.status.hidden = false;
                slot.status.textContent = error.message || '视频播放失败';
                return;
            }
            Promise.resolve(playPromise).catch(function (error) {
                if (slot.stopped || slot.stream && !streamMatches(slot.stream, stream)) { return; }
                if (error.name === 'NotAllowedError') {
                    setPlaybackStatus(slot, 'tap-to-play', '点击画面开始播放');
                    return;
                }
                diagnosticLog('native-play-request-failed', {
                    error: diagnosticError(error),
                    state: diagnosticSlotState(slot)
                }, 'error');
            });
        }

        function startAfterMetadata() {
            if (ranged && slot.rangePlayer !== ranged) return;
            if (started || slot.stopped || slot.stream && !streamMatches(slot.stream, stream)) {
                return;
            }
            started = true;
            if (startSeconds > 0) {
                seekExact(slot.video, startSeconds * 1000);
                if (slot.video.seeking) {
                    slot.video.addEventListener('seeked', requestPlay, {
                        once: true
                    });
                    return;
                }
            }
            requestPlay();
        }

        // Starting playback before metadata and the initial seek lets the
        // audio clock run at the old position while video decoding is being
        // relocated. Mount first, seek once, and only then start both tracks.
        if (slot.video.readyState >= HTMLMediaElement.HAVE_METADATA) {
            startAfterMetadata();
        } else {
            slot.video.addEventListener(
                'loadedmetadata',
                startAfterMetadata,
                {once: true}
            );
        }
        return Promise.resolve();
    }

    function startProgressTimer(slot) {
        clearInterval(slot.progressTimer);
        slot.progressTimer = setInterval(function () {
            reportProgress(slot, 'timeupdate');
        }, PROGRESS_INTERVAL_MS);
    }

    function addPayload(payload) {
        if (!payload || !payload.item || !payload.stream || !payload.endpoints) {
            throw new Error('收到的播放数据不完整。');
        }
        if (slots.size >= MAX_SLOTS) {
            throw new Error('当前版本最多同时播放 ' + MAX_SLOTS + ' 个视频。');
        }
        if (slots.has(payload.requestId) || Array.from(slots.values()).some(function (slot) {
            // Different configured Emby servers can assign the same item ID.
            if (String(slot.item.Id) !== String(payload.item.Id)) return false;
            var first = new URL(slot.endpoints.reportStart, location.href);
            var second = new URL(payload.endpoints.reportStart, location.href);
            return first.origin === second.origin && first.pathname.toLowerCase() === second.pathname.toLowerCase();
        })) {
            throw new Error('这个视频已经在多画面窗口中。');
        }
        var directStream = payload.directStream ||
            (!payload.stream.isHls ? payload.stream : null);
        var cacheStream = payload.cacheStream ||
            (payload.stream.isHls ? payload.stream : payload.fallbackStream);
        // Opening a pane always starts from the original direct stream when
        // one is available. HLS is reserved for decode fallback and clip
        // prefetch, so opening a pane cannot block on cache/transcode startup.
        var selectedStream = directStream || cacheStream;
        var slot = Object.assign({}, payload, {
            id: payload.requestId,
            metadataController: new AbortController(),
            userPaused: false,
            restartHls: false,
            stream: selectedStream,
            directStream: directStream,
            cacheStream: cacheStream,
            cacheStreamTemplate: cacheStream,
            fallbackStream: streamMatches(selectedStream, directStream) ?
                cacheStream : null,
            startPositionMs: Math.max(0, Number(payload.startPositionTicks) || 0) / 10000,
            segments: [],
            thumbnails: [],
            chapters: [],
            activeSegment: null,
            startReported: false,
            stopped: false,
            hls: null,
            hlsMemoryLoaderEnabled: false,
            fallbackStarted: false,
            switchingStream: false,
            videoDecodeTimer: null,
            waitingTimer: null,
            mediaCache: new Map(),
            mediaCacheInflight: new Map(),
            mediaCacheBytes: 0,
            cacheHits: 0,
            cacheNetworkLoads: 0,
            clipCacheBytes: 0,
            clipCacheLoading: false,
            preparingClipAt: null,
            loopHeld: false,
            clipCacheReady: false,
            clipCacheGeneration: 0,
            clipCacheController: null,
            clipCacheStream: null,
            clipCacheProtectedKeys: null,
            clipCacheWindow: null,
            clipOfflinePlaylist: null,
            originalClip: null,
            originalClipFailed: false,
            recoveringCache: false,
            directPlaybackFailed: false,
            segmentFrameCallbackId: null,
            lastHlsError: null,
            loopSeeking: false,
            loopSeekTimer: null,
            forceClipCache: false,
            mediaCacheEnabled: false,
            mediaCacheLimitBytes: clampMediaCacheLimit(
                settings.mediaCacheLimitMb
            ) * 1024 * 1024,
            statusHideTimer: null,
            progressTimer: null,
            diagnosticTimer: null
        });
        diagnosticLog('slot-added', {
            stream: {
                url: diagnosticSafeUrl(selectedStream && selectedStream.url),
                isHls: isHlsStream(selectedStream),
                directAvailable: !!directStream,
                cacheAvailable: !!cacheStream
            },
            state: diagnosticSlotState(slot)
        });
        var tile = createTile(slot);
        slots.set(slot.id, slot);
        grid.appendChild(tile);
        updateGrid();
        notifyPlayerChange();
        var initialStartSeconds = slot.startPositionMs / 1000;
        slot.startPositionMs = 0;
        // Optional metadata can be much slower than playback, especially
        // while Emby generates previews. It must not block the next pane.
        loadThumbnails(slot);
        slot.segmentsReady = loadSegments(slot).catch(function () {});
        return Promise.resolve(cacheBudget ? cacheBudget.open(slot) : undefined)
            .then(function () {
                if (!slot.stopped) return attachStream(slot, slot.stream, initialStartSeconds);
            })
            .then(function () {
                if (slot.stopped) { return; }
                startProgressTimer(slot);
                if (web) { return slot.id; }
                slot.diagnosticTimer = setInterval(function () {
                    if (slot.activeSegment && !slot.stopped) {
                        diagnosticLog('playback-snapshot', {
                            state: diagnosticSlotState(slot)
                        });
                    }
                }, 2000);
                showToast('已加入：' + displayName(slot.item));
            }).catch(function (error) {
                if (error.name === 'AbortError' && slot.stopped && !slots.has(slot.id)) return;
                diagnosticLog('slot-add-failed', {
                    error: diagnosticError(error),
                    state: diagnosticSlotState(slot)
                }, 'error');
                if (slots.get(slot.id) === slot) { removeSlot(slot.id); }
                throw error;
            });
    }

    async function drainPending(requestId) {
        if (draining) {
            drainAgain = true;
            return;
        }
        draining = true;
        try {
            if (settingsReadyPromise) {
                await settingsReadyPromise;
            }
            var currentWindowId = await playerWindowIdPromise;
            var all = await chrome.storage.session.get(null);
            var keys = Object.keys(all).filter(function (key) {
                var envelope = all[key];
                return key.indexOf(PENDING_PREFIX) === 0 &&
                    (!requestId || key === PENDING_PREFIX + requestId) &&
                    (!envelope.targetWindowId ||
                        envelope.targetWindowId === currentWindowId);
            });
            for (var i = 0; i < keys.length; i += 1) {
                var key = keys[i];
                var envelope = all[key];
                var payload = envelope.payload || envelope;
                var result = {type: 'EMBY_MULTIWINDOW_JOIN_RESULT', requestId: payload.requestId, ok: false};
                try {
                    await addPayload(payload);
                    result.ok = slots.has(payload.requestId) && !slots.get(payload.requestId).stopped;
                    if (!result.ok) result.error = '多画面已关闭。';
                } catch (error) {
                    result.error = error.message || '加入视频失败。';
                    showToast(result.error, 5200);
                } finally {
                    // addPayload cleans up any attached stream on failure.
                    // Rejected duplicates never started a transcode.
                    if (payload.confirmJoin) {
                        await chrome.runtime.sendMessage(result).catch(function () {});
                    }
                    await chrome.storage.session.remove(key);
                }
            }
        } finally {
            draining = false;
            if (drainAgain) {
                drainAgain = false;
                drainPending();
            }
        }
    }

    function hideControls() {
        clearTimeout(controlsTimer);
        stage.classList.add('controls-hidden');
        slots.forEach(function (slot) {
            slot.preview.hidden = true;
        });
    }

    function scheduleControlsIdle() {
        clearTimeout(controlsTimer);
        // A stationary pointer is not idle if the user is still scrubbing.
        if (!sliderPointers.size && !keyboardControl) {
            controlsTimer = setTimeout(hideControls, settings.controlsIdleMs);
        }
    }

    function revealControls(event) {
        // A layout or playback update can wake the per-video controls without
        // revealing the window toolbar in the middle of the picture.
        if (event && (event.pointerType || event.type === 'keydown')) {
            var pointing = event.pointerType === 'mouse' || event.pointerType === 'pen';
            stage.classList.toggle('toolbar-away', pointing && event.clientY > 56 &&
                !windowTools.contains(event.target));
        }
        stage.classList.remove('controls-hidden');
        scheduleControlsIdle();
    }

    function onQueueUpdated(message) {
        if (message && message.type === 'EMBY_MULTIWINDOW_QUEUE_UPDATED') {
            playerWindowIdPromise.then(function (windowId) {
                if (!message.targetWindowId || message.targetWindowId === windowId) {
                    drainPending(message.requestId);
                }
            });
        }
    }
    if (!web) { chrome.runtime.onMessage.addListener(onQueueUpdated); }
    chrome.storage.onChanged.addListener(function (changes, area) {
        if (area === 'sync' && changes.defaultMuted) {
            // A new default must never change sound on a running pane.
            var muted = changes.defaultMuted.newValue;
            settings.defaultMuted = typeof muted === 'boolean' ? muted : touchPlayer;
        }
        if (area === 'sync' && changes.previewWidth) {
            settings.previewWidth = Math.max(180,
                Math.min(520, Number(changes.previewWidth.newValue) || 280));
            document.documentElement.style.setProperty(
                '--preview-width',
                settings.previewWidth + 'px'
            );
        }
        if (area === 'sync' && changes.controlsIdleSeconds) {
            settings.controlsIdleMs = clampControlsIdleMs(
                changes.controlsIdleSeconds.newValue
            );
            revealControls();
        }
        if (area === 'sync' && (changes.mediaCacheMode || changes.mediaCacheLimitMb)) {
            var previousMode = settings.mediaCacheMode;
            var previousLimit = settings.mediaCacheLimitMb;
            if (changes.mediaCacheMode) {
                settings.mediaCacheMode = changes.mediaCacheMode.newValue === 'off' ? 'off' : 'memory';
            }
            if (changes.mediaCacheLimitMb) {
                settings.mediaCacheLimitMb = clampMediaCacheLimit(changes.mediaCacheLimitMb.newValue);
            }
            slots.forEach(function (slot) {
                slot.mediaCacheLimitBytes = settings.mediaCacheLimitMb * 1024 * 1024;
                if (!slot.activeSegment || slot.stopped) return;
                if (settings.mediaCacheMode === 'off') {
                    if (localClip(slot) || slot.clipCacheLoading || slot.cacheBlocked) {
                        restoreOnlinePlayback(slot, '片段缓存已关闭 · 正在恢复在线播放…')
                            .catch(function (error) { showToast(error.message, 4800); });
                    } else {
                        setSegmentCacheLabel(slot, '在线', '正在在线循环');
                        if (slot.loopHeld) requestUserPlayback(slot);
                    }
                    return;
                }
                if (slot.ticket && slot.clipCacheLoading && slot.ticket.bytes > slot.mediaCacheLimitBytes) {
                    stopOverBudget(slot);
                    return;
                }
                if (slot.ticket && slot.clipCacheReady) {
                    // Existing loops are protected even when new limits are lower.
                    compactOriginal(slot, false);
                    return;
                }
                if ((slot.clipCacheBytes > slot.mediaCacheLimitBytes || !trimMediaCache(slot, slot.clipCacheProtectedKeys)) &&
                    (slot.clipCacheReady || slot.clipCacheLoading)) {
                    restoreOnlinePlayback(slot, '缓存超过新容量上限 · 正在恢复在线播放…')
                        .catch(function (error) { showToast(error.message, 4800); });
                } else if (!slot.clipCacheReady && !slot.clipCacheLoading &&
                    (previousMode === 'off' || settings.mediaCacheLimitMb > previousLimit)) {
                    if (slot.loopHeld) {
                        slot.loopHeld = false;
                        slot.userPaused = false;
                    }
                    cacheActiveSegment(slot).catch(function (error) { showToast(error.message, 4800); });
                }
            });
        }
        if (!web && area === 'session' && Object.keys(changes).some(function (key) {
            return key.indexOf(PENDING_PREFIX) === 0 && changes[key].newValue;
        })) {
            drainPending();
        }
    });
    ['pointermove', 'pointerdown', 'keydown'].forEach(function (name) {
        stage.addEventListener(name, function (event) {
            // Wait for a tap. Revealing controls under a second finger can
            // turn the intended pinch into a seek, pause or even a close.
            if (event.pointerType === 'touch' && event.target.tagName === 'VIDEO') return;
            keyboardControl = name === 'keydown' && event.target.closest('.tile, #windowTools') ? event.target : null;
            revealControls(event);
        });
    });
    // A touch browser may hit-test again between pointerup and click. Wait
    // until click so showing a close button under the finger cannot fire it.
    var tappedVideo = null;
    stage.addEventListener('pointerdown', function () { tappedVideo = null; }, true);
    stage.addEventListener('pointerup', function (event) {
        if (event.pointerType === 'touch' && event.target.tagName === 'VIDEO' && event.isPrimary) {
            tappedVideo = event.target;
        }
    });
    stage.addEventListener('click', function (event) {
        if (event.target !== tappedVideo) return;
        tappedVideo = null;
        if (stage.classList.contains('controls-hidden') || stage.classList.contains('toolbar-away')) {
            stage.classList.remove('toolbar-away');
            revealControls();
        } else hideControls();
    });
    // Native range controls can finish a drag outside the original tile.
    function finishSliderDrag(pointerId) {
        var drag = sliderPointers.get(pointerId);
        if (!sliderPointers.delete(pointerId)) return;
        if (drag.seeking && !Array.from(sliderPointers.values()).some(function (other) {
            return other.seeking && other.slot === drag.slot;
        })) {
            drag.slot.seekDragging = false;
            drag.slot.preview.hidden = true;
        }
        scheduleControlsIdle();
    }
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(function (name) {
        window.addEventListener(name, function (event) {
            finishSliderDrag(event.pointerId);
        }, true);
    });
    window.addEventListener('blur', function () {
        if (!sliderPointers.size && !keyboardControl) return;
        keyboardControl = null;
        sliderPointers.forEach(function (_, id) { finishSliderDrag(id); });
        scheduleControlsIdle();
    });
    // The first Tab may originate outside the player, after the controls faded.
    stage.addEventListener('focusin', function (event) {
        if (!sliderPointers.size && event.target.closest('.tile, #windowTools') && event.target.matches(':focus-visible')) {
            keyboardControl = event.target;
            stage.classList.remove('toolbar-away');
            revealControls();
        }
    });
    stage.addEventListener('focusout', function (event) {
        if (event.target !== keyboardControl) return;
        keyboardControl = null;
        scheduleControlsIdle();
    });
    if (layoutMode) layoutMode.addEventListener('change', function () {
        settings.playerLayout = layoutPreference(layoutMode.value);
        updateGrid();
        revealControls();
        // Save a default for future windows. Other open player windows keep
        // their own layout, for example on landscape and portrait monitors.
        chrome.storage.sync.set({ playerLayout: settings.playerLayout }).catch(function (error) {
            console.warn('[Emby Multi Window] 无法保存画面布局', error);
            showToast('布局已切换，但无法保存设置', 4800);
        });
    });
    function toggleFullscreen() {
        try {
            var exit = document.exitFullscreen || document.webkitExitFullscreen;
            var enter = stage.requestFullscreen || stage.webkitRequestFullscreen;
            var action = document.fullscreenElement || document.webkitFullscreenElement ?
                exit.call(document) : enter.call(stage, {navigationUI: 'hide'});
            // Apply the new geometry as soon as the fullscreen promise
            // settles. The browser may dispatch fullscreenchange a frame later.
            Promise.resolve(action).then(syncFullscreen).catch(function (error) {
                showToast(error.message || '无法进入全屏，请使用浏览器的全屏功能。', 4800);
            });
        } catch (error) {
            showToast('此浏览器无法进入全屏，请使用浏览器的全屏功能。', 4800);
        }
    }
    fullscreenButton.hidden = !(document.fullscreenEnabled || document.webkitFullscreenEnabled);
    fullscreenButton.addEventListener('click', toggleFullscreen);
    var fullscreenMode;
    function syncFullscreen() {
        var element = document.fullscreenElement || document.webkitFullscreenElement;
        // F11 can put the browser in fullscreen without a fullscreen element.
        var mode = element === stage ? 'player' : fullscreenDisplay?.matches ? 'browser' : 'window';
        if (fullscreenMode === mode) return;
        fullscreenMode = mode;
        stage.classList.toggle('is-fullscreen', mode !== 'window');
        updateGrid();
        var active = mode === 'player';
        fullscreenButton.textContent = active ? '⤢' : '⛶';
        fullscreenButton.title = active ? '退出全屏（Esc / F）' : '全屏（F / 双击画面）';
        fullscreenButton.setAttribute('aria-label', active ? '退出全屏' : '全屏');
        fullscreenButton.setAttribute('aria-pressed', String(active));
        revealControls();
    }
    document.addEventListener('fullscreenchange', syncFullscreen);
    document.addEventListener('webkitfullscreenchange', syncFullscreen);
    fullscreenDisplay?.addEventListener?.('change', syncFullscreen);
    stage.addEventListener('dblclick', function (event) {
        if (event.target === stage || event.target === grid || event.target.tagName === 'VIDEO') {
            event.preventDefault();
            toggleFullscreen();
        }
    });
    document.addEventListener('keydown', function (event) {
        if (event.key.toLowerCase() !== 'f' || event.repeat || event.ctrlKey || event.altKey || event.metaKey ||
            event.target.closest('input, select, textarea, [contenteditable="true"]')) { return; }
        event.preventDefault();
        toggleFullscreen();
    });
    function openExtensionWindow() {
        newWindowButton.disabled = true;
        chrome.runtime.sendMessage({
            type: 'EMBY_MULTIWINDOW_NEW_PLAYER'
        }).then(function (response) {
            if (!response || !response.ok) {
                throw new Error(response && response.error || '无法创建新的播放窗口。');
            }
            showToast('已新建播放窗口；后续视频将加入新窗口');
        }).catch(function (error) {
            showToast(error.message || '无法创建新的播放窗口。', 4800);
        }).finally(function () {
            newWindowButton.disabled = false;
        });
    }
    if (!web) { newWindowButton.addEventListener('click', openExtensionWindow); }
    window.addEventListener('error', function (event) {
        diagnosticLog('window-error', {
            message: event.message || '',
            filename: diagnosticSafeUrl(event.filename),
            line: event.lineno || 0,
            column: event.colno || 0,
            error: diagnosticError(event.error)
        }, 'error');
    });
    window.addEventListener('unhandledrejection', function (event) {
        diagnosticLog('unhandled-rejection', {
            error: diagnosticError(event.reason)
        }, 'error');
    });
    window.addEventListener('pagehide', function () {
        if (web) {
            slots.forEach(function (slot) { removeSlot(slot.id, true); });
            return;
        }
        diagnosticLog('player-pagehide', {
            slots: Array.from(slots.values()).map(diagnosticSlotState)
        });
        flushDiagnosticLogsOnPageHide();
    });
    function closeExtensionWindow() {
        slots.forEach(function (slot) {
            reportStopped(slot, true);
            destroyMedia(slot);
        });
    }
    if (!web) { window.addEventListener('beforeunload', closeExtensionWindow); }

    settingsReadyPromise = chrome.storage.sync.get({
        previewWidth: 280,
        controlsIdleSeconds: DEFAULT_CONTROLS_IDLE_MS / 1000,
        playerLayout: settings.playerLayout,
        defaultMuted: settings.defaultMuted,
        mediaCacheMode: 'memory',
        mediaCacheLimitMb: DEFAULT_MEDIA_CACHE_LIMIT_MB,
        mediaCacheLimitVersion: 0
    }).then(function (stored) {
        var migratedLimit = stored.mediaCacheLimitMb;
        var migration = Promise.resolve();
        if (!web && Number(stored.mediaCacheLimitVersion) < MEDIA_CACHE_LIMIT_VERSION &&
            Number(migratedLimit) === 256) {
            migratedLimit = DEFAULT_MEDIA_CACHE_LIMIT_MB;
        }
        if (!web && Number(stored.mediaCacheLimitVersion) < MEDIA_CACHE_LIMIT_VERSION) {
            migration = chrome.storage.sync.set({
                mediaCacheLimitMb: clampMediaCacheLimit(migratedLimit),
                mediaCacheLimitVersion: MEDIA_CACHE_LIMIT_VERSION
            }).catch(function (error) {
                console.warn('[Emby Multi Window] 无法保存缓存容量迁移', error);
            });
        }
        settings.previewWidth = Math.max(180,
            Math.min(520, Number(stored.previewWidth) || 280));
        document.documentElement.style.setProperty(
            '--preview-width',
            settings.previewWidth + 'px'
        );
        settings.controlsIdleMs = clampControlsIdleMs(
            stored.controlsIdleSeconds
        );
        settings.playerLayout = layoutPreference(stored.playerLayout);
        settings.defaultMuted = typeof stored.defaultMuted === 'boolean' ? stored.defaultMuted : touchPlayer;
        updateGrid();
        settings.mediaCacheMode = stored.mediaCacheMode === 'off' ?
            'off' : 'memory';
        settings.mediaCacheLimitMb = clampMediaCacheLimit(migratedLimit);
        return migration;
    });
    syncFullscreen();
    window.addEventListener('resize', function () {
        if (grid.dataset.layout !== currentLayout()) { updateGrid(); }
    });
    if (web) {
        window.EmbyMultiWindowPlayer = {
            add: async function (payload) {
                await settingsReadyPromise;
                return addPayload(payload);
            },
            items: function () {
                var tiles = Array.from(grid.querySelectorAll('.tile'));
                return Array.from(slots.values()).sort(function (a, b) {
                    return tiles.indexOf(a.tile) - tiles.indexOf(b.tile);
                }).map(function (slot) { return {id: slot.id, item: slot.item}; });
            },
            remove: function (id) { removeSlot(id); },
            clear: function () { slots.forEach(function (slot) { removeSlot(slot.id); }); },
            toast: showToast,
            compact: function (manual) {
                slots.forEach(slot => compactOriginal(slot, manual));
            },
            canCache: canCache
        };
    } else {
        // Drop the old window's count when the player tab was reloaded.
        notifyPlayerChange();
        settingsReadyPromise.finally(function () { drainPending(); });
    }
})(document.body.dataset.multiWindow === 'web', typeof chrome !== 'undefined' ? chrome : null);
