'use strict';
/**
 * Server request analytics in the real app (Blog#592 review): createApp must mount the collector it builds
 * (ctx.analytics), not leave it to a standalone wiring test. With an injected collector, a request to the
 * booted Blog app passes through it.
 *
 *   node test/analytics-app.test.js
 */
const assert = require('assert');
const { boot } = require('./helpers/boot');

(async () => {
    const hits = [];
    const fake = (req, res, next) => { hits.push(req.path); next(); };
    fake.stop = async () => {};
    fake.flush = async () => {};
    const t = await boot({ analytics: fake });
    try {
        assert.strictEqual(t.ctx.analytics, fake, 'the app mounts the injected analytics collector on ctx');
        const r = await t.get('/');
        assert.ok(r.status < 400, 'home answered: ' + r.status);
        assert.ok(hits.length >= 1, 'analytics middleware invoked in the real app: ' + hits.join(','));
        console.log('analytics-app: the real Blog app mounts and invokes the analytics collector');
    } finally { await t.close(); }
})().catch((e) => { console.error(e); process.exit(1); });
