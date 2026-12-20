'use strict';
/**
 * Server request analytics wiring (plan-analytics-1219 P1, Blog first): with ANALYTICS_INGEST_URL unset the
 * collector builder returns null and nothing is mounted (the IndexNow pattern); configured, requests are counted
 * with the service token scoped network.analytics.ingest, visitors are salted hashes (never a raw address) and
 * no account is named; a half-configured env (ingest without a visitor key, or without service credentials)
 * stays off instead of throwing at boot or silently dropping events. Visitors key on Blog's validated client
 * address (req.ip under the trust proxy), route labels stay stable (/api/v1 kept, /docs and /devblog grouped),
 * and a slow analytics stop cannot eat the shutdown deadline before the outbox/store cleanup.
 */
const assert = require('assert');
const http = require('http');
const express = require('express');
const { createAnalyticsCollector } = require('../server/analytics');

const VISITOR_KEY = Buffer.alloc(32, 23).toString('base64url');
const CONFIG = { oauth: { clientId: 'blog', clientSecret: 'shh' }, networkInternalUrl: 'http://network.test' };
const silent = { warn() {}, log() {}, error() {} };

function fakeFetch(calls) {
    return async (url, init = {}) => {
        const u = String(url);
        if (u.includes('/oauth/token')) {
            calls.tokens.push({ url: u, body: String(init.body || '') });
            return new Response(JSON.stringify({ access_token: 'svc-token-1', expires_in: 300 }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        calls.ingest.push({
            url: u,
            auth: init.headers && typeof init.headers.get === 'function' ? init.headers.get('authorization') : (init.headers || {}).authorization,
            body: JSON.parse(String(init.body || '{}')),
        });
        return new Response(null, { status: 202 });
    };
}

function builder(over = {}) {
    return createAnalyticsCollector({ config: CONFIG, log: silent, ...over });
}

async function get(port, path) {
    return new Promise((resolve, reject) => {
        http.get({ host: '127.0.0.1', port, path }, (res) => {
            res.resume();
            res.on('end', () => resolve(res.statusCode));
        }).on('error', reject);
    });
}

(async () => {
    const saved = { url: process.env.ANALYTICS_INGEST_URL, key: process.env.ANALYTICS_VISITOR_KEY };
    try {
        // Unset: off, nothing mounted.
        delete process.env.ANALYTICS_INGEST_URL;
        delete process.env.ANALYTICS_VISITOR_KEY;
        assert.strictEqual(builder(), null, 'no ingest URL: no collector');

        // Half-configured: off with a warning, never a boot throw.
        const warns = [];
        process.env.ANALYTICS_INGEST_URL = 'https://network.test/api/v1/analytics/ingest';
        assert.strictEqual(createAnalyticsCollector({ config: CONFIG, log: { warn: (m) => warns.push(String(m)), log() {}, error() {} } }), null, 'ingest without a visitor key: no collector');
        assert.ok(warns.length >= 1, 'the half-configured env is logged');

        // Configured: one request becomes one ingest event, token scoped, visitor hashed, no account, no raw IP.
        process.env.ANALYTICS_VISITOR_KEY = VISITOR_KEY;
        const calls = { tokens: [], ingest: [] };
        const collector = builder({ fetchImpl: fakeFetch(calls) });
        assert.ok(collector, 'configured env: collector built');
        const app = express();
        app.use(collector);
        app.get('/posts/:slug', (req, res) => res.send('ok'));
        const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
        try {
            assert.strictEqual(await get(server.address().port, '/posts/hello'), 200);
            await collector.flush();
            await collector.stop();
        } finally { server.close(); }
        assert.strictEqual(calls.tokens.length, 1, 'one service token fetched');
        assert.ok(calls.tokens[0].body.includes('network.analytics.ingest'), `token scoped to ingest: ${calls.tokens[0].body}`);
        assert.strictEqual(calls.ingest.length, 1, 'one ingest batch');
        assert.strictEqual(calls.ingest[0].url, 'https://network.test/api/v1/analytics/ingest');
        assert.strictEqual(calls.ingest[0].auth, 'Bearer svc-token-1');
        const events = calls.ingest[0].body.events;
        assert.strictEqual(events.length, 1, 'one event in the batch');
        const [e] = events;
        assert.strictEqual(e.site, 'openvibe.blog', 'canonical host (the collector rejects short site names)');
        assert.strictEqual(e.route, '/posts/:slug', 'route template, not the requested label');
        assert.strictEqual(e.method, 'GET');
        assert.strictEqual(e.status, 200);
        assert.match(e.visitor, /^[0-9a-f]{64}$/, 'visitor is a salted hash');
        assert.strictEqual(e.account, null, 'no account named by the collector alone');
        assert.ok(!JSON.stringify(calls.ingest[0].body).includes('127.0.0.1'), 'no raw address in the batch');

        // Missing service credentials: off with a warning, never a half-activated collector dropping events.
        const noCredWarns = [];
        const noCred = createAnalyticsCollector({
            config: { oauth: { clientId: 'blog', clientSecret: '' }, networkInternalUrl: 'http://network.test' },
            log: { warn: (m) => noCredWarns.push(String(m)), log() {}, error() {} },
        });
        assert.strictEqual(noCred, null, 'ingest + key but no service credentials: no collector');
        assert.ok(noCredWarns.length >= 1, 'the credential-less env is logged');

        // Validated client address + stable route labels, through a proxied app (trust proxy 1).
        const calls2 = { tokens: [], ingest: [] };
        const collector2 = builder({ fetchImpl: fakeFetch(calls2) });
        assert.ok(collector2, 'configured env: second collector built');
        const app2 = express();
        app2.set('trust proxy', 1);
        app2.use(collector2);
        const api2 = express();
        api2.get('/things/:id', (req, res) => res.send('ok'));
        app2.use('/api/v1', api2);
        app2.get('/devblog/:service', (req, res) => res.send('ok'));
        app2.get(['/docs', '/docs/api'], (req, res) => res.send('ok'));
        app2.get('/posts/:slug', (req, res) => res.send('ok'));
        const server2 = await new Promise((r) => { const s2 = app2.listen(0, '127.0.0.1', () => r(s2)); });
        const getH = (path, xff) => new Promise((resolve, reject) => {
            http.get({ host: '127.0.0.1', port: server2.address().port, path, headers: { 'user-agent': 'TestAgent/1.0', 'x-forwarded-for': xff } },
                (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); }).on('error', reject);
        });
        try {
            assert.strictEqual(await getH('/posts/hello', '203.0.113.7'), 200);
            assert.strictEqual(await getH('/posts/world', '203.0.113.9'), 200);
            assert.strictEqual(await getH('/devblog/billing', '203.0.113.7'), 200);
            assert.strictEqual(await getH('/docs/api', '203.0.113.7'), 200);
            assert.strictEqual(await getH('/api/v1/things/42', '203.0.113.7'), 200);
            await collector2.flush();
        } finally { server2.close(); await collector2.stop(); }
        const events2 = calls2.ingest.flatMap((b) => b.body.events);
        assert.strictEqual(events2.length, 5, 'five events from the proxied app: ' + JSON.stringify(events2.map((e) => e.route)));
        const byRoute = Object.fromEntries(events2.map((e) => [e.route, e]));
        assert.ok(byRoute['/posts/:slug'], 'plain route template preserved');
        assert.strictEqual(byRoute['/devblog'].route, '/devblog', 'devblog alias grouped to one stable label');
        assert.strictEqual(byRoute['/docs'].route, '/docs', 'docs alias grouped to one stable label');
        assert.ok(byRoute['/api/v1/things/:id'], 'api label keeps the /api/v1 mount prefix: ' + events2.map((e) => e.route).join(' '));
        const hello = events2.find((e) => e.route === '/posts/:slug' && e.visitor);
        const world = events2.filter((e) => e.route === '/posts/:slug')[1];
        assert.ok(hello && world && hello.visitor !== world.visitor, 'same UA, different proxied client addresses: different visitors');
        assert.ok(hello.session !== world.session, 'and different sessions');

        // Shutdown: a slow analytics stop is bounded and last, so drain + outbox/store cleanup still run.
        const { createLifecycle } = require('../server/index');
        const order = [];
        const lifecycle = createLifecycle({
            server: null,
            ctx: {
                telemetryTick: null,
                telemetry: { stop: async () => { order.push('telemetry'); } },
                analytics: { stop: () => { order.push('analytics'); return new Promise(() => {}); } },
                worker: { stop: () => order.push('worker') },
                changelog: { stop: () => order.push('changelog') },
                desks: { stop: () => order.push('desks') },
                outbox: { stop: async () => { order.push('outbox'); } },
                store: { close: async () => { order.push('store'); } },
            },
            exit: () => {}, signals: false, log: { log() {}, warn() {}, error() {} },
        });
        const t0 = Date.now();
        const code = await lifecycle.stop('test');
        assert.strictEqual(code, 0, 'shutdown exits clean');
        assert.ok(Date.now() - t0 < 4000, 'slow analytics stop bounded well inside the 5s deadline: ' + (Date.now() - t0) + 'ms');
        assert.ok(order.includes('outbox') && order.includes('store'), 'outbox + store cleanup ran despite the slow analytics stop: ' + order.join(','));
        console.log('analytics-collect: env-gated Blog collector sends one hashed, unaccounted event with its scoped token; unset or half-configured stays off');
    } finally {
        if (saved.url === undefined) delete process.env.ANALYTICS_INGEST_URL; else process.env.ANALYTICS_INGEST_URL = saved.url;
        if (saved.key === undefined) delete process.env.ANALYTICS_VISITOR_KEY; else process.env.ANALYTICS_VISITOR_KEY = saved.key;
    }
})().catch((e) => { console.error(e); process.exit(1); });
