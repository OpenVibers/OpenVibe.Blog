'use strict';
/**
 * A post's Community thread is readable only while the post is published and public, on every path that changes
 * the post, not only the editor's and the API's own routes: the Share sheet (Only me, Specific people), a scheduled
 * unpublish run by the worker, and the removal an account's erasure makes (posts.remove). Making it public again
 * shows the thread again; two changes in a row end on the last one.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

const LONG = Array.from({ length: 100 }, (_, i) => `w${i}`).join(' ');
const MIN = 60 * 1000;

(async () => {
    const t = await boot();
    const ann = t.network.addUser('ann');
    await t.get('/api/v1/blogs', { as: ann, json: {} });
    const mk = async (title) => {
        const post = (await t.get('/api/v1/blogs/ann/posts', { as: ann, json: { title, body: `${title} ${LONG}` } })).json().post;
        assert.strictEqual((await t.get(`/api/v1/posts/${post.id}/publish`, { as: ann, json: {} })).status, 200);
        const fresh = (await t.get(`/api/v1/posts/${post.id}`, { as: ann })).json().post;
        assert.strictEqual((await t.get(new URL(fresh.url).pathname)).status, 200);   // the first view opens the thread
        return post;
    };
    const thread = (post) => [...t.community.threads.values()].find((th) => th.ref.id === post.id);
    // The thread call runs after the commit, without holding up the answer: give it up to two seconds.
    const settles = async (post, want) => {
        for (let i = 0; i < 40 && thread(post).visibility !== want; i++) await new Promise((r) => setTimeout(r, 50));
        assert.strictEqual(thread(post).visibility, want);
    };
    const share = (post, body) => t.get(`/api/v1/post/${post.id}/share`, { as: ann, method: 'PUT', headers: { 'x-requested-with': 'ov-share' }, json: body });

    try {
        await check('the Share sheet making a public post Only me hides its thread; Everyone shows it again', async () => {
            const p = await mk('Shared then private');
            assert.strictEqual(thread(p).visibility, 'public');
            const r = await share(p, { audience: 'private' });
            assert.strictEqual(r.status, 200, r.text);
            await settles(p, 'hidden');
            assert.strictEqual((await share(p, { audience: 'public' })).status, 200);
            await settles(p, 'public');
        });

        await check('the Share sheet moving a public post to Specific people hides its thread', async () => {
            const p = await mk('Shared with a few');
            const bob = t.network.addUser('bob');
            const r = await share(p, { audience: 'people', members: [{ subject: { type: 'user', id: bob.subject }, role: 'viewer' }] });
            assert.strictEqual(r.status, 200, r.text);
            await settles(p, 'hidden');
        });

        await check('a scheduled unpublish run by the worker hides the thread', async () => {
            const p = await mk('Taken down on time');
            const s = await t.get(`/api/v1/posts/${p.id}/schedule`, { as: ann, json: { action: 'unpublish', at: new Date(t.clock.now() + 10 * MIN).toISOString() } });
            assert.strictEqual(s.status, 201, s.text);
            t.clock.advance(11 * MIN);
            const ran = await t.ctx.worker.scheduleTick();
            assert.strictEqual(ran.done.length, 1, JSON.stringify(ran));
            assert.strictEqual((await t.ctx.posts.get(p.id)).state, 'unpublished');
            await settles(p, 'hidden');
        });

        await check('a post removed the way an account erasure removes it hides the thread', async () => {
            const p = await mk('Removed with the account');
            await t.ctx.posts.remove({ kind: 'user', subject: ann.subject, staff: false }, await t.ctx.posts.get(p.id));
            assert.strictEqual((await t.ctx.posts.get(p.id)).state, 'deleted');
            await settles(p, 'hidden');
        });

        await check('two changes in a row end on the last: private then public again leaves the thread shown', async () => {
            const p = await mk('Back and forth');
            assert.strictEqual((await share(p, { audience: 'private' })).status, 200);
            assert.strictEqual((await share(p, { audience: 'public' })).status, 200);
            await new Promise((r) => setTimeout(r, 300));
            assert.strictEqual(thread(p).visibility, 'public');
        });
    } finally {
        await t.close();
        done();
    }
})().catch((e) => { console.error(e); process.exit(1); });
