'use strict';
// A one-off script's exit never waits on a store that will not close (11-29: a finished --rewrite-recent stayed up an
// hour because a borrowed connection was never given back).
const assert = require('assert');
const { closeWithin } = require('../server/one-off');

(async () => {
    const t0 = Date.now();
    assert.strictEqual(await closeWithin(() => new Promise(() => {}), 80), 'timed out');
    assert.ok(Date.now() - t0 < 1000, 'it gives up on time');
    assert.strictEqual(await closeWithin(async () => {}, 5000), 'closed');
    assert.strictEqual(await closeWithin(async () => { throw new Error('x'); }, 5000), 'failed');
    assert.strictEqual(await closeWithin(() => { throw new Error('sync'); }, 5000), 'failed', 'a throw is a failure, not a crash');
    const t1 = Date.now();
    await closeWithin(async () => {}, 60_000);
    assert.ok(Date.now() - t1 < 1000, 'a quick close does not wait out the limit');
    console.log('one-off: closes, or gives up on time');
})().catch((e) => { console.error(e); process.exit(1); });
