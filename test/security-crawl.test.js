'use strict';
/**
 * The Blog is wired into the shared route walker right (test/helpers/crawl.js, openvibe-sdk/testing
 * crawlRoutes). The walker's own behaviour is the SDK's test; this file checks what the Blog gives it:
 * the routes its router stack hides are asked and really served, a signed-in person is signed in, a
 * write gets past the same-site guard to the route, a path parameter with a pattern gets a value its route
 * serves, the writes the router stack hides do what they say, and a planted value the walk should catch
 * is caught.
 *
 *   node test/security-crawl.test.js
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const { UNSEEN, walk, person, unanswered, leaks, offRoute } = require('./helpers/crawl');

const LONG = Array.from({ length: 100 }, (_, i) => `w${i}`).join(' ');
const UUID = '00000000-0000-4000-8000-000000000000';
const WRITES = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const ACTION = '/@:handle/:slug/comments/:commentId/:action(edit|delete)';

(async () => {
    let tick = 0;
    const t = await boot({ limitsNow: () => Date.now() + (tick++ * 61_000) });
    const author = t.network.addUser('author');
    t.network.addUser('reader');   // whom the walk's share transfer offers the post to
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
    // Two of the author's own comments on the open post: the walk edits the first and deletes the second.
    for (const message of ['First wiring comment', 'Second wiring comment']) {
        const r = await t.get(`/@author/${pub.slug}/comments`, { as: author, form: { _csrf: t.csrf(author), message } });
        assert.strictEqual(r.status, 303, `the author comments (${r.status})`);
    }
    const comments = [...t.community.threads.values()].flatMap((th) => th.comments);
    assert.strictEqual(comments.length, 2);
    const form = (who, fields) => new URLSearchParams({ ...(who === 'author' ? { _csrf: t.csrf(author) } : {}), ...fields }).toString();

    const report = await walk(t, {
        identities: { anonymous: null, author: person(t, author) },
        fixtures: {
            params: (name, route) => {
                if (name === 'id') return WRITES.has(route.method) ? scrap.id : [pub.id, draft.id];
                if (name === 'commentId') return comments.map((c) => c.id);   // zipped with :action, not crossed
                if (name === 'action') return ['edit', 'delete'];
                return { handle: 'author', slug: pub.slug, short: 'zzwire', requestId: UUID, subject: author.subject, task: 'blog.draft_post' }[name] || pub.id;
            },
        },
        // The bodies the share client and the comment form send (openvibe-sdk/share client, server/http/public.js).
        writes: {
            body: (route, who) => {
                const p = route.path;
                if (p === '/api/v1/post/:id/share') return { notify: false };
                if (p.endsWith('/share/transfer')) return { to: 'reader' };
                if (p.includes('/share/transfer/')) return { transfer_id: UUID };
                if (p === ACTION) return form(who, { message: 'Edited by the walk' });
                return {};
            },
        },
        secrets: { draft: 'wiring-draft-words' },
    });
    const cell = (identity, method, route) => report.cells.find((c) => c.identity === identity && c.method === method && c.route === route);

    await check('every route was asked as both people, and every answer was read', async () => {
        assert.deepStrictEqual(report.failures, [], 'no route is missing a fixture');
        assert.ok(report.ok);
        assert.deepStrictEqual(unanswered(report), []);
        assert.ok(report.routes.length > 150, `the walk saw the app's routes (${report.routes.length})`);
        assert.deepStrictEqual(offRoute(report), [], 'every path asked is one its route serves');
    });

    await check("a comment's own actions are asked with edit and delete, and each reaches its handler", async () => {
        const [first, second] = comments;
        const asked = report.cells.filter((c) => c.route === ACTION).map((c) => `${c.identity} ${c.path}`).sort();
        assert.deepStrictEqual(asked, ['anonymous', 'author'].flatMap((who) => [`${who} /@author/${pub.slug}/comments/${first.id}/edit`, `${who} /@author/${pub.slug}/comments/${second.id}/delete`]));
        for (const c of report.cells.filter((x) => x.route === ACTION)) {
            assert.notStrictEqual(c.status, 404, `${c.identity} POST ${c.path} is served, not the app's not-found page`);
            assert.strictEqual(c.status, 303, `${c.identity} POST ${c.path} (${c.status})`);
            const to = c.identity === 'author' ? `/@author/${pub.slug}#comments` : `/auth/login?next=${encodeURIComponent(`/@author/${pub.slug}`)}`;
            assert.strictEqual(c.redirect.location, to, `${c.identity} POST ${c.path} goes to ${to}`);
        }
        // Past the form guard to Community: the first comment is changed, the second is gone.
        assert.strictEqual(first.message, 'Edited by the walk');
        assert.ok(second.deleted, 'the second comment is deleted');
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

    await check('the share writes the router stack hides are answered by the share API, with their outcomes', async () => {
        const status = (p) => cell('author', 'POST', p).status;
        assert.strictEqual(status('/api/v1/post/:id/share/transfer'), 201, 'the author offers the post to the reader');
        const view = (await t.get(`/api/v1/post/${scrap.id}/share`, { as: author })).json();
        assert.ok(view.transfer && view.transfer.state === 'pending', `the offer is pending (${JSON.stringify(view.transfer)})`);
        assert.strictEqual(view.you && view.you.role, 'owner', 'and the post is still the author\'s');
        // The share store's refusals (share.not_found), not a path nobody serves: access is requested only of
        // an item shared with people (this post is public), and the request and transfer ids are unknown.
        for (const p of ['/api/v1/post/:id/share/requests', '/api/v1/post/:id/share/requests/:requestId/dismiss', '/api/v1/post/:id/share/transfer/accept', '/api/v1/post/:id/share/transfer/decline', '/api/v1/post/:id/share/transfer/cancel']) {
            const c = cell('author', 'POST', p);
            assert.strictEqual(c.status, 404, `POST ${c.path} (${c.status})`);
            const again = await t.get(c.path, { as: author, json: p.includes('/transfer/') ? { transfer_id: UUID } : {}, headers: { origin: t.ctx.config.baseUrl, 'sec-fetch-site': 'same-origin' } });
            assert.strictEqual(again.json().code, 'share.not_found', `POST ${c.path} is answered by the share store`);
        }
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
