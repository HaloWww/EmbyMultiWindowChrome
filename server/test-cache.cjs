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
console.log('Multi-window cache coordinator OK');
