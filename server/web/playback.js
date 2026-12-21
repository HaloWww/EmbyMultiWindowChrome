(function () {
    'use strict';

    function uniqueId() {
        // randomUUID is unavailable on plain HTTP LAN origins.
        const bytes = crypto.getRandomValues(new Uint8Array(16));
        return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    }

    function browserProfile() {
        const video = document.createElement('video');
        const mp4 = ['h264'];
        if (video.canPlayType('video/mp4; codecs="hvc1.1.6.L93.B0"')) mp4.push('hevc');
        if (video.canPlayType('video/mp4; codecs="av01.0.05M.08"')) mp4.push('av1');
        const direct = [{
            Type: 'Video', Container: 'mp4,m4v,mov', VideoCodec: mp4.join(','), AudioCodec: 'aac,mp3'
        }];
        if (video.canPlayType('video/webm; codecs="vp9,opus"')) {
            direct.push({Type: 'Video', Container: 'webm', VideoCodec: 'vp9,vp8', AudioCodec: 'opus,vorbis'});
        }
        return {
            SupportedMediaTypes: 'Video',
            // Same negotiation ceiling as Emby Web 4.9's browserdeviceprofile.
            // Omitting it makes Emby default to 8 Mbps and can downscale 4K.
            // The server chooses the actual encoder rate and enforces its limits.
            MaxStreamingBitrate: 200000000,
            DirectPlayProfiles: direct,
            TranscodingProfiles: [{
                Type: 'Video', Context: 'Streaming', Protocol: 'hls', Container: 'ts',
                VideoCodec: 'h264', AudioCodec: 'aac', MaxAudioChannels: '2',
                MinSegments: 1, BreakOnNonKeyFrames: true
            }],
            ContainerProfiles: [], CodecProfiles: [], ResponseProfiles: [], SubtitleProfiles: []
        };
    }

    function playbackInfo(client, itemId, deviceId, profile, signal, sourceId) {
        // Emby 4.9 expects the playback options in the query and DeviceProfile in JSON.
        // A forced HLS request for the same source supplies a cache/fallback template.
        // Encoding starts only if the player actually requests its playlist.
        return client.request('Items/' + itemId + '/PlaybackInfo', {
            method: 'POST', deviceId, signal, body: {DeviceProfile: profile},
            params: {
                UserId: client.userId, IsPlayback: true, AutoOpenLiveStream: false,
                EnableDirectPlay: false, EnableDirectStream: !sourceId,
                EnableTranscoding: true, MaxStreamingBitrate: profile.MaxStreamingBitrate,
                // Stream-copy keyframes can drift from the cached loop's timestamp.
                AllowVideoStreamCopy: false, AllowAudioStreamCopy: true,
                StartTimeTicks: 0, SubtitleStreamIndex: -1,
                ...(sourceId ? {MediaSourceId: sourceId} : {})
            }
        });
    }

    function mediaUrl(client, value, params) {
        // PlaybackInfo often returns "/videos/..." relative to the Emby API,
        // including when Emby is mounted under a reverse proxy's path prefix.
        const videos = new URL(client.url('Videos/'));
        const candidate = new URL(value, location.origin + '/');
        if (candidate.origin !== location.origin || candidate.username || candidate.password) {
            return null;
        }
        if (!candidate.pathname.toLowerCase().startsWith(videos.pathname.toLowerCase())) {
            if (!/^\/(?:emby\/)?videos\//i.test(candidate.pathname)) return null;
            candidate.pathname = candidate.pathname.replace(/^\/(?:emby\/)?videos\//i, videos.pathname);
        }
        // Preserve the server's chosen tracks and codec limits. Normalize only
        // parameters the shared player later updates with case-sensitive .set().
        for (const key of Array.from(candidate.searchParams.keys())) {
            if (/^(api_key|x-emby-token|deviceid|mediasourceid|playsessionid|starttimeticks)$/i.test(key)) {
                candidate.searchParams.delete(key);
            }
        }
        for (const [key, val] of Object.entries(params)) candidate.searchParams.set(key, val);
        return candidate.href;
    }

    function streamFor(client, itemId, deviceId, info, source, hls) {
        if (!source.Id || source.IsInfiniteStream || source.RequiresOpening) return null;
        let path;
        if (hls) {
            path = source.TranscodingUrl;
            if (!path || source.SupportsTranscoding === false ||
                !(source.TranscodingSubProtocol === 'hls' || /\.m3u8(?:$|[?#])/i.test(path))) return null;
        } else {
            if (source.SupportsDirectStream === false ||
                (!source.SupportsDirectStream && !source.DirectStreamUrl)) return null;
            path = source.DirectStreamUrl || 'Videos/' + itemId + '/stream?Static=true';
        }
        const playSessionId = info.PlaySessionId || uniqueId();
        const url = mediaUrl(client, path, {
            api_key: client.token, DeviceId: deviceId, MediaSourceId: source.Id, PlaySessionId: playSessionId
        });
        return url && {
            url, playSessionId, isHls: hls, nativeTrial: !hls,
            playMethod: hls ? 'Transcode' : 'DirectStream'
        };
    }

    function endpoints(client, itemId, deviceId, source, stream) {
        const url = (path, extra) => client.url(path, {
            api_key: client.token, DeviceId: deviceId, 'X-Emby-Device-Id': deviceId, ...extra
        });
        return {
            reportStart: url('Sessions/Playing'),
            reportProgress: url('Sessions/Playing/Progress'),
            reportStopped: url('Sessions/Playing/Stopped'),
            stopEncoding: url('Videos/ActiveEncodings/Delete', {PlaySessionId: stream.playSessionId}),
            segments: url('SegmentLoop/Segments/' + itemId),
            thumbnailSet: url('Items/' + itemId + '/ThumbnailSet', {MediaSourceId: source.Id, Width: 400}),
            thumbnailImage: url('Items/' + itemId + '/Images/Thumbnail', {MediaSourceId: source.Id})
        };
    }

    async function prepare(client, itemId, signal) {
        if (!client.userId || !client.token) throw new Error('请先登录 Emby。');
        if (!itemId || !/^[\w-]+$/.test(itemId)) throw new Error('无效的影片编号。');
        const id = String(itemId);
        const item = await client.request('Users/' + encodeURIComponent(client.userId) + '/Items/' + id, {
            params: {Fields: 'Chapters', EnableImages: false}, signal
        });
        if (!item || String(item.Id) !== id || item.MediaType !== 'Video' || item.IsFolder ||
            item.PlayAccess === 'None' || item.Type === 'TvChannel') {
            throw new Error('请选择当前账号可播放的视频。');
        }

        const requestId = uniqueId();
        const deviceId = client.deviceId + '-' + requestId;
        const profile = browserProfile();
        // Some WebKit builds never increment totalVideoFrames, even when
        // direct playback works. Never offer a fallback the device cannot play.
        const video = document.createElement('video');
        const supportsHls = Boolean(video.canPlayType('application/vnd.apple.mpegurl') ||
            video.canPlayType('application/x-mpegURL') || window.Hls?.isSupported?.());
        const info = await playbackInfo(client, id, deviceId, profile, signal);
        if (info.ErrorCode === 'NotAllowed') throw new Error('当前账号没有播放权限。');
        if (info.ErrorCode === 'RateLimitExceeded') throw new Error('已达到服务器的播放限制。');
        const options = (info.MediaSources || []).map(source => ({
            source,
            directStream: streamFor(client, id, deviceId, info, source, false),
            cacheStream: supportsHls ? streamFor(client, id, deviceId, info, source, true) : null
        }));
        const choice = options.find(o => o.directStream) || options.find(o => o.cacheStream);
        if (info.ErrorCode || !choice) throw new Error('没有可播放的同源视频流，请检查格式和转码权限。');

        const {source, directStream} = choice;
        let {cacheStream} = choice;
        if (supportsHls && directStream && !cacheStream && source.SupportsTranscoding !== false) {
            try {
                const fallback = await playbackInfo(client, id, deviceId, profile, signal, source.Id);
                const same = (fallback.MediaSources || []).find(s => s.Id === source.Id);
                if (!fallback.ErrorCode && same) {
                    cacheStream = streamFor(client, id, deviceId, fallback, same, true);
                }
            } catch (error) {
                // A server without transcoding may still allow the original stream.
                if (error.name === 'AbortError' || error.status === 401) throw error;
            }
        }

        const stream = directStream || cacheStream;
        item.RunTimeTicks = source.RunTimeTicks || item.RunTimeTicks;
        item.Chapters = source.Chapters?.length ? source.Chapters : item.Chapters;
        return {
            cacheIdentity: JSON.stringify([location.pathname, client.userId, id, source.Id, source.ETag,
                item.Etag || item.ETag, source.Size, source.RunTimeTicks, source.DateModified || item.DateModified]),
            requestId, item, mediaSource: source, stream, directStream, cacheStream, extraWindow: client.extraWindow,
            fallbackStream: directStream ? cacheStream : null,
            startPositionTicks: Math.max(0, Number(item.UserData?.PlaybackPositionTicks) || 0),
            endpoints: endpoints(client, id, deviceId, source, stream)
        };
    }

    window.MultiWindowPlayback = {prepare};
})();
