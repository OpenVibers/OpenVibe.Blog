'use strict';
/**
 * Blog's secrets never leave in a response or an event (roadmap WS-R task 5, the internal-secret
 * class). The Blog boots with sentinels as its Network OAuth client secret, its form (CSRF) secret
 * and its changelog GitHub token; Network refuses the sentinel client secret, so every call the Blog
 * makes to Community and Media with a service token fails too, and those failures are among the
 * paths read. Every route the booted app has (listed from Express's router stack,
 * test/security-crawl.js) is requested as anonymous, a reader, an author and Network staff, with
 * real and nonsense ids, plus the probes, unknown paths, the sign-in callback with a forged code,
 * and every write route with a broken body and with a well-formed one. No body or header may carry a
 * sentinel (a form token derived from the form secret is fine; the secret itself is not), nor may
 * any event in the outbox.
 *
 * The routes the walker cannot see are listed here by hand - the share API (mounted behind a path
 * test), the agent and MCP discovery, the Markdown twins and the short link (a pattern) - because the
 * walker's own list is never the whole list: a route it misses must not hide from the count.
 *
 *   node test/security-secrets.test.js
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const { crawlWrites, getPaths, crawl, listRoutes, expand, leaks, nextAddress, BROKEN } = require('./security-crawl');

const SECRETS = {
    OV_OAUTH_CLIENT_SECRET: 'sentinel-not-a-secret-blog-oauth-client',
    BLOG_FORM_SECRET: 'sentinel-not-a-secret-blog-form',
    CHANGELOG_GITHUB_TOKEN: 'sentinel-not-a-secret-blog-github',
};
const LONG = Array.from({ length: 100 }, (_, i) => `w${i}`).join(' ');
const NONSENSE = ['-1', 'pst_00000000000000000000000000', "'\"<x>", 'x'.repeat(300)];
const QUERY = 'q=x&next=%2F&page=-1&code=forged&state=forged';

(async () => {
    const t = await boot({ env: SECRETS });
    const author = t.network.addUser('author');
    const reader = t.network.addUser('reader');
    const staff = t.network.addUser('staffer', { role: 'admin' });
    await t.get('/api/v1/blogs', { as: author, json: {} });
    const post = (await t.get('/api/v1/blogs/author/posts', { as: author, json: { title: 'A Post', body: LONG, visibility: 'public' } })).json().post;
    await t.get(`/api/v1/posts/${post.id}/publish`, { as: author, json: {} });
    const people = { anonymous: null, reader, author, staff };
    const values = (name) => (name === 'handle' ? ['author', ...NONSENSE] : name === 'slug' ? [post.slug, ...NONSENSE] : [post.id, 1, ...NONSENSE]);
    const writeValues = (name) => (name === 'handle' ? ['author'] : name === 'slug' ? [post.slug] : name === 'subject' ? [reader.subject] : name === 'aid' ? ['att_x'] : name === 'commentId' ? ['1'] : name === 'action' ? ['edit', 'delete'] : [post.id]);

    // A short link for the post, so the pattern route answers with the post and not with the page the
    // app shows for an address that does not exist.
    await t.ctx.store.db.prepare('INSERT INTO blog_short_links (slug, post_id, created_by, created_at) VALUES (?, ?, ?, ?)')
        .run('zzshort', post.id, staff.subject, Date.now());

    // The routes the walker cannot see, written down here: the share API (mounted behind a path test),
    // the agent and MCP discovery (a fixed list of paths), the Markdown twins and the format
    // negotiation, and the short link (a pattern). The app must really serve them, and the crawl must
    // ask them: the count is only honest if the inventory is checked independently of the walker.
    const SHARE_READS = [
        `/api/v1/post/${post.id}/share`,
        `/api/v1/post/${post.id}/share/requests`,
        '/api/v1/share/people?name=author',
        '/api/v1/shared-with-me',
    ];
    const SHARE_WRITES = [
        { method: 'put', path: `/api/v1/post/${post.id}/share` },
        { method: 'post', path: `/api/v1/post/${post.id}/share/requests` },
        { method: 'post', path: `/api/v1/post/${post.id}/share/requests/req_1/dismiss` },
        { method: 'post', path: `/api/v1/post/${post.id}/share/transfer` },
        { method: 'post', path: `/api/v1/post/${post.id}/share/transfer/accept` },
        { method: 'post', path: `/api/v1/post/${post.id}/share/transfer/decline` },
        { method: 'post', path: `/api/v1/post/${post.id}/share/transfer/cancel` },
    ];
    const DISCOVERY = ['/.well-known/agent.json', '/.well-known/mcp.json', '/.well-known/mcp'];
    const TWINS = ['/index.md', '/@author.md', `/@author/${post.slug}.md`, '/?format=markdown', '/@author?format=markdown', `/@author/${post.slug}?format=markdown`];
    const SHORT = ['/zzshort'];
    const INVENTORY = [...SHARE_READS, ...DISCOVERY, ...TWINS, ...SHORT];
    // What each route of the inventory must answer, asked on its own with its own address: the route's
    // own answer, not a generic 404 or 405 and not a Markdown fallback of a page that is not there.
    const EXPECTED = [
        { path: `/api/v1/post/${post.id}/share`, as: null, status: 404, code: 'share.not_found' },
        { path: `/api/v1/post/${post.id}/share`, as: author, status: 200, body: '"ref"' },
        { path: `/api/v1/post/${post.id}/share/requests`, as: null, status: 405, code: 'share.method' },
        { path: '/api/v1/share/people?name=author', as: null, status: 404, code: 'share.not_found' },
        // The people lookup asks Network to resolve the name, and Network refuses this site's
        // sentinel client secret, so the route's own refusal is the upstream error it hides behind.
        { path: '/api/v1/share/people?name=author', as: author, status: 500, code: 'share.internal' },
        { path: '/api/v1/shared-with-me', as: null, status: 404, code: 'share.not_found' },
        { path: '/api/v1/shared-with-me', as: author, status: 200, body: '"items"' },
        { path: '/.well-known/agent.json', as: null, status: 200, type: 'application/json' },
        { path: '/.well-known/mcp.json', as: null, status: 200, type: 'application/json' },
        { path: '/.well-known/mcp', as: null, status: 200, type: 'application/json' },
        { path: '/index.md', as: null, status: 200, type: 'text/markdown' },
        { path: '/@author.md', as: null, status: 200, type: 'text/markdown' },
        { path: `/@author/${post.slug}.md`, as: null, status: 200, type: 'text/markdown' },
        { path: '/?format=markdown', as: null, status: 200, type: 'text/markdown' },
        { path: '/@author?format=markdown', as: null, status: 200, type: 'text/markdown' },
        { path: `/@author/${post.slug}?format=markdown`, as: null, status: 200, type: 'text/markdown' },
        // The negotiation the walker cannot see: the same page, asked as Markdown.
        { path: `/@author/${post.slug}`, as: null, status: 200, type: 'text/markdown', headers: { accept: 'text/markdown' } },
        { path: '/zzshort', as: null, status: 302, location: `/@author/${post.slug}` },
    ];
    const PROBES = ['/api/health', '/api/ready', '/api/nope', '/nope/nope', '/.env', '/api/%', '/callback?code=forged&state=forged', '/login?next=/', '/changelog', '/me'];

    await check('every route the walker cannot see answers with the route\'s own answer, not a fallback', async () => {
        for (const e of EXPECTED) {
            const r = await t.get(e.path, { ...(e.as ? { as: e.as } : {}), headers: { ...(e.headers || {}), 'x-forwarded-for': nextAddress() } });
            assert.strictEqual(r.status, e.status, `${e.path} answered ${r.status}, the route must answer ${e.status}`);
            if (e.code) assert.ok(String(r.text).includes(`"code":"${e.code}"`), `${e.path} answers ${e.code}`);
            if (e.body) assert.ok(String(r.text).includes(e.body), `${e.path} carries ${e.body}`);
            if (e.type) assert.ok(String(r.headers.get('content-type') || '').includes(e.type), `${e.path} is ${e.type}`);
            if (e.location) assert.strictEqual(r.headers.get('location'), e.location, `${e.path} points at ${e.location}`);
        }
        // The control: an address the app does not have answers the page for an address that does not
        // exist. The entries above answer otherwise, so they are the routes' own answers.
        const miss = await t.get('/nope/nope', { headers: { 'x-forwarded-for': nextAddress() } });
        assert.strictEqual(miss.status, 404);
        assert.ok(String(miss.headers.get('content-type') || '').includes('text/html'));
        assert.ok(String(miss.text).includes('There is nothing at this address'));
    });

    await check('the crawl asks every route of the inventory', async () => {
        const paths = getPaths(t.app, values, { query: QUERY, extra: [...INVENTORY, ...PROBES] });
        for (const p of INVENTORY) {
            assert.ok(paths.some((x) => x === p || x.startsWith(p + '?')), `${p} is in the crawl`);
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

    await check('every GET route, page and probe, as four people: no sentinel', async () => {
        const paths = getPaths(t.app, values, { query: QUERY, extra: [...INVENTORY, ...PROBES] });
        // The negotiation the walker cannot see: the same page, asked as Markdown. The crawl takes
        // the headers a path really needs, so this row is asked the way a browser asks it.
        const r = await crawl(t, paths, people, () => SECRETS);
        const matrix = paths.length * Object.keys(people).length;
        assert.equal(r.asked, matrix, "every path was asked as every person (" + r.asked + " of " + matrix + ")");
        assert.equal(r.answered, matrix, "every request got a response (" + r.answered + " of " + matrix + ")");
        assert.deepStrictEqual(r.missed, [], "every request reached the app and its answer could be read: " + r.missed.join(", "));
        process.stdout.write("  " + matrix + " requests: " + paths.length + " paths as " + Object.keys(people).length + " people\n");
        console.log(`    (${paths.length} paths × 4 people; answers ${JSON.stringify(r.statuses)})`);
        assert.ok(r.answered >= paths.length * 3);
        assert.deepStrictEqual(r.found, []);
    });

    await check('the Share write rows reach the share route, not the guard in front of it', async () => {
        // The shared SDK's share router refuses a cookie write that carries no same-site marker
        // (403 `share.csrf`), so a write that stopped there never reached the route's own answer.
        // Each share write is asked on its own here: the answer must be the route's own.
        for (const w of SHARE_WRITES) {
            const r = await t.get(w.path, {
                method: w.method.toUpperCase(), as: author, body: BROKEN,
                headers: { 'content-type': 'application/json', origin: t.ctx.config.baseUrl, 'sec-fetch-site': 'same-origin', 'x-forwarded-for': nextAddress() },
            });
            assert.ok(!(r.status === 403 && String(r.text).includes('share.csrf')), `${w.method} ${w.path} stopped at the CSRF guard (${r.status})`);
            assert.ok(String(r.text).includes('"code":"share.'), `${w.method} ${w.path} answered with the share route's own code (${r.status} ${String(r.text).slice(0, 80)})`);
        }
    });

    await check('the negotiation the walker cannot see: the same page, asked as Markdown', async () => {
        // The Markdown twin of a page is asked with the header a browser sends (`Accept: text/markdown`),
        // which is not a path the walker can find. The crawl takes the headers a path really needs.
        const paths = [`/@author/${post.slug}`, '/@author', '/'];
        const r = await crawl(t, paths, { anonymous: null, author }, () => SECRETS, { headers: { accept: 'text/markdown' } });
        assert.equal(r.asked, paths.length * 2, 'every path was asked as every person (' + r.asked + ')');
        assert.equal(r.answered, paths.length * 2, 'every request got an answer (' + r.answered + ')');
        assert.deepStrictEqual(r.missed, [], 'every request reached the app: ' + r.missed.join(', '));
        assert.deepStrictEqual(r.found, [], 'no sentinel in the Markdown answers');
    });

    await check('every write route, broken and well-formed, anonymous and as the author: no sentinel in the answer', async () => {
        const writePeople = { anonymous: null, author };
        const bodies = ['{"broken": ', JSON.stringify({ title: 'x', body: LONG, visibility: 'public', expected_revision: 1, media_id: 'med_x', comment: 'hi' })];
        const results = [];
        // The write carries the app's own Origin: without it the request is not the one a browser makes.
        for (const body of bodies) {
            results.push(await crawlWrites(t, t.app, writeValues, writePeople, SECRETS,
                { body, origin: t.ctx.config.baseUrl, extra: SHARE_WRITES }));
        }
        // The matrix is counted, not assumed: every write route and path of the app was asked, as every
        // person, with every body, each request with its own address, and each one must have reached the app.
        const writePairs = [];
        for (const route of listRoutes(t.app)) {
            for (const method of route.methods.filter((m) => ["post", "put", "patch", "delete"].includes(m))) {
                for (const p of expand(route.path, writeValues)) writePairs.push(method + " " + p);
            }
        }
        for (const w of SHARE_WRITES) writePairs.push(w.method + " " + w.path);
        const expected = writePairs.length * bodies.length * Object.keys(writePeople).length;
        const asked = results.reduce((n, x) => n + x.asked, 0);
        const answered = results.reduce((n, x) => n + x.answered, 0);
        assert.equal(asked, expected, "every write route and path was asked as every person, with every body (" + asked + " of " + expected + ")");
        assert.equal(answered, expected, "every write request got a response (" + answered + " of " + expected + ")");
        for (const x of results) assert.deepStrictEqual(x.missed, [], "every write request reached the app and its answer could be read: " + x.missed.join(", "));
        process.stdout.write("  " + asked + " write requests: " + writePairs.length + " write routes and paths as " + Object.keys(writePeople).length + " people and " + bodies.length + " bodies\n");
        assert.deepStrictEqual(results.flatMap((x) => x.found), []);
    });

    await check('the events outbox carries no sentinel', async () => {
        const text = JSON.stringify(await t.events());
        for (const [k, v] of Object.entries(SECRETS)) assert.ok(!text.includes(v), `outbox carries ${k}`);
    });

    await t.close();
    done();
})().catch((e) => { console.error(e); process.exit(1); });
