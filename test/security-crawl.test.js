'use strict';
/**
 * The Blog is wired into the shared route walker right (test/helpers/crawl.js, openvibe-sdk/testing
 * crawlRoutes). The walker's own behaviour is the SDK's test; this file checks what the Blog gives it:
 * the routes its router stack hides are asked and really served, a signed-in person is signed in, a
 * write gets past the same-site guard to the route, and a planted value the walk should catch is caught.
 *
 *   node test/security-crawl.test.js
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const { UNSEEN, walk, person, unanswered, leaks } = require('./helpers/crawl');

const LONG = Array.from({ length: 100 }, (_, i) => `w${i}`).join(' ');
const UUID = '00000000-0000-4000-8000-000000000000';
const WRITES = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

(async () => {
    let tick = 0;
    const t = await boot({ limitsNow: () => Date.now() + (tick++ * 61_000) });
    const author = t.network.addUser('author');
    await t.get('/api/v1/blogs', { as: author, json: {} });
    const make = async (title, words, publish) => {
        const p = (await t.get('/api/v1/blogs/author/posts', { as: author, json: { title, body: `${words} ${LONG}`, visibility: 'public' } })).json().post;
        if (publish) await t.get(`/api/v1/posts/${p.id}/publish`, { as: author, json: {} });
        return p;
    };
    const pub = await make('Wiring Post', 'wiring-open-words', true);
    const draft = await make('Wiring Draft', 'wiring-draft-words', false);
    const scrap = await make('Wiring Scrap', 'wiring-scrap-words', true);   // what the writes change
    await t.ctx.store.db.prepare('INSERT INTO blog_short_links (slug, post_id, created_by, created_at) VALUES (?, ?, ?, ?)')
        .run('zzwire', pub.id, author.subject, Date.now());

    const report = await walk(t, {
        identities: { anonymous: null, author: person(t, author) },
        fixtures: {
            params: (name, route) => {
                if (name === 'id') return WRITES.has(route.method) ? scrap.id : [pub.id, draft.id];
                return { handle: 'author', slug: pub.slug, short: 'zzwire', requestId: UUID, subject: author.subject, task: 'blog.draft_post' }[name] || pub.id;
            },
        },
        writes: { body: (route) => (route.path === '/api/v1/post/:id/share' ? { notify: false } : {}) },
        secrets: { draft: 'wiring-draft-words' },
    });
    const cell = (identity, method, route) => report.cells.find((c) => c.identity === identity && c.method === method && c.route === route);

    await check('every route was asked as both people, and every answer was read', async () => {
        assert.deepStrictEqual(report.failures, [], 'no route is missing a fixture');
        assert.ok(report.ok);
        assert.deepStrictEqual(unanswered(report), []);
        assert.ok(report.routes.length > 150, `the walk saw the app's routes (${report.routes.length})`);
    });

    await check('the routes the router stack hides are asked, and each is really served', async () => {
        for (const p of UNSEEN.get) {
            const c = cell('author', 'GET', p);
            assert.ok(c, `GET ${p} is in the walk`);
            assert.notStrictEqual(c.status, 404, `GET ${c.path} is served, not the app's not-found page`);
        }
        assert.strictEqual(cell('anonymous', 'GET', '/:short').status, 302, 'the short link answers with its post');
        for (const [method, p] of UNSEEN.write) assert.ok(cell('author', method.toUpperCase(), p), `${method} ${p} is in the walk`);
    });

    await check('a write carries the site origin and reaches the route, not the same-site guard', async () => {
        // The model choice refuses a write from another origin (server/http/ai-choices.js): past it, there is no AI here (503).
        assert.strictEqual(cell('author', 'PUT', '/api/ai/choices/:task').status, 503, 'the model choice took the write as from openvibe.blog');
        const share = cell('author', 'PUT', '/api/v1/post/:id/share');
        assert.ok(share.status >= 200 && share.status < 300, `the author's share write reached the share route (${share.status})`);
        assert.strictEqual(cell('author', 'POST', '/api/v1/posts/:id/publish').status, 200, 'the author publishes their own post');
        const anon = cell('anonymous', 'POST', '/api/v1/posts/:id/publish').status;
        assert.ok([401, 403].includes(anon), `a signed-out write is refused by the route (${anon})`);
    });

    await check('a planted value is caught: the draft reaches its author, and nobody else', async () => {
        const found = leaks(report);
        assert.ok(found.some((l) => l.startsWith(`author GET /api/v1/posts/${draft.id} 200`)), `the author reads the draft (${found.join('; ')})`);
        assert.deepStrictEqual(found.filter((l) => !l.startsWith('author ')), [], 'no one else reads it');
    });

    await t.close();
    done();
})().catch((e) => { console.error(e); process.exit(1); });
