'use strict';
/**
 * The routes the router-stack walk cannot see, written by hand: the share API (the app mounts it behind
 * a path test), the agent and MCP discovery documents and the Markdown twins (the app answers them from
 * a middleware that hands the request to another router) and the short link (a pattern route, so Express
 * keeps it as a RegExp and the walk skips it).
 *
 * This file asserts the inventory on its own, with a list of its own: every path in it is really served
 * by the booted app (and answers with the route's own answer, not the app's 404), the walk really does not
 * see it, the crawler's own path lists do ask it, the contract's own routes are in the walk and no mounted
 * router is skipped.
 *
 *   node test/security-crawl-inventory.test.js
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const { expand, getPaths, writePaths, listRoutes, mountPath, hiddenPaths, HIDDEN } = require('./security-crawl');
const { openapi } = require('openvibe-contracts');

/** The routes the walk cannot see, written down here: this list is the check. */
const GET_ROUTES = [
    '/api/v1/shared-with-me',
    '/api/v1/share/people?name=:handle',
    '/api/v1/post/:id/share',
    '/api/v1/post/:id/share/requests',
    '/.well-known/agent.json',
    '/.well-known/mcp.json',
    '/.well-known/mcp',
    '/index.md',
    '/?format=markdown',
    '/@:handle.md',
    '/@:handle/:slug.md',
    '/@:handle?format=markdown',
    '/@:handle/:slug?format=markdown',
    '/:short',
];
const WRITE_ROUTES = [
    { method: 'put', path: '/api/v1/post/:id/share' },
    { method: 'post', path: '/api/v1/post/:id/share/requests' },
    { method: 'post', path: '/api/v1/post/:id/share/requests/:requestId/dismiss' },
    { method: 'post', path: '/api/v1/post/:id/share/transfer' },
    { method: 'post', path: '/api/v1/post/:id/share/transfer/accept' },
    { method: 'post', path: '/api/v1/post/:id/share/transfer/decline' },
    { method: 'post', path: '/api/v1/post/:id/share/transfer/cancel' },
];

/** The answer as JSON, when it is JSON. */
const jsonOf = (res) => { try { return res.json(); } catch { return null; } };

(async () => {
    const t = await boot();
    try {
        const author = t.network.addUser('author');
        t.network.addUser('reader');
        await t.get('/api/v1/blogs', { as: author, json: {} });
        const post = (await t.get('/api/v1/blogs/author/posts', { as: author, json: { title: 'Inventory Post', body: 'Inventory body', visibility: 'public' } })).json().post;
        await t.get(`/api/v1/posts/${post.id}/publish`, { as: author, json: {} });
        // A second post, so the transfer case has a fixture of its own and does not take the post's
        // ownership away from the cases after it.
        const transferPost = (await t.get('/api/v1/blogs/author/posts', { as: author, json: { title: 'Transfer Post', body: 'Transfer body', visibility: 'public' } })).json().post;
        // A short link for the post, so the pattern route answers with the post and not with the page
        // the app shows for an address that does not exist.
        await t.ctx.store.db.prepare('INSERT INTO blog_short_links (slug, post_id, created_by, created_at) VALUES (?, ?, ?, ?)')
            .run('zzinv', post.id, author.subject, Date.now());

        /** The values the inventory's own parameters are filled with. */
        const values = (name) => (name === 'handle' ? ['author']
            : name === 'slug' ? [post.slug]
            : name === 'id' ? [post.id]
            : name === 'requestId' ? ['req_inv']
            : name === 'short' ? ['zzinv']
            : [post.id]);

        /** What every path of the inventory answers: the route's own answer, not a fallback. */
        const EXPECTED = [
            { path: '/api/v1/shared-with-me', as: 'author', status: 200, body: '"items"' },
            { path: '/api/v1/share/people?name=author', as: 'author', status: 200 },
            { path: `/api/v1/post/${post.id}/share`, as: 'author', status: 200, body: '"ref"' },
            { path: `/api/v1/post/${post.id}/share/requests`, status: 405, code: 'share.method' },
            { path: '/.well-known/agent.json', status: 200, type: 'application/json' },
            { path: '/.well-known/mcp.json', status: 200, type: 'application/json' },
            { path: '/.well-known/mcp', status: 200, type: 'application/json' },
            { path: '/index.md', status: 200, type: 'text/markdown' },
            { path: '/?format=markdown', status: 200, type: 'text/markdown' },
            { path: '/@author.md', status: 200, type: 'text/markdown' },
            { path: `/@author/${post.slug}.md`, status: 200, type: 'text/markdown' },
            { path: '/@author?format=markdown', status: 200, type: 'text/markdown' },
            { path: `/@author/${post.slug}?format=markdown`, status: 200, type: 'text/markdown' },
            { path: '/zzinv', status: 302, location: `/@author/${post.slug}` },
        ];
        /** The write half of the inventory: the share routes, as the author of the post. */
        const UUID = '00000000-0000-4000-8000-000000000000';
        const EXPECTED_WRITES = [
            { method: 'put', path: `/api/v1/post/${post.id}/share`, body: { notify: false }, status: 200 },
            { method: 'post', path: `/api/v1/post/${post.id}/share/requests`, body: {}, status: 404 },
            { method: 'post', path: `/api/v1/post/${post.id}/share/requests/${UUID}/dismiss`, body: {}, status: 404 },
            { method: 'post', path: `/api/v1/post/${transferPost.id}/share/transfer`, body: { to: 'reader' }, status: 201 },
            { method: 'post', path: `/api/v1/post/${post.id}/share/transfer/accept`, body: { transfer_id: UUID }, status: 404 },
            { method: 'post', path: `/api/v1/post/${post.id}/share/transfer/decline`, body: { transfer_id: UUID }, status: 404 },
            { method: 'post', path: `/api/v1/post/${post.id}/share/transfer/cancel`, body: { transfer_id: UUID }, status: 404 },
        ];

        await check('the hand-written routes are served, and the walk cannot see them', async () => {
            // The crawler carries the same list: the two do not drift.
            assert.deepStrictEqual(HIDDEN && HIDDEN.get, GET_ROUTES, 'the crawler carries the same GET list');
            assert.deepStrictEqual(HIDDEN && HIDDEN.write, WRITE_ROUTES, 'and the same write list');

            // The crawl asks every one of them: the walk cannot see them, so the inventory is what asks.
            const getList = getPaths(t.app, values);
            for (const r of GET_ROUTES) for (const p of expand(r, values)) assert.ok(getList.includes(p), 'the crawl asks ' + p);
            const writeList = writePaths(t.app, values);
            for (const r of WRITE_ROUTES) for (const p of expand(r.path, values)) {
                assert.ok(writeList.some((w) => w.method === r.method && w.path === p), 'the crawl asks ' + r.method + ' ' + p);
            }

            // The walk really does not see them: that is why they are written by hand.
            const walked = new Set();
            for (const r of listRoutes(t.app)) for (const m of r.methods) walked.add(m + ' ' + r.path);
            for (const r of GET_ROUTES) {
                assert.ok(!walked.has('get ' + r) && !walked.has('_all ' + r), 'the walk does not see ' + r);
                for (const p of expand(r, values)) assert.ok(!walked.has('get ' + p), 'the walk does not see ' + p);
            }
            for (const r of WRITE_ROUTES) {
                assert.ok(!walked.has(r.method + ' ' + r.path), 'the walk does not see ' + r.method + ' ' + r.path);
                for (const p of expand(r.path, values)) assert.ok(!walked.has(r.method + ' ' + p), 'the walk does not see ' + r.method + ' ' + p);
            }

            // Every one of them is really served: the app answers it, and the answer is the route's own.
            for (const e of EXPECTED) {
                const res = await t.get(e.path, e.as ? { as: author } : {});
                assert.ok(res.status, e.path + ' got no answer');
                assert.strictEqual(res.how, 'read', e.path + ' got an answer that could be read');
                assert.notStrictEqual(res.status, 404, e.path + ' is a miss');
                assert.ok(!/There is nothing at this address/.test(res.text), e.path + ' is the app\'s own not-found page');
                assert.strictEqual(res.status, e.status, e.path + ' answered ' + res.status + ', the route must answer ' + e.status);
                if (e.code) assert.ok(String(res.text).includes(`"code":"${e.code}"`), e.path + ' answers ' + e.code);
                if (e.body) assert.ok(String(res.text).includes(e.body), e.path + ' carries ' + e.body);
                if (e.type) assert.ok(String(res.headers.get('content-type') || '').includes(e.type), e.path + ' is ' + e.type);
                if (e.location) assert.strictEqual(res.headers.get('location'), e.location, e.path + ' points at ' + e.location);
            }
            for (const e of EXPECTED_WRITES) {
                const res = await t.get(e.path, {
                    method: e.method.toUpperCase(), as: author, json: e.body || {},
                    headers: { origin: t.ctx.config.baseUrl, 'sec-fetch-site': 'same-origin' },
                });
                assert.ok(res.status, e.method + ' ' + e.path + ' got no answer');
                assert.strictEqual(res.how, 'read', e.method + ' ' + e.path + ' got an answer that could be read');
                assert.ok(!/There is nothing at this address/.test(res.text), e.method + ' ' + e.path + ' is a miss');
                assert.strictEqual(res.status, e.status, e.method + ' ' + e.path + ' answered ' + res.status + ', the route must answer ' + e.status);
            }

            // The control: an address the app does not have answers the page for an address that does not
            // exist. The entries above answer otherwise, so they are the routes' own answers.
            const miss = await t.get('/nope/nope');
            assert.strictEqual(miss.status, 404);
            assert.ok(String(miss.headers.get('content-type') || '').includes('text/html'));
            assert.ok(String(miss.text).includes('There is nothing at this address'));
        });

        await check('the inventory is the whole of what the walk cannot see', async () => {
            // The walk's own routes and the inventory between them: every path the crawler asks is in one
            // of the two, and the two do not overlap.
            const walkPaths = new Set();
            for (const r of listRoutes(t.app)) for (const p of expand(r.path, values)) walkPaths.add(p);
            const hidden = new Set(hiddenPaths(values).get);
            for (const p of hidden) assert.ok(!walkPaths.has(p), 'the inventory and the walk do not both claim ' + p);
        });

        await check('the routes the contract names are in the walk, and no mounted router is skipped', async () => {
            // The contract is an inventory of its own: every path it names is really a route of the app, and
            // the walk must see it - otherwise the walk and the count would share the same blind spot.
            const doc = openapi.document('blog');
            assert.ok(doc && doc.paths, 'the contract names the public API');
            const walked = listRoutes(t.app);
            for (const [p, item] of Object.entries(doc.paths)) {
                const template = p.split('?')[0].replace(/\{([^}]+)\}/g, ':$1');
                // Express keeps one route per method, so a path with three methods is three routes: the
                // walk must know all of them.
                const routes = walked.filter((r) => r.path === template);
                assert.ok(routes.length, 'the walk sees the contract path ' + template);
                const methods = new Set(routes.flatMap((r) => r.methods));
                for (const m of Object.keys(item)) {
                    if (!['get', 'post', 'put', 'patch', 'delete'].includes(m)) continue;
                    assert.ok(methods.has(m) || methods.has('_all'), 'the walk sees ' + m.toUpperCase() + ' ' + template);
                }
            }

            // And no router behind a mount is skipped: a router the walk cannot name is a route the crawl
            // never asks, which is the omission this file exists to close.
            let skipped = 0;
            const stack = (layers) => {
                for (const layer of layers) {
                    if (layer.route) continue;
                    if (layer.handle && Array.isArray(layer.handle.stack)) {
                        if (mountPath(layer) === null) { skipped++; continue; }
                        stack(layer.handle.stack);
                    }
                }
            };
            stack(t.app._router.stack);
            assert.equal(skipped, 0, 'no mounted router is skipped');
        });

        process.stdout.write('  security-crawl-inventory: ' + GET_ROUTES.length + ' GET routes and ' + WRITE_ROUTES.length + ' write routes are served, and the walk cannot see them\n');
    } finally {
        await t.close();
    }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
