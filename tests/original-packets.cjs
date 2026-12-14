'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync} = require('node:child_process');

const ffmpeg = process.env.EMBY_TEST_FFMPEG || 'ffmpeg';
const ffprobe = path.join(path.dirname(ffmpeg), process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');
const source = fs.readFileSync(path.join(__dirname, '..', 'original-clip.js'), 'utf8');
const load = new Function('fetch', source + '\nreturn EmbyOriginalClip;');
const url = 'https://emby.invalid/emby/Videos/42/stream.mp4?Static=true';
const start = 28.3, end = 34.8, tolerance = 0.002;

function run(binary, args) {
    return execFileSync(binary, ['-hide_banner', '-loglevel', 'error', ...args],
        {encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout: 60000});
}

function probe(file) {
    const {streams, packets} = JSON.parse(run(ffprobe, ['-show_packets', '-show_streams',
        '-show_data_hash', 'sha256', '-show_entries',
        'packet=stream_index,pts_time,duration_time,flags,data_hash:stream=index,codec_name', '-of', 'json', file]));
    assert.deepEqual(streams.map(stream => stream.codec_name).sort(), ['aac', 'h264']);
    return Object.fromEntries(streams.map(stream => [stream.codec_name,
        packets.filter(packet => packet.stream_index === stream.index)]));
}

function checkPackets(original, clipped, codec, offset) {
    assert.ok(clipped.length, 'Missing ' + codec + ' packets');
    const absoluteTime = packet => Number(packet.pts_time) + offset;
    const first = original.findIndex(packet => packet.data_hash === clipped[0].data_hash &&
        Math.abs(Number(packet.pts_time) - absoluteTime(clipped[0])) <= tolerance);
    assert.ok(first >= 0, codec + ' first packet differs from source or has an incorrect presentation time');
    // Compare in decode order, including B frames. A hash lookup alone misses repeated AAC
    // packets, duplicated frames and samples lost between otherwise correct endpoints.
    let earliest = Infinity, latest = -Infinity, maxError = 0;
    for (const [i, packet] of clipped.entries()) {
        const expected = original[first + i];
        assert.ok(expected, codec + ' has extra packets');
        assert.match(packet.data_hash, /^SHA256:[a-f0-9]{64}$/i);
        assert.equal(packet.data_hash, expected.data_hash, codec + ' compressed payload #' + i);
        const time = absoluteTime(packet);
        const error = Math.abs(time - Number(expected.pts_time));
        assert.ok(error <= tolerance, codec + ' PTS #' + i + ': ' + time + ' vs ' + expected.pts_time);
        maxError = Math.max(maxError, error);
        earliest = Math.min(earliest, time);
        latest = Math.max(latest, time + Number(packet.duration_time));
    }
    assert.ok(earliest <= start + tolerance && latest >= end - tolerance,
        codec + ' does not cover the requested interval: ' + earliest + '–' + latest);
    // A future reference frame may precede B frames needed just before the end.
    for (const [i, packet] of original.entries()) {
        const pts = Number(packet.pts_time);
        if (pts >= start && pts < end) {
            assert.ok(i >= first && i < first + clipped.length, codec + ' missing requested packet at ' + pts);
        }
    }
    if (codec === 'h264') {
        assert.ok(clipped[0].flags.includes('K'), 'Clip must be independently decodable');
        assert.ok(clipped.some((p, i) => i && Number(p.pts_time) < Number(clipped[i - 1].pts_time)),
            'Fixture must exercise out-of-order B-frame timestamps');
    }
    return {packets: clipped.length, maxErrorMs: +(maxError * 1000).toFixed(4)};
}

function serve(file, mode = 'normal') {
    const requests = [];
    const api = load(async (input, init) => {
        const request = new Request(input, init);
        request.signal.throwIfAborted();
        assert.equal(request.url, url);
        const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') || '');
        assert.ok(range && (range[1] || range[2]), 'Expected one byte range');
        const from = range[1] ? Number(range[1]) : Math.max(0, file.length - Number(range[2]));
        const to = range[1] && range[2] ? Math.min(Number(range[2]), file.length - 1) : file.length - 1;
        assert.ok(from <= to, 'Invalid requested range');
        requests.push([from, to]);
        if (mode === 'ignored') return new Response(file, {status: 200, headers: {'Content-Length': file.length}});
        const shift = mode === 'shifted' ? 1 : 0;
        const body = file.subarray(from, mode === 'truncated' ? to : to + 1);
        return new Response(body, {status: 206, headers: {
            'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Content-Length': body.length,
            'Content-Range': 'bytes ' + (from + shift) + '-' + (to + shift) + '/' + file.length
        }});
    });
    return {
        requests,
        fragments: () => api.fragments(url, new AbortController().signal),
        create: (options = {}) => api.create({url, start, end, limit: 128 * 1024 * 1024,
            signal: new AbortController().signal, ...options})
    };
}

function assertReadOnce(requests) {
    const sorted = requests.slice().sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < sorted.length; i++) {
        assert.ok(sorted[i][0] > sorted[i - 1][1], 'Overlapping byte ranges ' + JSON.stringify(sorted));
    }
}

async function test(directory) {
    const tail = path.join(directory, 'tail.mp4'), head = path.join(directory, 'head.mp4');
    run(ffmpeg, ['-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24',
        '-f', 'lavfi', '-i', 'sine=frequency=997:sample_rate=48000', '-t', '60',
        '-c:v', 'libx264', '-threads:v', '1', '-preset', 'veryfast', '-crf', '24',
        '-g', '120', '-sc_threshold', '0', '-bf', '3', '-x264-params', 'b-adapt=0',
        '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '96k', tail]);
    run(ffmpeg, ['-i', tail, '-c', 'copy', '-movflags', '+faststart', head]);

    for (const input of [head, tail]) {
        const file = fs.readFileSync(input);
        const moov = file.indexOf('moov'), mdat = file.indexOf('mdat');
        assert.ok(moov > 0 && mdat > 0 && (moov < mdat) === (input === head));
        const mock = serve(file);
        const {blob, offset, duration} = await mock.create();
        assert.ok(mock.requests.length > 0);
        assertReadOnce(mock.requests);
        const intro = serve(file);
        await intro.create({start: 0, end: 2});
        assertReadOnce(intro.requests);
        assert.ok(blob instanceof Blob && blob.size > 0 && blob.size < file.length);
        assert.ok(Number.isFinite(offset) && offset >= 0 && offset <= start);
        assert.ok(Number.isFinite(duration) && offset + duration >= end - tolerance);
        const output = path.join(directory, 'cut-' + path.basename(input));
        fs.writeFileSync(output, Buffer.from(await blob.arrayBuffer()));
        const before = probe(input), after = probe(output);
        const video = checkPackets(before.h264, after.h264, 'h264', offset);
        const audio = checkPackets(before.aac, after.aac, 'aac', offset);
        console.log(path.basename(input), {offset, duration, ranges: mock.requests.length, video, audio});

        const network = serve(file), source = await network.fragments();
        const parts = [source.init];
        assert.match(source.mime, /avc1.*mp4a/);
        for (let cursor = source.seek(0); cursor;) {
            const part = await source.read(cursor);
            assert.ok(!part.end || part.end.first > cursor.first);
            parts.push(part.bytes);
            cursor = part.end;
        }
        assert.ok(parts.length > 3);
        assert.ok(network.requests.every(([from, to]) => to - from < 2 * 1024 * 1024));
        const fragmented = path.join(directory, 'fragmented-' + path.basename(input));
        fs.writeFileSync(fragmented, Buffer.concat(parts));
        const played = probe(fragmented);
        for (const codec of ['h264', 'aac']) {
            assert.equal(played[codec].length, before[codec].length);
            checkPackets(before[codec], played[codec], codec, 0);
        }
        console.log('Window stream', path.basename(input), parts.length - 1, 'fragments, all packets and timestamps match');
    }

    const file = fs.readFileSync(tail);
    await assert.rejects(serve(file).create({limit: 32 * 1024}), 'Clip exceeds cache budget');
    for (const mode of ['ignored', 'shifted', 'truncated']) {
        const mock = serve(file, mode);
        await assert.rejects(mock.create(), 'Accepted a ' + mode + ' byte range');
        await assert.rejects(mock.fragments(), 'Accepted a ' + mode + ' stream range');
        assert.ok(mock.requests.length > 0, 'Invalid-range test did not reach fetch');
    }
    console.log('Original packet hashes, PTS, limits and HTTP Range checks passed');
}

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'emby-original-packets-'));
test(directory).catch(error => {
    console.error(error);
    process.exitCode = 1;
}).finally(() => fs.rmSync(directory, {recursive: true, force: true}));
