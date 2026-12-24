'use strict';
/**
 * Blog's request analytics wiring (openvibe-sdk analytics.forService; its own test covers the collector):
 * configured, the real app counts its requests with the mount prefixes its routers sit at, under Blog's
 * service token, and the stop flushes them last; a restore drill (BLOG_DRILL=1) mounts nothing.
 */
const assert = require('assert');
const http = require('http');
const { boot, check, done } = require('./helpers/boot');
const { createLifecycle } = require('../server/index');

(async () => {
    const batches = [];
    const ingest = await new Promise((resolve) => {
        const s = http.createServer((req, res) => {
            let raw = '';
            req.on('data', (c) => { raw += c; });
            req.on('end', () => { batches.push({ auth: req.headers.authorization, body: JSON.parse(raw) }); res.writeHead(202).end(); });
        });
        s.listen(0, '127.0.0.1', () => resolve(s));
    });
    const env = { ANALYTICS_INGEST_URL: `http://127.0.0.1:${ingest.address().port}/api/v1/analytics/ingest`, ANALYTICS_VISITOR_KEY: Buffer.alloc(32, 7).toString('base64url') };

    await check('configured: requests are counted with their mount prefixes and flushed last on stop', async () => {
        const t = await boot({ env });
        try {
            assert.strictEqual(typeof t.ctx.traffic, 'function', 'the collector is mounted');
            const as = (ip) => ({ headers: { 'x-forwarded-for': ip, 'user-agent': 'TestAgent/1.0' } });
            assert.strictEqual((await t.get('/api/v1/blogs/openvibe', as('203.0.113.7'))).status, 200);
            await t.get('/@openvibe', as('203.0.113.9'));
            assert.strictEqual((await t.get('/write/@openvibe/settings', { ...as('203.0.113.7'), as: t.official })).status, 200);
            const order = [];
            const ctx = {
                ...t.ctx, outbox: { stop: () => order.push('outbox') }, store: { close: () => order.push('store') },
                traffic: { stop: () => { order.push('traffic'); return t.ctx.traffic.stop(); } },
            };
            await createLifecycle({ server: null, ctx, exit: () => {}, signals: false }).stop('test');
            assert.deepStrictEqual(order, ['outbox', 'store', 'traffic'], 'the analytics flush is last in the close list');
            const events = batches.flatMap((b) => b.body.events);
            const routes = events.map((e) => e.route).sort();
            assert.deepStrictEqual(routes, ['/@:handle', '/api/v1/blogs/:handle', '/write/@:handle/settings'], JSON.stringify(routes));
            assert.ok(events.every((e) => e.site === 'openvibe.blog' && e.account === null && /^[0-9a-f]{64}$/.test(e.visitor)), JSON.stringify(events));
            assert.notStrictEqual(events.find((e) => e.route === '/@:handle').visitor, events.find((e) => e.route === '/api/v1/blogs/:handle').visitor, 'two proxied addresses, two visitors');
            assert.ok(!JSON.stringify(batches).includes('203.0.113'), 'no raw address is sent');
            const [, payload] = batches[0].auth.split(' ')[1].split('.');
            assert.deepStrictEqual(JSON.parse(Buffer.from(payload, 'base64url')).cap, ['network.analytics.ingest']);
        } finally { await t.close(); }
    });

    await check('a restore drill (BLOG_DRILL=1) mounts nothing', async () => {
        const t = await boot({ env: { ...env, BLOG_DRILL: '1' } });
        try { assert.strictEqual(t.ctx.traffic, null); } finally { await t.close(); }
    });

    ingest.close();
    done();
})().catch((e) => { console.error(e); process.exit(1); });
