'use strict';
// Exact read counts and a clocked Media double. No external requests or object bytes.
const assert = require('node:assert/strict');
const { createMedia } = require('../server/clients/media');
const HOUR = 3600000, MINUTE = 60000;
const id = i => `med_${String(i).padStart(26, '0')}`;
const ready = (mediaId, visibility = 'public') => ({ id: mediaId, lifecycle_status: 'ready', visibility,
    public_url: visibility === 'public' ? `https://media.test/o/${mediaId}` : null });

function fake({ cacheLimit = 100, host = 'blog' } = {}) {
    let clock = Date.parse('2026-12-26T00:00:00Z'), pending = 0, peak = 0;
    const asked = [], objects = new Map();
    const key = (app, mediaId) => `${app}:${mediaId}`;
    const put = (mediaId, value, app = 'blog') => objects.set(key(app, mediaId), value);
    const config = { oauth: { clientId: 'blog', clientSecret: 'fixture' }, networkInternalUrl: 'http://network.test',
        media: { app: 'blog', shotsApp: host, internalUrl: 'http://media.test', publicUrl: 'https://media.test' } };
    const fetchImpl = async (url) => {
        const u = new URL(url);
        if (u.origin === 'http://network.test' && u.pathname === '/oauth/token') return { ok: true, status: 200, json: async () => ({ access_token: 'fixture', token_type: 'Bearer', expires_in: 3600 }) };
        assert.equal(u.origin, 'http://media.test');
        const [, app, mediaId] = /^\/api\/v2\/([^/]+)\/objects\/([^/]+)$/.exec(u.pathname);
        asked.push(key(app, mediaId)); peak = Math.max(peak, ++pending);
        try {
            const value = objects.get(key(app, mediaId)) || { status: 404 };
            await new Promise(resolve => setImmediate(resolve));
            const r = typeof value === 'function' ? await value() : value;
            const status = r.status || 200;
            return { status, ok: status >= 200 && status < 300, headers: new Headers(r.headers || {}), json: async () => r.body || r };
        } finally { pending--; }
    };
    return { media: createMedia({ config, fetchImpl, now: () => clock, cacheLimit }), asked, put,
        advance: ms => { clock += ms; }, now: () => clock, peak: () => peak };
}

(async () => {
    const f = fake();
    const ids = Array.from({ length: 30 }, (_, i) => id(i));
    for (const mediaId of ids) f.put(mediaId, ready(mediaId));
    assert.deepEqual(await Promise.all([f.media.resolve(ids[0]), f.media.resolve(ids[0])]), [{ exists: true }, { exists: true }]);
    assert.equal(f.asked.length, 1, 'simultaneous reads of one object share the request');
    for (let page = 0; page < 10; page++) {
        const results = await f.media.resolveMany(ids);
        assert.equal(results.length, 30);
        assert.ok(results.every(r => r.status === 'fulfilled' && r.value.exists === true));
        f.advance(MINUTE);
    }
    assert.equal(f.asked.length, 30, 'thirty picture ids over ten page-shaped reads ask each object once');
    assert.ok(f.peak() <= 4 && f.peak() > 1, 'at most four reads in flight, including concurrent calls');

    f.advance(HOUR);
    f.put(ids[0], { status: 429, headers: { 'Retry-After': '30' } });
    assert.deepEqual(await f.media.resolve(ids[0]), { exists: true, stale: true });
    const after429 = f.asked.length;
    await assert.rejects(() => f.media.resolve(id(90)), /rate.limited/i, 'unknown on a limit is not missing');
    f.advance(29999);
    assert.deepEqual(await f.media.resolve(ids[0]), { exists: true, stale: true });
    assert.equal(f.asked.length, after429);
    f.advance(1);
    f.put(ids[0], ready(ids[0]));
    assert.deepEqual(await f.media.resolve(ids[0]), { exists: true });
    assert.equal(f.asked.length, after429 + 1);

    f.put(ids[0], { status: 410 });
    f.media.forget(ids[0]);
    assert.deepEqual(await f.media.resolve(ids[0]), { exists: false, reason: 'deleted' }, 'a just-removed object does not reuse a ready answer');
    const deleted = f.asked.length;
    assert.deepEqual(await f.media.resolve(ids[0]), { exists: false, reason: 'deleted' });
    assert.equal(f.asked.length, deleted);
    f.advance(MINUTE);
    f.put(ids[0], ready(ids[0]));
    assert.deepEqual(await f.media.resolve(ids[0]), { exists: true }, 'negative result expires after one minute');

    f.put(id(100), ready(id(100), 'private'));
    f.put(id(101), { ...ready(id(101)), public_url: null });
    f.put(id(102), { ...ready(id(102)), lifecycle_status: 'uploading' });
    f.put(id(103), { ...ready(id(103)), sandbox: true });
    for (const i of [100, 101, 102, 103]) {
        const before = f.asked.length;
        assert.deepEqual(await f.media.resolve(id(i)), { exists: true });
        assert.deepEqual(await f.media.resolve(id(i)), { exists: true });
        assert.equal(f.asked.length - before, 2, 'private, not publicly deliverable or not ready is never kept');
    }
    f.put(id(104), { ...ready(id(104), 'private'), lifecycle_status: 'deleted' });
    const privateDeleted = f.asked.length;
    for (let i = 0; i < 2; i++) assert.deepEqual(await f.media.resolve(id(104)), { exists: false, reason: 'deleted' });
    assert.equal(f.asked.length - privateDeleted, 2, 'even a known private deleted record is not kept');
    f.put(id(100), { status: 429, headers: { 'Retry-After': new Date(f.now() + MINUTE).toUTCString() } });
    await assert.rejects(() => f.media.resolve(id(100)), /rate.limited/i, 'no private stale answer');
    const private429 = f.asked.length;
    f.advance(MINUTE - 1);
    await assert.rejects(() => f.media.resolve(id(100)), /rate.limited/i);
    assert.equal(f.asked.length, private429);
    f.advance(1);
    f.put(id(100), ready(id(100), 'private'));
    assert.deepEqual(await f.media.resolve(id(100)), { exists: true });

    const host = fake({ host: 'host' });
    host.put(id(1), ready(id(1)), 'host');
    await host.media.resolve(id(1)); await host.media.resolve(id(1));
    assert.deepEqual(host.asked, [`blog:${id(1)}`, `host:${id(1)}`], 'negative own tenant and public Host tenant are distinct');
    host.media.forget(id(1)); host.put(id(1), { status: 410 }, 'host');
    assert.deepEqual(await host.media.resolve(id(1)), { exists: false, reason: 'deleted' });

    const direct = fake();
    for (let i = 0; i < 12; i++) direct.put(id(i), ready(id(i)));
    await Promise.all(Array.from({ length: 12 }, (_, i) => direct.media.resolve(id(i))));
    assert.equal(direct.peak(), 4, 'independent callers use the same four-read pool');
    const gone = id(99);
    await direct.media.resolve(gone); const absent = direct.asked.length;
    direct.advance(MINUTE - 1); await direct.media.resolve(gone);
    assert.equal(direct.asked.length, absent);
    direct.advance(1); await direct.media.resolve(gone);
    assert.equal(direct.asked.length, absent + 1, '404 expires at one minute');

    const bounded = fake({ cacheLimit: 2 });
    for (const i of [1, 2, 3]) { bounded.put(id(i), ready(id(i))); await bounded.media.resolve(id(i)); }
    await bounded.media.resolve(id(1));
    assert.equal(bounded.asked.length, 4, 'old entry evicted from the bounded map');

    const raced = fake(); let started, release;
    const began = new Promise(resolve => { started = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    raced.put(id(1), async () => { started(); await gate; return ready(id(1)); });
    const old = raced.media.resolve(id(1)); await began;
    raced.media.forget(id(1)); raced.put(id(1), { status: 410 });
    release(); await assert.rejects(old, /changed during/i);
    assert.deepEqual(await raced.media.resolve(id(1)), { exists: false, reason: 'deleted' }, 'late old reply cannot restore the forgotten cache entry');
    console.log('media read cache: coalescing, 30×10, maximum four, TTL/privacy, retry-after, invalidation and bounded storage');
})().catch(err => { console.error(err); process.exit(1); });
