'use strict';
/**
 * Blog's secrets never leave in a response or an event (roadmap WS-R task 5, the internal-secret
 * class). The Blog boots with sentinels as its Network OAuth client secret, its form (CSRF) secret
 * and its changelog GitHub token; Network refuses the sentinel client secret, so every call the Blog
 * makes to Community and Media with a service token fails too, and those failures are among the
 * paths read. The shared route walker (openvibe-sdk/testing crawlRoutes, wired in
 * test/helpers/crawl.js) asks every route of the booted app as anonymous, a reader, an author and
 * Network staff, with real and nonsense ids, plus the probes, unknown paths, the sign-in callback with
 * a forged code, the pages asked as Markdown, and every write route with a broken body and with a
 * well-formed one. No body or header may carry a sentinel (a form token derived from the form secret
 * is fine; the secret itself is not), nor may any event in the outbox.
 *
 *   node test/security-secrets.test.js
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const { walk, person, unanswered, leaks, offRoute } = require('./helpers/crawl');

const SECRETS = {
    OV_OAUTH_CLIENT_SECRET: 'sentinel-not-a-secret-blog-oauth-client',
    BLOG_FORM_SECRET: 'sentinel-not-a-secret-blog-form',
    CHANGELOG_GITHUB_TOKEN: 'sentinel-not-a-secret-blog-github',
};
const LONG = Array.from({ length: 100 }, (_, i) => `w${i}`).join(' ');
const NONSENSE = ['-1', 'pst_00000000000000000000000000', "'\"<x>", 'x'.repeat(300)];
const UUID = '00000000-0000-4000-8000-000000000000';
const WRITES = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const PROBES = ['/api/health', '/api/ready', '/api/nope', '/nope/nope', '/.env', '/api/%', '/callback?code=forged&state=forged', '/login?next=/', '/changelog', '/me'];

(async () => {
    // The per-actor limiter's clock moves on with every request: the walk asks one person for more than
    // a minute allows, and the limiter's 429 would stand between a route and its answer.
    let tick = 0;
    const t = await boot({ env: SECRETS, limitsNow: () => Date.now() + (tick++ * 61_000) });
    const author = t.network.addUser('author');
    const reader = t.network.addUser('reader');
    const staff = t.network.addUser('staffer', { role: 'admin' });
    await t.get('/api/v1/blogs', { as: author, json: {} });
    const newPost = async (title) => {
        const p = (await t.get('/api/v1/blogs/author/posts', { as: author, json: { title, body: LONG, visibility: 'public' } })).json().post;
        await t.get(`/api/v1/posts/${p.id}/publish`, { as: author, json: {} });
        return p;
    };
    const post = await newPost('A Post');
    await t.ctx.store.db.prepare('INSERT INTO blog_short_links (slug, post_id, created_by, created_at) VALUES (?, ?, ?, ?)')
        .run('zzshort', post.id, staff.subject, Date.now());
    const users = { reader, author, staff };
    const people = Object.fromEntries([['anonymous', null], ...Object.entries(users).map(([k, u]) => [k, person(t, u)])]);
    const ids = { handle: 'author', slug: post.slug, short: 'zzshort', requestId: UUID, subject: reader.subject, aid: 'att_x', commentId: 'cmt_1', action: ['edit', 'delete'], task: 'blog.draft_post' };

    const clean = (report) => {
        assert.ok(report.ok, report.failures.join('; '));
        assert.deepStrictEqual(unanswered(report), [], 'every request got an answer that could be read');
        assert.deepStrictEqual(offRoute(report), [], 'every path asked is one its route serves');
        assert.deepStrictEqual(leaks(report), [], 'no answer carries a sentinel');
    };

    await check('every GET route, page and probe, as four people, with real and nonsense ids: no sentinel', async () => {
        const report = await walk(t, {
            writes: false, identities: people, secrets: SECRETS, extra: PROBES,
            fixtures: {
                params: (name) => (name === 'short' || name === 'requestId' ? ids[name] : [ids[name] || post.id, ...(name === 'handle' || name === 'slug' ? [] : [1]), ...NONSENSE]),
                query: 'q=x&next=%2F&page=-1&code=forged&state=forged',
            },
        });
        clean(report);
        console.log(`    (${report.routes.length} routes, ${report.cells.length} requests)`);
    });

    await check('the pages asked as Markdown, by path query and by Accept header: no sentinel', async () => {
        const only = ['/', '/@:handle', '/@:handle/:slug'];
        for (const fixtures of [{ params: ids, query: 'format=markdown' }, { params: ids, headers: { accept: 'text/markdown' } }]) {
            const report = await walk(t, { only, identities: people, secrets: SECRETS, fixtures });
            clean(report);
            assert.strictEqual(report.cells.length, only.length * 4);
        }
    });

    /**
     * The writes: anonymous and the author, every route once with a broken body and once with the body
     * its page or client sends. A write that changes a post (a delete, an unpublish) gets a post of its
     * own, so an earlier write cannot change what a later one reaches.
     */
    const pool = [];
    const own = new Map();
    const writeIds = (name, route) => {
        if (name !== 'id' || !WRITES.has(route.method)) return ids[name] || post.id;
        const key = `${route.method} ${route.path}`;
        if (!own.has(key)) {
            if (!pool.length) throw new Error(`no post left for ${key}: make the pool bigger`);
            own.set(key, pool.shift());
        }
        return own.get(key);
    };
    const form = (fields, who) => new URLSearchParams({ ...(users[who] ? { _csrf: t.csrf(users[who]) } : {}), ...fields }).toString();
    const wellFormed = (route, who) => {
        const p = route.path;
        if (p === '/api/v1/post/:id/share') return { notify: false };
        if (p.endsWith('/share/transfer')) return { to: 'reader' };
        if (p.includes('/share/transfer/')) return { transfer_id: UUID };
        if (p.startsWith('/write/')) return form({ title: 'Crawl draft', head: 'Crawl draft', body: LONG, visibility: 'public', revision: '1' }, who);
        if (p.includes('/comments')) return form({ message: 'Crawl comment' }, who);
        if (p.endsWith('/react')) return form({ reaction: 'up', section: 'intro' }, who);
        if (p.startsWith('/desks/')) return form({ reason: 'crawl' }, who);
        return { title: 'Crawl', body: LONG, visibility: 'public', expected_revision: 1, media_id: 'med_x', comment: 'hi' };
    };

    await check('every write route, broken and well-formed, anonymous and as the author: no sentinel in the answer', async () => {
        const writers = { anonymous: null, author: people.author };
        for (const writes of [{ body: '{"broken": ', headers: { 'content-type': 'application/json' } }, { body: wellFormed }]) {
            for (let i = 0; i < 36; i++) pool.push(await newPost(`Crawl Fixture ${i}`));
            own.clear();
            const report = await walk(t, { writes, identities: writers, secrets: SECRETS, fixtures: { params: writeIds } });
            clean(report);
            // The comment's own actions (server/http/public.js): both are asked, and each reaches its handler
            // (the sign-in redirect, the form guard, Community), never the app's not-found page.
            const actions = report.cells.filter((c) => c.route === '/@:handle/:slug/comments/:commentId/:action(edit|delete)');
            assert.deepStrictEqual(actions.map((c) => `${c.identity} ${c.path.split('/').pop()}`).sort(), ['anonymous delete', 'anonymous edit', 'author delete', 'author edit']);
            for (const c of actions) assert.notStrictEqual(c.status, 404, `${c.identity} POST ${c.path} reached the comment handler`);
            for (const c of actions.filter((x) => x.identity === 'anonymous')) assert.match(String(c.redirect && c.redirect.location), /^\/auth\/login\?next=/, `${c.path}: a signed-out person is sent to sign in`);
            const author = actions.filter((x) => x.identity === 'author').map((c) => c.status);
            // Past the form guard, Community is asked and refuses: this Blog's service token rests on the sentinel.
            if (typeof writes.body === 'function') assert.deepStrictEqual(author, [502, 502], 'the author\'s form passes the form guard to Community');
            else assert.deepStrictEqual(author, [403, 403], 'a broken body has no form token: the form guard refuses it');
            pool.length = 0;
        }
    });

    await check('the events outbox carries no sentinel', async () => {
        const text = JSON.stringify(await t.events());
        for (const [k, v] of Object.entries(SECRETS)) assert.ok(!text.includes(v), `outbox carries ${k}`);
    });

    await t.close();
    done();
})().catch((e) => { console.error(e); process.exit(1); });
