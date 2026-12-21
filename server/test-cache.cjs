// Run with node server/test-cache.cjs. Exercise the real worker without a browser.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const self = {};
let now = 0, sweep;
vm.runInNewContext(fs.readFileSync(require.resolve('./web/cache.js'), 'utf8'), {
    self, Date: {now: () => now}, setInterval(fn) { sweep = fn; }
});
const MiB = 1024 * 1024;
function connect() {
    const messages = [];
    const port = {postMessage: m => messages.push(m), close() {}};
    self.onconnect({ports: [port]});
    return {
        send(type, id, size, extra) {
            port.onmessage({data: {type, id, bytes: size * MiB, ...extra}});
        },
        config(limit) { this.send('config', 0, 0, {limit: limit * MiB, parallel: 2}); },
        last(type = 'snapshot') { return messages.findLast(m => m.type === type); }
    };
}
const a = connect(), b = connect(), c = connect();
a.config(128);
a.send('request', 1, 40);
b.send('request', 1, 40);
c.send('request', 1, 40);
assert.equal(c.last('grant'), undefined);
assert.equal(c.last().waiting, 1);
a.send('ready', 1, 40);
assert.equal(c.last('grant').bytes, 40 * MiB);
assert.equal(a.last().reserved, 120 * MiB);
b.send('ready', 1, 40);
c.config(96);
assert.equal(c.last('cancel').id, 1);
assert.equal(a.last().reserved, 80 * MiB);
c.send('request', 2, 96, {flexible: true});
assert.equal(c.last('grant').bytes, 16 * MiB);
c.send('ready', 2, 12);
b.config(64);
assert.equal(a.last().reserved, 92 * MiB);
a.send('request', 2, 20);
assert.equal(a.last().waiting, 1);
b.send('close');
assert.equal(a.last().waiting, 1);
a.send('ready', 1, 28);
assert.equal(a.last('grant').id, 2);
assert.equal(a.last().reserved, 60 * MiB);
a.send('release', 2);
a.send('clean');
assert(c.last('clean'));
now = 181000;
a.send('alive');
sweep();
assert.equal(a.last().reserved, 28 * MiB);
a.send('release', 1);
assert.equal(a.last().reserved, 0);
a.send('config', 0, 0, {limit: 1024 * MiB, parallel: 2, device: 512 * MiB});
a.send('open', 'HD', 0, {cost: 128 * MiB});
assert(a.last('admission').ok);
assert.equal(a.last().limit, 384 * MiB);
const d = connect();
d.send('open', '4K', 0, {cost: 512 * MiB});
assert(!d.last('admission').ok);
d.send('request', 1, 240);
d.send('server', 1, 0, {waiting: true});
assert.equal(a.last().server, 1);
assert.equal(a.last().active, 0);
d.send('server', 1, 0, {waiting: false});
assert.equal(a.last().active, 1);
d.send('ready', 1, 230);
d.send('open', 'HD2', 0, {cost: 192 * MiB});
assert(!d.last('admission').ok);
a.send('drop', 'HD');
d.send('open', 'HD2', 0, {cost: 192 * MiB});
assert(d.last('admission').ok);
d.send('close');
assert.equal(a.last().buffers, 0);
assert.equal(a.last().reserved, 0);
console.log('Multi-window cache and device guard OK');
