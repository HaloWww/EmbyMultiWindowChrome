// Build a seekable MP4 in memory. Only sample tables and timestamps change.
// Audio and video samples are slices of the same static Emby source.
var EmbyOriginalClip = (function () {
    'use strict';

    const MiB = 1024 * 1024;
    const MAX_INDEX = 24 * MiB;
    const MAX_SAMPLES = 8000000;

    function check(ok, message) {
        if (!ok) throw new Error(message || '不支持该 MP4 索引');
    }

    function view(bytes) {
        return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    }

    function integer(data, offset, wide, signed) {
        const value = wide ?
            Number(signed ? data.getBigInt64(offset) : data.getBigUint64(offset)) :
            (signed ? data.getInt32(offset) : data.getUint32(offset));
        check(Number.isSafeInteger(value));
        return value;
    }

    function words(...values) {
        const result = new Uint8Array(values.length * 4);
        const data = view(result);
        values.forEach((value, i) => data.setUint32(i * 4, value));
        return result;
    }

    function join(...parts) {
        const result = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
        let pos = 0;
        for (const part of parts) {
            result.set(part, pos);
            pos += part.length;
        }
        return result;
    }

    function box(type, ...parts) {
        const bytes = join(new Uint8Array(8), ...parts);
        view(bytes).setUint32(0, bytes.length);
        for (let i = 0; i < 4; i++) bytes[4 + i] = type.charCodeAt(i);
        return bytes;
    }

    function tag(bytes, pos) {
        return String.fromCharCode(...bytes.subarray(pos, pos + 4));
    }

    function header(bytes, available) {
        const data = view(bytes);
        const size = data.getUint32(0);
        const length = size === 1 ? integer(data, 8, true) : size || available;
        const skip = size === 1 ? 16 : 8;
        check(length >= skip && length <= available);
        return {type: tag(bytes, 4), length, skip};
    }

    function children(bytes) {
        const result = {};
        for (let pos = 0, count = 0; pos < bytes.length;) {
            check(++count <= 256);
            const {type, length, skip} = header(bytes.subarray(pos), bytes.length - pos);
            const raw = bytes.subarray(pos, pos + length);
            const body = raw.subarray(skip);
            const item = {raw, body, data: view(body), skip};
            if (type === 'trak') (result.trak ||= []).push(item);
            else result[type] = item;
            pos += length;
        }
        return result;
    }

    // Request explicit, bounded ranges. A proxy ignoring Range must never
    // cause an entire movie to be buffered as a fallback.
    function reader(url, signal, pool, indexBudget, beforeFetch) {
        // A compacted clip must be independent of its parent Blob. Copy only
        // selected bytes, never retain a slice referencing the whole source.
        const local = typeof Blob !== 'undefined' && url instanceof Blob;
        let total = local ? url.size : pool?.size, etag = pool?.etag, prefix;
        async function range(start, length, media) {
            if (!pool) return fetchRange(start, length);
            const parts = [];
            const end = start + length;
            for (let pos = start; pos < end;) {
                if (signal?.aborted) throw new DOMException('取消读取', 'AbortError');
                const found = pool.entries.find(r => r.start <= pos && pos < r.end);
                let bytes;
                if (found) {
                    const stop = Math.min(end, found.end);
                    bytes = new Uint8Array(await found.blob.slice(pos - found.start, stop - found.start).arrayBuffer());
                    pool.saved += bytes.length;
                } else {
                    let stop = end;
                    for (const r of pool.entries) if (r.start > pos) stop = Math.min(stop, r.start);
                    bytes = await fetchRange(pos, stop - pos);
                    if (signal?.aborted) throw new DOMException('取消读取', 'AbortError');
                    pool.size = total;
                    pool.etag = etag;
                    if (!media || pool.media + bytes.length <= 24 * MiB) {
                        const blob = new Blob([bytes]);
                        pool.entries.push({start: pos, end: pos + bytes.length, blob, media});
                        if (media) pool.media += bytes.length;
                        else pool.index += bytes.length;
                        // Reuse the exact immutable part in the output MP4.
                        if (!parts.length && pos + bytes.length === end) bytes.part = blob;
                    }
                }
                parts.push(bytes);
                pos += bytes.length;
                if (pos >= total) break;
            }
            return parts.length === 1 ? parts[0] : join(...parts);
        }
        async function read(start, length, media = false) {
            check(length > 0 && start >= 0 && (!total || start + length <= total));
            // A tail-indexed MP4 may already have its first media samples in
            // the header probe. Do not request those bytes a second time.
            if (prefix && start < prefix.length) {
                const known = prefix.subarray(start, start + length);
                return known.length === length ? known : join(known, await read(prefix.length, length - known.length, media));
            }
            if (signal?.aborted) throw new DOMException('取消读取', 'AbortError');
            if (local) return new Uint8Array(await url.slice(start, start + length).arrayBuffer());
            return range(start, length, media);
        }
        async function fetchRange(start, length) {
            if (beforeFetch) await beforeFetch();
            const response = await fetch(url, {
                headers: {Range: 'bytes=' + start + '-' + (start + length - 1)},
                signal, credentials: 'omit', cache: 'no-store', maxResponseBytes: length
            });
            const match = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(response.headers.get('Content-Range'));
            const size = match && Number(match[3]);
            const version = response.headers.get('ETag');
            const count = Math.min(length, size - start);
            if (response.status !== 206 || !match || !Number.isSafeInteger(size) ||
                (total && total !== size) || (etag && version && etag !== version) ||
                count <= 0 || Number(match[1]) !== start || Number(match[2]) !== start + count - 1 ||
                Number(response.headers.get('Content-Length')) > count) {
                response.body?.cancel().catch(() => {});
                throw new Error('服务器未返回正确的原片字节范围');
            }
            total = size;
            etag = version || etag;
            const bytes = new Uint8Array(count);
            if (response.body?.getReader) {
                const input = response.body.getReader();
                let pos = 0;
                while (true) {
                    const {done, value} = await input.read();
                    if (done) break;
                    if (pos + value.length > count) {
                        input.cancel().catch(() => {});
                        throw new Error('原片响应超过请求范围');
                    }
                    bytes.set(value, pos);
                    pos += value.length;
                }
                check(pos === count);
            } else {
                const buffer = await response.arrayBuffer();
                check(buffer.byteLength === count);
                bytes.set(new Uint8Array(buffer));
            }
            return bytes;
        }

        async function index(limit) {
            prefix = await read(0, Math.min(16384, limit, total || Infinity));
            let ftyp, moov;
            const media = [];
            // Skip mdat by its declared size, including 64-bit movie files
            // with the index at the end. Never scan compressed media for tags.
            for (let pos = 0, n = 0; pos < total;) {
                check(++n <= 64);
                // Ordinary headers are only eight bytes. Reading sixteen
                // would also fetch the next header or the first sample twice.
                check(total - pos >= 8);
                let buf = pos + 8 <= prefix.length ? prefix.subarray(pos) : await read(pos, 8);
                if (view(buf).getUint32(0) === 1 && buf.length < 16) {
                    buf = join(buf, await read(pos + buf.length, 16 - buf.length));
                }
                const {type, length, skip} = header(buf, total - pos);
                if (type === 'ftyp' || type === 'moov') {
                    check(length <= Math.min(limit, type === 'moov' ? MAX_INDEX : 4096));
                    if (type === 'moov' && indexBudget) await indexBudget(length);
                    const raw = buf.length >= length ? buf.subarray(0, length) :
                        join(buf, await read(pos + buf.length, length - buf.length));
                    if (type === 'ftyp') ftyp = raw;
                    else {
                        check(!moov);
                        moov = children(raw.subarray(skip));
                    }
                } else if (type === 'mdat') {
                    media.push({start: pos + skip, end: pos + length});
                } else check(type !== 'moof');
                pos += length;
            }
            check(ftyp && media.length && moov?.mvhd && !moov.mvex && moov.trak?.length <= 16);
            return {ftyp, moov, media};
        }
        return {read, index};
    }

    function clock(atom) {
        const wide = atom.body[0] === 1;
        check(atom.body[0] <= 1);
        const scale = atom.data.getUint32(wide ? 20 : 12);
        const duration = integer(atom.data, wide ? 24 : 16, wide);
        check(scale && duration);
        return {scale, duration};
    }

    function timed(atom, duration, track) {
        const wide = atom.body[0] === 1;
        const pos = atom.skip + (wide ? 24 : 16) + (track ? 4 : 0);
        check(duration > 0 && Number.isSafeInteger(duration) && (wide || duration < 0xffffffff));
        const result = atom.raw.slice();
        if (wide) view(result).setBigUint64(pos, BigInt(duration));
        else view(result).setUint32(pos, duration);
        return result;
    }

    function shiftSeconds(edts, movieScale, scale) {
        if (!edts) return 0;
        const {elst} = children(edts.body);
        const wide = elst.body[0] === 1;
        const count = elst.data.getUint32(4);
        check(count === 1 || count === 2);
        let delay = 0;
        for (let i = 0; i < count; i++) {
            const pos = 8 + i * (wide ? 20 : 12);
            const time = integer(elst.data, pos + (wide ? 8 : 4), wide, true);
            check(elst.data.getUint32(pos + (wide ? 16 : 8)) === 65536);
            if (i === count - 1) {
                check(time >= 0);
                return delay - time / scale;
            }
            check(time === -1);
            delay = integer(elst.data, pos, wide) / movieScale;
        }
    }

    function table(atom, stride) {
        const count = atom.data.getUint32(4);
        check(count > 0 && count <= MAX_SAMPLES && atom.body.length === 8 + count * stride);
        return count;
    }

    // stts and ctts are run-length encoded. Work on their runs without
    // allocating a timestamp object for every frame of a feature film.
    function timing(atom, samples, isDts) {
        const runs = table(atom, 8);
        const data = atom.data;
        let total = 0;
        for (let i = 0; i < runs; i++) {
            const n = data.getUint32(8 + 8 * i);
            check(n && (!isDts || data.getUint32(12 + 8 * i)));
            total += n;
        }
        check(total === samples);
        function lookup(target, byTime) {
            let sample = 0, ticks = 0;
            for (let i = 0; i < runs; i++) {
                const n = data.getUint32(8 + 8 * i);
                const delta = integer(data, 12 + 8 * i, false, !isDts && atom.body[0] === 1);
                if (byTime && ticks + delta * n > target)
                    return sample + Math.max(0, Math.floor((target - ticks) / delta));
                if (!byTime && sample + n > target)
                    return isDts ? ticks + (target - sample) * delta : delta;
                sample += n;
                ticks += delta * n;
            }
            return byTime ? sample : ticks;
        }
        function trim(first, last) {
            const result = new Uint8Array(Math.min(last - first, runs) * 8);
            const output = view(result);
            let sample = 0, count = 0;
            for (let i = 0; i < runs && sample < last; i++) {
                const end = sample + data.getUint32(8 + 8 * i);
                const n = Math.min(last, end) - Math.max(first, sample);
                if (n > 0) {
                    output.setUint32(count * 8, n);
                    output.setUint32(count * 8 + 4, data.getUint32(12 + 8 * i));
                    count++;
                }
                sample = end;
            }
            return box(isDts ? 'stts' : 'ctts', words(data.getUint32(0), count), result.subarray(0, count * 8));
        }
        return {lookup, trim};
    }

    function videoMime(codec, stsd) {
        // FullBox + entry count + VisualSampleEntry, then its codec configuration.
        const config = children(stsd.body.subarray(94));
        const hex = n => n.toString(16).padStart(2, '0');
        if (codec === 'avc1' || codec === 'avc3') {
            return codec + '.' + Array.from(config.avcC.body.subarray(1, 4), hex).join('');
        }
        if (codec === 'av01') {
            const [, profile, flags] = config.av1C.body;
            const level = String(profile & 31).padStart(2, '0') + (flags & 128 ? 'H' : 'M');
            return [codec, profile >> 5, level, flags & 64 ? (flags & 32 ? '12' : '10') : '08'].join('.');
        }
        const hvc = config.hvcC.body;
        const profile = ['', 'A', 'B', 'C'][hvc[1] >> 6] + (hvc[1] & 31);
        const level = (hvc[1] & 32 ? 'H' : 'L') + hvc[12];
        let bits = config.hvcC.data.getUint32(2), compat = 0;
        for (let i = 0; i < 32; i++, bits >>>= 1) compat = 2 * compat + (bits & 1);
        const constraints = Array.from(hvc.subarray(6, 12), hex);
        while (constraints.at(-1) === '00') constraints.pop();
        return [codec, profile, compat.toString(16), level, ...constraints].join('.');
    }

    function trackInfo(trak, movieScale) {
        const {tkhd, edts, mdia} = children(trak.body);
        const {mdhd, hdlr, minf} = children(mdia.body);
        const kind = tag(hdlr.body, 8);
        if (kind !== 'vide' && kind !== 'soun') return null;
        const {scale} = clock(mdhd);
        const {vmhd, smhd, dinf, stbl} = children(minf.body);
        const {dref} = children(dinf.body);
        check(dref.data.getUint32(4) === 1 && tag(dref.body, 12) === 'url ' && (dref.data.getUint32(16) & 1));
        const tables = children(stbl.body);
        const {stsd, stts, ctts, stss, stsz} = tables;
        const codec = tag(stsd.body, 12);
        check(stsd.data.getUint32(4) === 1 && stsd.data.getUint16(22) === 1 &&
            !tables.senc && !tables.saiz && !tables.saio);
        check(kind === 'vide' ? ['avc1', 'avc3', 'hev1', 'hvc1', 'av01'].includes(codec) : codec === 'mp4a');
        const count = stsz.data.getUint32(8);
        const fixed = stsz.data.getUint32(4);
        check(count && count <= MAX_SAMPLES && stsz.body.length === 12 + (fixed ? 0 : count * 4));
        const shift = shiftSeconds(edts, movieScale, scale);
        const decode = timing(stts, count, true);
        const composition = ctts && timing(ctts, count, false);
        const syncCount = stss && table(stss, 4);
        const syncAt = i => stss.data.getUint32(8 + i * 4) - 1;
        const sampleAt = seconds => decode.lookup((seconds - shift) * scale, true);
        function keyframe(start) {
            let first = Math.min(count - 1, sampleAt(Math.max(0, start - 0.5)));
            if (stss) {
                let i = 0;
                while (i + 1 < syncCount && syncAt(i + 1) <= first) i++;
                first = syncAt(i);
            }
            check(first >= 0 && first < count);
            const pts = decode.lookup(first) + (composition ? composition.lookup(first) : 0);
            const offset = Math.max(0, pts / scale + shift);
            check(offset <= start + 0.0001);
            return {first, offset};
        }

        function cut(offset, end, duration, videoFirst) {
            const first = kind === 'vide' ? videoFirst : sampleAt(offset - 0.1);
            const last = Math.min(count, sampleAt(end + 0.5) + 1);
            check(first < last);
            const base = decode.lookup(first);
            const ticks = decode.lookup(last) - base;
            const chunks = selectChunks(tables, first, last, fixed, count);
            function render() {
                const time = Math.round((offset - shift) * scale) - base;
                const delay = Math.max(0, Math.round(-time * movieScale / scale));
                const active = duration - delay;
                check(active > 0 && time < 0x80000000 && duration <= 0xffffffff);
                const edits = box('edts', box('elst', words(0, delay ? 2 : 1),
                    delay ? words(delay, -1, 65536) : words(),
                    words(active, Math.max(0, time), 65536)));
                const boxes = [stsd.raw, decode.trim(first, last)];
                if (composition) boxes.push(composition.trim(first, last));
                if (stss) {
                    let n = 0;
                    const entries = new Uint8Array(syncCount * 4);
                    const output = view(entries);
                    for (let i = 0; i < syncCount; i++) {
                        const frame = syncAt(i);
                        if (frame >= first && frame < last) output.setUint32(4 * n++, frame - first + 1);
                    }
                    check(n > 0 && output.getUint32(0) === 1);
                    boxes.push(box('stss', words(0, n), entries.subarray(0, n * 4)));
                }
                const sizes = fixed ? words() : stsz.body.subarray(12 + first * 4, 12 + last * 4);
                boxes.push(box('stsz', words(0, fixed, last - first), sizes), ...chunkTables(chunks));
                const info = box('minf', (kind === 'vide' ? vmhd : smhd).raw, dinf.raw, box('stbl', ...boxes));
                return box('trak', timed(tkhd, duration, true), edits,
                    box('mdia', timed(mdhd, ticks), hdlr.raw, info));
            }
            return {chunks, render};
        }

        // MSE needs an empty sample table in the initialization segment, then
        // the original decode times, composition offsets and sizes per sample.
        function fragmented() {
            const id = tkhd.data.getUint32(tkhd.body[0] ? 20 : 12);
            const mime = kind === 'vide' ? videoMime(codec, stsd) : 'mp4a.40.2';
            const empty = box('stbl', stsd.raw, box('stts', words(0, 0)), box('stsc', words(0, 0)),
                box('stsz', words(0, 0, 0)), box('stco', words(0, 0)));
            const info = box('minf', (kind === 'vide' ? vmhd : smhd).raw, dinf.raw, empty);
            const init = box('trak', tkhd.raw, edts?.raw || words(), box('mdia', mdhd.raw, hdlr.raw, info));
            const trex = box('trex', words(0, id, 1, 0, 0, 0));
            function run(start, end) {
                const first = kind === 'vide' ? start.first : start.first === 0 ? 0 : sampleAt(start.offset);
                const last = !end ? count : kind === 'vide' ? end.first : sampleAt(end.offset);
                if (last === first) return null;
                check(last > first && last <= count && last - first <= 65536);
                const chunks = selectChunks(tables, first, last, fixed, count);
                const entries = new Uint8Array((last - first) * 16);
                const data = view(entries);
                function fill(times, offset) {
                    const runs = view(times.trim(first, last));
                    let at = offset;
                    for (let i = 16; i < runs.byteLength; i += 8) {
                        const delta = runs.getUint32(i + 4);
                        for (let j = runs.getUint32(i); j > 0; j--, at += 16) data.setUint32(at, delta);
                    }
                }
                fill(decode, 0);
                if (composition) fill(composition, 12);
                let sync = 0;
                while (sync < syncCount && syncAt(sync) < first) sync++;
                for (let i = first; i < last; i++) {
                    const at = (i - first) * 16;
                    const key = !stss || (sync < syncCount && syncAt(sync) === i);
                    if (stss && key) sync++;
                    data.setUint32(at + 4, fixed || stsz.data.getUint32(12 + i * 4));
                    data.setUint32(at + 8, key ? 0x02000000 : 0x01010000);
                }
                const dts = decode.lookup(first);
                const header = box('traf', box('tfhd', words(0x020000, id)),
                    box('tfdt', words(0x01000000, Math.floor(dts / 4294967296), dts)),
                    box('trun', words(0x01000f01, last - first, 0), entries));
                return {header, chunks, dataOffset: header.length - entries.length - 4};
            }
            return {kind, init, trex, mime, run, keyframe};
        }
        return {kind, keyframe, cut, fragmented};
    }

    // Split the two boundary chunks at sample boundaries. Chunks on disk may
    // be interleaved, stored per track, or addressed by 64-bit file offsets.
    function selectChunks({stsc, stco, co64, stsz}, first, last, fixed, count) {
        const runs = table(stsc, 12);
        const offsets = co64 || stco;
        const width = co64 ? 8 : 4;
        const size = table(offsets, width);
        check(stsc.data.getUint32(8) === 1);
        function bytes(from, to) {
            if (fixed) return (to - from) * fixed;
            let n = 0;
            for (let i = from; i < to; i++) n += stsz.data.getUint32(12 + i * 4);
            return n;
        }
        const chunks = [];
        let sample = 0;
        for (let i = 0; i < runs; i++) {
            const pos = 8 + 12 * i;
            const begin = stsc.data.getUint32(pos) - 1;
            const per = stsc.data.getUint32(pos + 4);
            const stop = i + 1 < runs ? stsc.data.getUint32(pos + 12) - 1 : size;
            check(per && stop > begin && stop <= size && stsc.data.getUint32(pos + 8) === 1);
            const start = Math.max(begin, begin + Math.floor((first - sample) / per));
            for (let c = start; c < stop; c++) {
                const base = sample + (c - begin) * per;
                if (base >= last) break;
                const from = Math.max(first, base);
                const to = Math.min(last, base + per);
                const at = integer(offsets.data, 8 + c * width, !!co64) + bytes(base, from);
                const end = at + bytes(from, to);
                check(end > at && chunks.length < 250000);
                chunks.push({start: at, end, count: to - from});
            }
            sample += (stop - begin) * per;
        }
        check(sample === count && chunks.length > 0);
        return chunks;
    }

    function chunkTables(chunks) {
        const runs = new Uint8Array(chunks.length * 12);
        const offsets = new Uint8Array(chunks.length * 4);
        const mapping = view(runs), positions = view(offsets);
        let n = 0;
        chunks.forEach((chunk, i) => {
            if (!i || chunks[i - 1].count !== chunk.count) {
                mapping.setUint32(n * 12, i + 1);
                mapping.setUint32(n * 12 + 4, chunk.count);
                mapping.setUint32(n * 12 + 8, 1);
                n++;
            }
            positions.setUint32(i * 4, chunk.position);
        });
        return [box('stsc', words(0, n), runs.subarray(0, n * 12)),
            box('stco', words(0, chunks.length), offsets)];
    }

    async function create({url, start, end, limit, signal, progress, reserve, currentLimit, pool, indexBudget, beforeFetch}) {
        check(Number.isSafeInteger(limit) && limit > 0 && start >= 0 && end > start);
        const file = reader(url, signal, pool, indexBudget, beforeFetch);
        const {ftyp, moov, media} = await file.index(limit);
        const movie = clock(moov.mvhd);
        const duration = movie.duration / movie.scale;
        check(end <= duration + 0.1);
        const tracks = moov.trak.map(trak => trackInfo(trak, movie.scale)).filter(Boolean);
        const video = tracks.filter(t => t.kind === 'vide');
        check(video.length === 1 && tracks.length <= 2);
        const {first, offset} = video[0].keyframe(start);
        const stop = Math.min(duration, end + 0.75);
        const ticks = Math.round((stop - offset) * movie.scale);
        const selected = tracks.map(track => track.cut(offset, stop, ticks, first));
        const chunks = selected.flatMap(t => t.chunks).sort((a, b) => a.start - b.start);
        // Coalesce neighbouring chunks so a typical interleaved clip requires
        // a single contiguous read. Skip the gaps between disjoint tracks.
        const ranges = [];
        let length = 0, previous;
        for (const chunk of chunks) {
            check(media.some(m => m.start <= chunk.start && chunk.end <= m.end));
            if (!previous || chunk.start > previous.end + 16384) {
                previous = {start: chunk.start, end: chunk.start, position: length};
                ranges.push(previous);
            }
            check(chunk.start >= previous.end && ranges.length <= 128);
            chunk.position = ftyp.length + 8 + previous.position + chunk.start - previous.start;
            length += chunk.end - previous.end;
            previous.end = chunk.end;
        }
        const metadata = box('moov', timed(moov.mvhd, ticks), ...selected.map(t => t.render()));
        const size = ftyp.length + 8 + length + metadata.length;
        if (size > Math.min(limit, 0xffffffff)) throw new RangeError('原片超过单画面缓存上限');
        if (reserve) await reserve(size);
        const parts = [ftyp, words(8 + length, 0x6d646174)];
        let loaded = 0;
        for (const range of ranges) {
            for (let pos = range.start; pos < range.end;) {
                if (signal?.aborted) throw new DOMException('取消缓存', 'AbortError');
                if (currentLimit && size > currentLimit()) throw new RangeError('原片超过单画面缓存上限');
                const bytes = await file.read(pos, Math.min(8 * MiB, range.end - pos), true);
                parts.push(bytes.part || new Blob([bytes]));
                pos += bytes.length;
                loaded += bytes.length;
                if (progress) progress(loaded, length);
            }
        }
        const blob = new Blob([...parts, metadata], {type: 'video/mp4'});
        check(blob.size === size);
        return {blob, offset, duration, start, end};
    }

    // Multiple native <video> elements can occupy all HTTP/1.1 connections
    // to Emby. Additional windows read bounded ranges and feed unchanged samples
    // to the browser as fragmented MP4. This never requests a server transcode.
    async function fragments(url, signal) {
        const file = reader(url, signal);
        const {ftyp, moov, media} = await file.index(MAX_INDEX);
        const movie = clock(moov.mvhd);
        const duration = movie.duration / movie.scale;
        const tracks = moov.trak.map(trak => trackInfo(trak, movie.scale)).filter(Boolean).map(t => t.fragmented());
        const video = tracks.filter(t => t.kind === 'vide');
        check(video.length === 1 && tracks.length <= 2);
        const mime = 'video/mp4; codecs="' + tracks.map(t => t.mime).join(',') + '"';
        const init = join(ftyp, box('moov', moov.mvhd.raw, ...tracks.map(t => t.init),
            box('mvex', ...tracks.map(t => t.trex))));
        let sequence = 0;
        async function read(start) {
            // Never split a GOP. Large gaps between sync samples are bounded
            // by the per-fragment size check, with native playback as fallback.
            let end = null;
            for (let time = start.offset + 4; time < duration; time += 4) {
                const point = video[0].keyframe(time);
                if (point.first > start.first && point.offset > start.offset) { end = point; break; }
                check(time - start.offset <= 60);
            }
            const runs = tracks.map(t => t.run(start, end)).filter(Boolean);
            let length = 0;
            const offset = 8 + 16 + runs.reduce((n, r) => n + r.header.length, 0) + 8;
            for (const run of runs) {
                view(run.header).setUint32(run.dataOffset, offset + length);
                for (const chunk of run.chunks) {
                    check(media.some(m => m.start <= chunk.start && chunk.end <= m.end));
                    chunk.position = offset + length;
                    length += chunk.end - chunk.start;
                }
            }
            check(length > 0 && length <= 32 * MiB);
            const output = new Uint8Array(offset + length);
            output.set(box('moof', box('mfhd', words(0, ++sequence)), ...runs.map(r => r.header)));
            output.set(words(length + 8, 0x6d646174), offset - 8);
            const chunks = runs.flatMap(r => r.chunks).sort((a, b) => a.start - b.start);
            for (let i = 0, requests = 0; i < chunks.length;) {
                let last = i;
                const base = chunks[i].start;
                while (last + 1 < chunks.length && chunks[last + 1].start <= chunks[last].end + 16384 &&
                    chunks[last + 1].end - base <= 2 * MiB) last++;
                check(++requests <= 128);
                const bytes = await file.read(base, chunks[last].end - base);
                while (i <= last) {
                    const chunk = chunks[i++];
                    output.set(bytes.subarray(chunk.start - base, chunk.end - base), chunk.position);
                }
            }
            return {bytes: output, end};
        }
        return {init, duration, mime, seek: video[0].keyframe, read};
    }

    // Keep one request in flight per pane. A seek outside the current buffer
    // discards stale bytes and restarts at the preceding keyframe.
    function stream(video, url, start, fallback) {
        const source = new MediaSource();
        const objectUrl = URL.createObjectURL(source);
        const controller = new AbortController();
        const {signal} = controller;
        let index, buffer, cursor, loading = false, seek = start, initialized = false;
        function fail() {
            if (!signal.aborted) fallback();
        }
        function onSeeking() {
            if (!buffer) return;
            const t = video.currentTime;
            for (let i = 0; i < buffer.buffered.length; i++) {
                if (t >= buffer.buffered.start(i) && t < buffer.buffered.end(i)) return;
            }
            seek = t;
            pump();
        }
        async function pump() {
            if (!buffer || loading || buffer.updating || signal.aborted || source.readyState === 'closed') return;
            try {
                if (!initialized) {
                    source.duration = index.duration;
                    initialized = true;
                }
                const ranges = buffer.buffered;
                if (seek != null) {
                    if (ranges.length) {
                        buffer.remove(0, Math.max(index.duration, ranges.end(ranges.length - 1)) + 1);
                        return;
                    }
                    cursor = index.seek(Math.min(seek, index.duration));
                    seek = null;
                }
                if (!cursor) {
                    if (source.readyState === 'open') source.endOfStream();
                    return;
                }
                if (ranges.length && video.currentTime > ranges.start(0) + 24) {
                    buffer.remove(0, video.currentTime - 16);
                    return;
                }
                if (ranges.length && ranges.end(ranges.length - 1) >= video.currentTime + 10) return;
                loading = true;
                const part = await index.read(cursor);
                loading = false;
                if (signal.aborted) return;
                if (seek != null) return pump();
                cursor = part.end;
                buffer.appendBuffer(part.bytes);
            } catch (_) { fail(); }
        }
        source.addEventListener('sourceopen', async () => {
            try {
                index = await fragments(url, signal);
                if (signal.aborted) return;
                buffer = source.addSourceBuffer(index.mime);
                buffer.addEventListener('error', fail, {signal});
                buffer.addEventListener('updateend', pump, {signal});
                video.addEventListener('seeking', onSeeking, {signal});
                video.addEventListener('timeupdate', pump, {signal});
                buffer.appendBuffer(index.init);
            } catch (_) { fail(); }
        }, {once: true, signal});
        return {
            url: objectUrl, fail,
            destroy() {
                controller.abort();
                URL.revokeObjectURL(objectUrl);
            }
        };
    }

    return {create, fragments, stream};
})();
