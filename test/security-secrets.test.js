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
const { crawlWrites, getPaths, crawl, listRoutes, expand, leaks, nextAddress } = require('./security-crawl');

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
    const writeValues = (name) => (name === 'handle' ? ['author'] : name === 'slug' ? [post.slug] : name === 'subject' ? [reader.subject] : name === 'aid' ? ['att_x'] : [post.id]);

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
    const TWINS = ['/index.md', '/@author.md', `/@author/${post.slug}.md`, '/?format=markdown', '/@author?format=markdown'];
    const SHORT = ['/zzshort'];
    const INVENTORY = [...SHARE_READS, ...DISCOVERY, ...TWINS, ...SHORT];
    const PROBES = ['/api/health', '/api/ready', '/api/nope', '/nope/nope', '/.env', '/api/%', '/callback?code=forged&state=forged', '/login?next=/', '/changelog', '/me'];

    await check('the routes the walker cannot see are served by the app and were asked', async () => {
        for (const p of INVENTORY) {
            const r = await t.get(p, { headers: { 'x-forwarded-for': nextAddress() } });
            assert.ok(!String(r.text || '').includes('There is nothing at this address'),
                `${p} is served by a route, not by the page for an address that does not exist (status ${r.status})`);
        }
        const paths = getPaths(t.app, values, { query: QUERY, extra: [...INVENTORY, ...PROBES] });
        for (const p of INVENTORY) {
            assert.ok(paths.some((x) => x === p || x.startsWith(p + '?')), `${p} is in the crawl`);
        }
    });

    await check('every GET route, page and probe, as four people: no sentinel', async () => {
        const paths = getPaths(t.app, values, { query: QUERY, extra: [...INVENTORY, ...PROBES] });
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
