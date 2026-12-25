'use strict';
/**
 * ADR-033: deleting the account of a blog's founder who no longer runs it alone. Each founder starts a blog, adds
 * another member as owner, and is then demoted to editor, demoted to author, removed, or stays a co-owner. Deleting
 * the founder's account succeeds every time, and the blog stays open with the other owner's posts, the other owner
 * named as its owner (or no founder at all when that owner already has a blog of their own). A founder who is still
 * the only owner closes the blog (test/account-data.test.js).
 */
const assert = require('assert');
const http = require('http');
const { createNetworkSender } = require('openvibe-sdk/account-data');
const { signDeliveryHeaders } = require('openvibe-sdk/events');
const { boot, check, done } = require('./helpers/boot');

const SECRET = `whsec_${'fixture'.repeat(6)}`;
const LONG = Array.from({ length: 120 }, (_, i) => `word${i}`).join(' ');

async function startNetworkStub() {
    const calls = [];
    const server = http.createServer((req, res) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
            const json = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
            if (req.url === '/oauth/token') return json(200, { access_token: 'tok_blog', token_type: 'Bearer', expires_in: 300 });
            calls.push({ url: req.url, body: JSON.parse(Buffer.concat(chunks).toString() || 'null') });
            return json(201, {});
        });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    return { url: `http://127.0.0.1:${server.address().port}`, calls, close: () => new Promise((r) => server.close(r)) };
}

(async () => {
    const stub = await startNetworkStub();
    const t = await boot({ env: { BLOG_EVENTS_SECRET: SECRET }, accountSend: createNetworkSender({ networkInternalUrl: stub.url, clientId: 'blog', clientSecret: 'shh' }) });
    const db = t.ctx.store.db;
    let n = 0;
    const deleteAccount = async (user) => {
        n += 1;
        const tag = String(n).padStart(2, '0');
        const event = { event_id: `evt_01JZ0000000000000000000S${tag}`, event_type: 'network.account.deleted', source: 'network', version: 1,
            timestamp: new Date().toISOString(), payload: { deletion_id: `del_01JZ0000000000000000000S${tag}`, subject: user.subject } };
        const body = JSON.stringify({ event, seq: n });
        const res = await fetch(`${t.base}/internal/events`, { method: 'POST', body, headers: { 'Content-Type': 'application/json', ...signDeliveryHeaders(body, SECRET) } });
        const json = await res.json().catch(() => null);
        return { status: res.status, outcome: json && json.outcome, json, deletion: event.payload.deletion_id };
    };
    const post = async (user, handle, title) => {
        const r = await t.get(`/api/v1/blogs/${handle}/posts`, { as: user, json: { title, body: `${title}. ${LONG}` } });
        assert.strictEqual(r.status, 201, r.text);
        const p = r.json().post;
        assert.strictEqual((await t.get(`/api/v1/posts/${p.id}/publish`, { as: user, json: {} })).status, 200);
        return p;
    };
    const setRole = async (as, handle, subject, role) => {
        const r = await t.get(`/api/v1/blogs/${handle}/members/${subject}`, { method: 'PUT', as, json: { role } });
        assert.strictEqual(r.status, 200, r.text);
    };

    /** founder starts `handle`, adds `heir` as owner, both publish, then `after` changes the founder's place. */
    async function shared(handle, after, { heirHasBlog = false } = {}) {
        const founder = t.network.addUser(`${handle}f`, { display_name: `${handle} founder` });
        const heir = t.network.addUser(`${handle}h`, { display_name: `${handle} heir` });
        assert.strictEqual((await t.get('/api/v1/blogs', { as: founder, json: { handle } })).status, 201);
        if (heirHasBlog) assert.strictEqual((await t.get('/api/v1/blogs', { as: heir, json: { handle: `${handle}own` } })).status, 201);
        await setRole(founder, handle, heir.subject, 'owner');
        const founders = await post(founder, handle, `${handle} by the founder`);
        const heirs = [await post(heir, handle, `${handle} by the heir`), await post(heir, handle, `${handle} again by the heir`)];
        await after(founder, heir);
        return { founder, heir, founders, heirs };
    }
    async function assertStays(handle, { founder, heir, founders, heirs }, owner) {
        const r = await deleteAccount(founder);
        assert.deepStrictEqual([r.status, r.outcome], [200, 'erased'], JSON.stringify(r.json));
        const blog = await db.maybe('SELECT id, status, owner_subject, title FROM blogs WHERE handle = $1', [handle]);
        assert.deepStrictEqual([blog.status, blog.owner_subject, blog.title], ['active', owner === 'heir' ? heir.subject : null, `@${handle}`]);
        for (const p of heirs) assert.strictEqual(await db.value('SELECT state FROM blog_posts WHERE id = $1', [p.id]), 'published', 'the other owner\'s posts stay');
        const theirs = await db.maybe('SELECT state, author_subject FROM blog_posts WHERE id = $1', [founders.id]);
        assert.deepStrictEqual([theirs.state, theirs.author_subject], ['published', 'deleted'], 'the founder\'s post stays without their name');
        assert.strictEqual(await db.value('SELECT role FROM blog_memberships WHERE blog_id = $1 AND subject = $2', [blog.id, heir.subject]), 'owner');
        assert.strictEqual(Number(await db.value('SELECT count(*) FROM blog_memberships WHERE subject = $1', [founder.subject])), 0);
        assert.strictEqual(Number(await db.value('SELECT count(*) FROM blogs WHERE owner_subject = $1', [founder.subject])), 0, 'no blog names them');
        assert.strictEqual((await t.get(`/@${handle}/${heirs[0].slug}`)).status, 200, 'the blog is still served');
        const conf = stub.calls.filter((c) => c.url === `/internal/account-deletions/${r.deletion}/confirmations`);
        assert.strictEqual(conf.length, 1);
        assert.strictEqual(conf[0].body.erased.blog_posts || 0, 0, 'no post was removed');
    }

    try {
        await check('a founder demoted to editor: deleting them keeps the blog and the other owner\'s posts', async () => {
            const s = await shared('sharededit', (founder, heir) => setRole(heir, 'sharededit', founder.subject, 'editor'));
            await assertStays('sharededit', s, 'heir');
        });

        await check('a founder demoted to author: deleting them succeeds, the blog stays with the other owner', async () => {
            const s = await shared('sharedauthor', (founder, heir) => setRole(heir, 'sharedauthor', founder.subject, 'author'));
            await assertStays('sharedauthor', s, 'heir');
        });

        await check('a founder removed from the blog: deleting them succeeds, the blog stays with the other owner', async () => {
            const s = await shared('sharedgone', async (founder, heir) => {
                assert.strictEqual((await t.get(`/api/v1/blogs/sharedgone/members/${founder.subject}`, { method: 'DELETE', as: heir })).status, 200);
            });
            await assertStays('sharedgone', s, 'heir');
        });

        await check('a founder who still shares the blog: it stays open and goes to the other owner', async () => {
            const s = await shared('sharedboth', async () => {});
            await assertStays('sharedboth', s, 'heir');
        });

        await check('the other owner has a blog of their own: the shared blog stays open with no founder', async () => {
            const s = await shared('sharedtwo', (founder, heir) => setRole(heir, 'sharedtwo', founder.subject, 'editor'), { heirHasBlog: true });
            await assertStays('sharedtwo', s, null);
            assert.strictEqual(await db.value("SELECT status FROM blogs WHERE handle = 'sharedtwoown'"), 'active');
        });

        await check('a founder who is the only owner still closes the blog', async () => {
            const founder = t.network.addUser('soloowner', { display_name: 'Solo' });
            const helper = t.network.addUser('solohelper', { display_name: 'Helper' });
            assert.strictEqual((await t.get('/api/v1/blogs', { as: founder, json: { handle: 'solo' } })).status, 201);
            await setRole(founder, 'solo', helper.subject, 'editor');
            const mine = await post(founder, 'solo', 'Solo post');
            const r = await deleteAccount(founder);
            assert.deepStrictEqual([r.status, r.outcome], [200, 'erased'], JSON.stringify(r.json));
            const blog = await db.maybe("SELECT status, owner_subject, title FROM blogs WHERE handle = 'solo'");
            assert.deepStrictEqual([blog.status, blog.owner_subject, blog.title], ['suspended', null, 'Deleted blog']);
            assert.strictEqual(await db.value('SELECT state FROM blog_posts WHERE id = $1', [mine.id]), 'deleted');
        });
    } finally {
        await t.close();
        await stub.close();
    }
    done();
})();
