// Offline regression. Use a synthetic 30s+ fast-start MP4 with >8 MiB of video.
'use strict';
const fs = require('node:fs');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(process.env.EMBY_TEST_FIXTURE, 'original.mp4'));
const reads = [];
const sandbox = {
    Blob, DOMException,
    fetch: async (_, {headers}) => {
        const [, a, b] = /^bytes=(\d+)-(\d+)$/.exec(headers.Range);
        const start = +a, end = Math.min(+b + 1, source.length);
        reads.push([start, end]);
        return new Response(source.subarray(start, end), {status: 206, headers: {
            'Content-Range': 'bytes ' + start + '-' + (end - 1) + '/' + source.length, ETag: 'v1'
        }});
    }
};
vm.runInNewContext(fs.readFileSync(require.resolve('../original-clip.js'), 'utf8'), sandbox);
(async () => {
    const pool = {entries: [], index: 0, media: 0, saved: 0};
    const options = {url: 'synthetic', start: 2.5, end: 29, limit: 128 * 1024 * 1024};
    const controller = new AbortController();
    const {create} = sandbox.EmbyOriginalClip;
    await assert.rejects(create({...options, pool, signal: controller.signal, progress() {
        controller.abort();
    }}), {name: 'AbortError'});
    assert(pool.index && pool.media === 8 * 1024 * 1024);
    reads.length = 0;
    const nested = {...options, start: 2.8, end: 4.72};
    const fromPool = await create({...nested, pool});
    assert.equal(reads.length, 0);
    const expected = await create(nested);
    assert.deepEqual(Buffer.from(await fromPool.blob.arrayBuffer()), Buffer.from(await expected.blob.arrayBuffer()));
    reads.length = 0;
    const held = pool.entries.slice();
    await create({...options, pool});
    assert(reads.length > 0);
    for (const [a,b] of reads) assert(!held.some(r => r.start < b && r.end > a));
    console.log('Interrupted MP4, local subclip and missing-range recovery OK');
})().catch(e => { console.error(e); process.exitCode = 1; });
