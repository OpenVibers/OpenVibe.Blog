'use strict';
/**
 * Blog's secrets never leave in a response or an event (roadmap WS-R task 5, the internal-secret
 * class). The Blog boots with sentinels as its Network OAuth client secret, its form (CSRF) secret
 * and its changelog GitHub token; Network refuses the sentinel client secret, so every call the Blog
 * makes to Community and Media with a service token fails too, and those failures are among the
 * paths read. Every route the booted app has is requested as anonymous, a reader, an author and
 * Network staff, with real and nonsense ids, plus the probes, unknown paths, the sign-in callback
 * with a forged code, and every write route with a broken body and with a well-formed one. No body
 * or header may carry a sentinel (a form token derived from the form secret is fine; the secret
 * itself is not), nor may any event in the outbox.
 *
 * The routes the walk cannot see are the crawler's own inventory (test/security-crawl.js): the share
 * API (the app mounts it behind a path test), the agent and MCP discovery, the Markdown twins and the
 * short link (a pattern). The counts below are the walk plus that inventory, so a route the walk
 * misses cannot hide from the count, and test/security-crawl-inventory.test.js asserts the inventory
 * on its own.
 *
 *   node test/security-secrets.test.js
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const { crawlWrites, getPaths, crawl, listRoutes, expand, hiddenPaths, HIDDEN, leaks, nextAddress, BROKEN, writePaths } = require('./security-crawl');

const SECRETS = {
    OV_OAUTH_CLIENT_SECRET: 'sentinel-not-a-secret-blog-oauth-client',
    BLOG_FORM_SECRET: 'sentinel-not-a-secret-blog-form',
    CHANGELOG_GITHUB_TOKEN: 'sentinel-not-a-secret-blog-github',
};
const LONG = Array.from({ length: 100 }, (_, i) => `w${i}`).join(' ');
const NONSENSE = ['-1', 'pst_00000000000000000000000000', "'\"<x>", 'x'.repeat(300)];
const QUERY = 'q=x&next=%2F&page=-1&code=forged&state=forged';
/** The share API asks for a uuid (a transfer id, an access request id). */
const UUID = '00000000-0000-4000-8000-000000000000';

(async () => {
    // The per-actor limiter's clock moves on with every request: this file asks one actor for more than
    // a minute allows (the whole matrix of reads, and a fixture of its own for every write path that
    // names a post), and the limiter's own 429 would stand between a route and the answer read here.
    let tick = 0;
    const t = await boot({ env: SECRETS, limitsNow: () => Date.now() + (tick++ * 61_000) });
    const author = t.network.addUser('author');
    const reader = t.network.addUser('reader');
    const staff = t.network.addUser('staffer', { role: 'admin' });
    await t.get('/api/v1/blogs', { as: author, json: {} });
    const post = (await t.get('/api/v1/blogs/author/posts', { as: author, json: { title: 'A Post', body: LONG, visibility: 'public' } })).json().post;
    await t.get(`/api/v1/posts/${post.id}/publish`, { as: author, json: {} });
    const people = { anonymous: null, reader, author, staff };
    /** The read ids: the handle, the slug, the ids and the nonsense ones. */
    const values = (name) => {
        if (name === 'handle') return ['author', ...NONSENSE];
        if (name === 'slug') return [post.slug, ...NONSENSE];
        if (name === 'short') return ['zzshort'];
        if (name === 'requestId') return [UUID];
        if (name === 'subject') return [reader.subject];
        if (name === 'aid') return ['att_x'];
        if (name === 'commentId') return ['cmt_1'];
        return [post.id, 1, ...NONSENSE];
    };
    /** The write ids: one real id per parameter, so the matrix is every write route and path once. */
    const writeValues = (name) => {
        if (name === 'handle') return ['author'];
        if (name === 'slug') return [post.slug];
        if (name === 'short') return ['zzshort'];
        if (name === 'requestId') return [UUID];
        if (name === 'subject') return [reader.subject];
        if (name === 'aid') return ['att_x'];
        if (name === 'commentId') return ['cmt_1'];
        if (name === 'action') return ['edit', 'delete'];
        return [post.id];
    };
    const PROBES = ['/api/health', '/api/ready', '/api/nope', '/nope/nope', '/.env', '/api/%', '/callback?code=forged&state=forged', '/login?next=/', '/changelog', '/me'];

    // A short link for the post, so the pattern route answers with the post and not with the page the
    // app shows for an address that does not exist.
    await t.ctx.store.db.prepare('INSERT INTO blog_short_links (slug, post_id, created_by, created_at) VALUES (?, ?, ?, ?)')
        .run('zzshort', post.id, staff.subject, Date.now());

    /**
     * One post for every write path that names the post's id: a case that would change the fixture (a
     * delete, an unpublish) gets a post of its own, so an earlier delete cannot change a later case.
     */
    const fixtures = new Map();
    let made = 0;
    for (const { path } of writePaths(t.app, writeValues)) {
        if (!path.includes(post.id)) continue;
        const own = (await t.get('/api/v1/blogs/author/posts', { as: author, json: { title: `Crawl Fixture ${++made}`, body: LONG, visibility: 'public' } })).json().post;
        fixtures.set(path, own.id);
    }

    /** The routes that read a form: the editor, the comment form, the reaction and the desk cards. */
    const readsForm = (path) => path.startsWith('/write/') || path.includes('/comments') || path.endsWith('/react') || path.startsWith('/desks/');
    /** The body a write route wants: a form for the routes that read one, the share API's own JSON. */
    const routeBody = (path, as) => {
        const csrf = as && as.subject ? t.csrf(as) : '';
        if (path.startsWith('/api/v1/post/') && path.includes('/share')) {
            if (path.endsWith('/share')) return JSON.stringify({ notify: false });
            if (path.endsWith('/transfer')) return JSON.stringify({ to: 'reader' });
            if (path.includes('/transfer/')) return JSON.stringify({ transfer_id: UUID });
            return JSON.stringify({});
        }
        if (path.startsWith('/write/')) return new URLSearchParams({ _csrf: csrf, title: 'Crawl draft', head: 'Crawl draft', body: LONG, visibility: 'public', revision: '1' }).toString();
        if (path.includes('/comments')) return new URLSearchParams({ _csrf: csrf, message: 'Crawl comment' }).toString();
        if (path.endsWith('/react')) return new URLSearchParams({ _csrf: csrf, reaction: 'up', section: 'intro' }).toString();
        if (path.startsWith('/desks/')) return new URLSearchParams({ _csrf: csrf, reason: 'crawl' }).toString();
        return null;
    };
    /**
     * The fixture of one write case: the route's own body, and a path of its own for the routes that
     * name a post. A malformed body stays malformed: that is the parser's answer, not the route's.
     */
    const fixture = (one) => {
        const own = fixtures.get(one.path);
        const asked = own ? one.path.split(post.id).join(own) : one.path;
        const form = readsForm(one.path);
        const contentType = form ? 'application/x-www-form-urlencoded' : 'application/json';
        if (one.bi === 0) return { path: asked, contentType };
        return { path: asked, body: routeBody(one.path, one.as) || one.body, contentType };
    };

    await check('every GET route, page and probe, as four people: no sentinel', async () => {
        // The count below is the walk plus the hand-written inventory: the crawler has to carry it.
        assert.ok(HIDDEN && HIDDEN.get && HIDDEN.get.length, 'the crawler carries the hand-written inventory of the routes the walk cannot see');
        const paths = getPaths(t.app, values, { query: QUERY, extra: PROBES });
        // The list is checked against the walk plus the hand-written inventory plus the probes, not
        // against the walker's own list: the walk drops the routes it cannot see, and a count that
        // repeats the omission proves nothing.
        const expected = new Set();
        for (const r of listRoutes(t.app)) {
            if (!r.methods.includes('get') && !r.methods.includes('_all')) continue;
            for (const p of expand(r.path, values)) {
                expected.add(p);
                if (QUERY && !p.includes('?')) expected.add(p + '?' + QUERY);
            }
        }
        for (const p of hiddenPaths(values).get) expected.add(p);   // the inventory is asked as it is written
        for (const p of PROBES) expected.add(p);
        assert.deepStrictEqual(new Set(paths), expected, 'every route is in the list (the walk, the hand-written inventory and the probes)');
        const r = await crawl(t, paths, people, () => SECRETS);
        const matrix = paths.length * Object.keys(people).length;
        assert.equal(r.asked, matrix, "every path was asked as every person (" + r.asked + " of " + matrix + ")");
        assert.equal(r.answered, matrix, "every request got a response that could be read (" + r.answered + " of " + matrix + ")");
        assert.deepStrictEqual(r.missed, [], "every request reached the app and its answer could be read: " + r.missed.join(", "));
        assert.deepStrictEqual(r.outcomes, { read: r.asked }, 'every answer could be read');
        process.stdout.write("  " + matrix + " requests: " + paths.length + " paths as " + Object.keys(people).length + " people\n");
        console.log(`    (${paths.length} paths × 4 people; answers ${JSON.stringify(r.statuses)})`);
        assert.ok(r.answered >= paths.length * 3);
        assert.deepStrictEqual(r.found, []);
    });

    await check('the negotiation the walker cannot see: the same pages, asked as Markdown, as every person', async () => {
        // The Markdown twin of a page is asked with the header a browser sends (Accept: text/markdown),
        // which is not a path the walker can find. The identity matrix is the same one: a person who
        // may not read the page must not read it as Markdown either.
        const pages = ['/', '/@author', `/@author/${post.slug}`];
        const r = await crawl(t, pages, people, () => SECRETS, { headers: { accept: 'text/markdown' } });
        const matrix = pages.length * Object.keys(people).length;
        assert.equal(r.asked, matrix, 'every page was asked as every person (' + r.asked + ' of ' + matrix + ')');
        assert.equal(r.answered, matrix, 'every request got an answer that could be read (' + r.answered + ')');
        assert.deepStrictEqual(r.missed, [], 'every request reached the app: ' + r.missed.join(', '));
        assert.deepStrictEqual(r.outcomes, { read: r.asked }, 'every answer could be read');
        assert.deepStrictEqual(r.found, [], 'no sentinel in the Markdown answers');
    });

    await check('the Share write rows reach the share route, not the guard in front of it', async () => {
        // The shared SDK's share router refuses a cookie write that carries no same-site marker
        // (403 `share.csrf`), so a write that stopped there never reached the route's own answer.
        // Each share write is asked on its own here: the answer must be the route's own.
        for (const w of hiddenPaths(writeValues).write) {
            const r = await t.get(w.path, {
                method: w.method.toUpperCase(), as: author, body: BROKEN,
                headers: { 'content-type': 'application/json', origin: t.ctx.config.baseUrl, 'sec-fetch-site': 'same-origin', 'x-forwarded-for': nextAddress() },
            });
            assert.ok(!(r.status === 403 && String(r.text).includes('share.csrf')), `${w.method} ${w.path} stopped at the CSRF guard (${r.status})`);
            assert.ok(String(r.text).includes('"code":"share.'), `${w.method} ${w.path} answered with the share route's own code (${r.status} ${String(r.text).slice(0, 80)})`);
        }
    });

    await check('the comment routes answer with a form of their own: both actions, on a comment each', async () => {
        // The comment routes read a form (express.urlencoded) and a CSRF token, so the crawl asks them
        // with a JSON body and gets the form guard's refusal, not the route's own answer. These are the
        // rows that reach the route: a form with the token, as the author of the comment.
        //
        // Community has to answer for the comments to exist, and this suite's sentinel client secret is
        // the one Network refuses - so this check boots its own app with a secret Network accepts.
        const c = await boot({ env: { OV_OAUTH_CLIENT_SECRET: 'shh' } });
        try {
            const owner = c.network.addUser('author');
            await c.get('/api/v1/blogs', { as: owner, json: {} });
            const post2 = (await c.get('/api/v1/blogs/author/posts', { as: owner, json: { title: 'Second Post', body: LONG, visibility: 'public' } })).json().post;
            await c.get(`/api/v1/posts/${post2.id}/publish`, { as: owner, json: {} });
            const token = c.csrf(owner);
            // Two comments, so the delete of one does not change the case of the other.
            for (const message of ['first', 'second']) {
                const r = await c.get(`/@author/${post2.slug}/comments`, { method: 'POST', as: owner, form: { message, _csrf: token } });
                assert.strictEqual(r.status, 303, `the comment was posted (${r.status})`);
            }
            const ids = [];
            for (const th of c.community.threads.values()) for (const cm of th.comments || []) ids.push(cm.id);
            assert.strictEqual(ids.length, 2, 'two comments exist');
            const [first, second] = ids;
            // The edit action: the route's own answer is the redirect back to the post.
            const edited = await c.get(`/@author/${post2.slug}/comments/${first}/edit`, { method: 'POST', as: owner, form: { message: 'edited', _csrf: token } });
            assert.strictEqual(edited.status, 303, `the edit answered ${edited.status}`);
            assert.ok(String(edited.headers.get('location') || '').includes('#comments'), 'and it answers the post page');
            // The delete action, on the other comment: its own answer too.
            const deleted = await c.get(`/@author/${post2.slug}/comments/${second}/delete`, { method: 'POST', as: owner, form: { _csrf: token } });
            assert.strictEqual(deleted.status, 303, `the delete answered ${deleted.status}`);
            // The delete changed only its own comment: the other one is still there and still editable.
            const still = await c.get(`/@author/${post2.slug}/comments/${first}/edit`, { method: 'POST', as: owner, form: { message: 'edited again', _csrf: token } });
            assert.strictEqual(still.status, 303, `the other comment is still editable (${still.status})`);
            // And a form without the token is refused by the route's own check.
            const noToken = await c.get(`/@author/${post2.slug}/comments/${first}/edit`, { method: 'POST', as: owner, form: { message: 'no token' } });
            assert.strictEqual(noToken.status, 403, `a form without a token is refused (${noToken.status})`);
            // A signed-out visitor is sent to the sign-in page, by the route's own rule.
            const anon = await c.get(`/@author/${post2.slug}/comments`, { method: 'POST', form: { message: 'x' } });
            assert.strictEqual(anon.status, 303, `a signed-out visitor is sent to sign in (${anon.status})`);
            assert.ok(String(anon.headers.get('location') || '').includes('/auth/login'), 'to the sign-in page');
        } finally { await c.close(); }
    });

    await check('every write route, broken and well-formed, anonymous and as the author: no sentinel in the answer', async () => {
        const writePeople = { anonymous: null, author };
        const bodies = [
            { body: BROKEN, contentType: 'application/json' },
            { body: JSON.stringify({ title: 'Crawl', body: LONG, visibility: 'public', expected_revision: 1, media_id: 'med_x' }), contentType: 'application/json' },
        ];
        const r = await crawlWrites(t, t.app, writeValues, writePeople, SECRETS, {
            bodies, origin: t.ctx.config.baseUrl, fixture,
        });
        // The matrix is counted, not assumed: every write route and path of the app and the hand-written
        // inventory was asked, as every person, with every body, each request with its own address, and
        // each one must have reached the app.
        // A route registered for several write methods is asked once for each of them: the walk keeps
        // one route with its own methods, and every method of it is a write the matrix asks.
        const walked = listRoutes(t.app)
            .reduce((n, x) => n + x.methods.filter((m) => ['post', 'put', 'patch', 'delete'].includes(m))
                .reduce((k) => k + expand(x.path, writeValues).length, 0), 0);
        const hidden = hiddenPaths(writeValues).write.length;
        assert.equal(r.expected, (walked + hidden) * Object.keys(writePeople).length * bodies.length,
            "every write route and path is in the matrix (the walk's " + walked + " and the hand-written " + hidden + ", as every person, with every body)");
        assert.equal(r.asked, r.expected, "every write route and path was asked as every person (" + r.asked + " of " + r.expected + ")");
        assert.equal(r.answered, r.expected, "every write request got a response that could be read (" + r.answered + " of " + r.expected + ")");
        assert.deepStrictEqual(r.missed, [], "every write request reached the app and its answer could be read: " + r.missed.join(", "));
        assert.deepStrictEqual(r.outcomes, { read: r.asked, refused: 0, timeout: 0, unreadable: 0 }, 'every write request was answered and its body read');
        process.stdout.write("  " + r.asked + " write requests: " + (walked + hidden) + " write routes and paths as " + Object.keys(writePeople).length + " people with " + bodies.length + " bodies\n");
        assert.deepStrictEqual(r.found, []);
    });

    await check('the events outbox carries no sentinel', async () => {
        const text = JSON.stringify(await t.events());
        for (const [k, v] of Object.entries(SECRETS)) assert.ok(!text.includes(v), `outbox carries ${k}`);
    });

    await t.close();
    done();
})().catch((e) => { console.error(e); process.exit(1); });
