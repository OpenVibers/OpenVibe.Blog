'use strict';
/**
 * A post's Share sheet answers only the people who may still edit it on its blog (12-24). An author keeps the sheet of
 * their own posts while they are a member; once the blog's owner removes them, the sheet of the drafts and posts they
 * wrote there is closed to them for every method, so who reads the blog's posts stays the blog's people's choice: a
 * draft stays Only me and a post that left Everyone stays out of the feed.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

(async () => {
    const t = await boot({ env: { BLOG_WORKER: 'off' } });
    const carol = t.network.addUser('carol');
    const sam = t.network.addUser('sam');
    const rita = t.network.addUser('rita');
    await t.get('/api/v1/blogs', { as: carol, json: {} });
    const add = await t.get(`/api/v1/blogs/carol/members/${sam.subject}`, { as: carol, method: 'PUT', json: { role: 'author' } });
    assert.strictEqual(add.status, 200, add.text);

    const share = (id, opts = {}) => t.get(`/api/v1/post/${id}/share`, { headers: { 'x-requested-with': 'ov-share' }, ...opts });
    const row = async (id) => await t.ctx.store.db.prepare('SELECT * FROM shares WHERE service = ? AND kind = ? AND resource_id = ?').get('blog', 'post', id);
    const make = async (title, input = {}) => {
        const r = await t.get('/api/v1/blogs/carol/posts', { as: sam, json: { title, body: `PRIVATE-WORDS ${title}. ${Array.from({ length: 100 }, (_, i) => `w${i}`).join(' ')}`, ...input } });
        assert.strictEqual(r.status, 201, r.text);
        return r.json().post;
    };

    let draft, published;
    await check('an author who is a member keeps the sheet of their own posts', async () => {
        draft = await make('Draft one');
        published = await make('Published one', { visibility: 'public' });
        const pub = await t.get(`/api/v1/posts/${published.id}/publish`, { as: sam, json: {} });
        assert.ok(pub.status < 300, pub.text);
        assert.strictEqual((await share(draft.id, { as: sam })).status, 200);
        const narrow = await share(published.id, { as: sam, method: 'PUT', json: { audience: 'private' } });
        assert.strictEqual(narrow.status, 200, narrow.text);
        assert.strictEqual((await row(published.id)).audience, 'private');
    });

    await check('once removed, the sheet of what they wrote on the blog is closed to them', async () => {
        const gone = await t.get(`/api/v1/blogs/carol/members/${sam.subject}`, { as: carol, method: 'DELETE' });
        assert.strictEqual(gone.status, 200, gone.text);
        for (const id of [draft.id, published.id]) {
            assert.strictEqual((await share(id, { as: sam })).status, 404, 'no sheet to read');
            for (const audience of ['public', 'link']) {
                const put = await share(id, { as: sam, method: 'PUT', json: { audience } });
                assert.strictEqual(put.status, 404, put.text);
            }
            // The real route is /api/v1/post/:id/share/transfer (server/app.js).
            const give = await t.get(`/api/v1/post/${id}/share/transfer`, { as: sam, method: 'POST', headers: { 'x-requested-with': 'ov-share' }, json: { to: 'rita' } });
            assert.strictEqual(give.status, 404, give.text);
            assert.strictEqual(give.json().code, 'share.not_found', 'the guard refused it, not a missing route');
            assert.strictEqual((await t.ctx.store.db.prepare('SELECT COUNT(*) AS n FROM share_transfers WHERE resource_id = ?').get(id)).n * 1, 0, 'no transfer was offered');
            assert.strictEqual((await row(id)).audience, 'private', 'the audience did not move');
        }
        assert.strictEqual((await t.ctx.store.db.prepare('SELECT state FROM blog_posts WHERE id = ?').get(draft.id)).state, 'draft');
        assert.strictEqual((await t.get(`/@carol/${draft.slug}`)).status, 404, 'the draft is not readable by address');
        assert.strictEqual((await t.get(`/@carol/${published.slug}`)).status, 404, 'the post stays out of Everyone');
        assert.doesNotMatch((await t.get('/@carol/feed.xml')).text, /Published one/);
    });

    await check('the same author added back has their sheet again', async () => {
        await t.get(`/api/v1/blogs/carol/members/${sam.subject}`, { as: carol, method: 'PUT', json: { role: 'author' } });
        assert.strictEqual((await share(draft.id, { as: sam })).status, 200);
    });

    await done(t);
})();
