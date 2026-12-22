'use strict';
/**
 * Publication receipts (plan card 34, SRC-04). Each publish records what readers actually got: the URL, the audience,
 * whether the published event went out public or internal, who published it and the cover at that moment. A repeated
 * publish answers with the exact same receipt and records nothing new; an unlisted post is never called public; a
 * scheduled publish is receipted when it becomes due; a refused publish leaves no receipt. No real posts are made.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

const LONG = Array.from({ length: 100 }, (_, i) => `w${i}`).join(' ');
const MIN = 60 * 1000;
const COVER = 'med_01J8ZQ4X3M00000000000000RC';

(async () => {
    const t = await boot();
    const ann = t.network.addUser('ann');
    const bob = t.network.addUser('bob');
    await t.get('/api/v1/blogs', { as: ann, json: {} });
    const mk = async (title, extra = {}) => (await t.get('/api/v1/blogs/ann/posts', { as: ann, json: { title, body: LONG, ...extra } })).json().post;
    const publish = (id, as = ann, json = {}) => t.get(`/api/v1/posts/${id}/publish`, { as, json });
    const receipts = async (id, as = ann) => t.get(`/api/v1/posts/${id}/receipts`, { as });
    let pub;
    let first;

    await check('a public article: the receipt names its URL, the public event and the person who published it', async () => {
        pub = await mk('Receipt public');
        const r = await publish(pub.id);
        assert.strictEqual(r.status, 200, r.text);
        first = r.json().receipt;
        const [event] = (await t.events('blog.post.published')).filter((e) => e.subject.id === pub.id);
        assert.ok(event, 'the published event');
        assert.strictEqual(event.visibility, 'public');
        assert.deepStrictEqual(first, {
            post_id: pub.id, revision: 1, url: `${t.ctx.config.baseUrl}/@ann/receipt-public`, visibility: 'public', public: true,
            event: { id: event.event_id, visibility: 'public' }, published_by: { kind: 'person', id: ann.subject },
            cover: null, published_at: first.published_at,
        });
        assert.ok(Date.parse(first.published_at) > 0);
    });

    await check('publishing the same revision again changes nothing and repeats the exact receipt', async () => {
        const again = await publish(pub.id);
        assert.strictEqual(again.status, 200, again.text);
        assert.strictEqual(again.json().changed, false);
        assert.deepStrictEqual(again.json().receipt, first);
        assert.deepStrictEqual((await receipts(pub.id)).json().receipts, [first], 'one receipt, not two');
        assert.strictEqual((await t.events('blog.post.published')).filter((e) => e.subject.id === pub.id).length, 1);
    });

    await check('updated article art: a new revision published with a new cover gets its own receipt', async () => {
        t.media.objects.set(COVER, 'ready');
        const at = await t.get(`/api/v1/posts/${pub.id}/attachments`, { as: ann, json: { media_id: COVER, role: 'cover', alt: 'Cover art' } });
        assert.ok(at.status < 300, at.text);
        const ed = await t.get(`/api/v1/posts/${pub.id}`, { as: ann, method: 'PATCH', json: { expected_revision: 1, body: `${LONG} more` } });
        assert.strictEqual(ed.status, 200, ed.text);
        const r = await publish(pub.id, ann, { revision: 2 });
        assert.strictEqual(r.status, 200, r.text);
        const second = r.json().receipt;
        assert.strictEqual(second.revision, 2);
        assert.strictEqual(second.cover, COVER);
        assert.strictEqual(second.public, true);
        const list = (await receipts(pub.id)).json().receipts;
        assert.deepStrictEqual(list.map((x) => [x.revision, x.cover]), [[2, COVER], [1, null]], 'newest first; the first keeps its own art');
    });

    await check('an unlisted article is published but never receipted as public', async () => {
        const p = await mk('Receipt unlisted', { visibility: 'unlisted' });
        const r = await publish(p.id);
        assert.strictEqual(r.status, 200, r.text);
        const rc = r.json().receipt;
        assert.strictEqual(rc.visibility, 'unlisted');
        assert.strictEqual(rc.public, false);
        assert.strictEqual(rc.event.visibility, 'internal');
    });

    await check('a scheduled publish is receipted by the scheduler when it becomes due, and not before', async () => {
        const p = await mk('Receipt scheduled');
        const s = await t.get(`/api/v1/posts/${p.id}/schedule`, { as: ann, json: { at: new Date(t.clock.now() + 10 * MIN).toISOString() } });
        assert.strictEqual(s.status, 201, s.text);
        assert.deepStrictEqual((await receipts(p.id)).json().receipts, [], 'nothing while it waits');
        t.clock.advance(11 * MIN);
        assert.strictEqual((await t.ctx.worker.scheduleTick()).done.length, 1);
        const [rc] = (await receipts(p.id)).json().receipts;
        assert.strictEqual(rc.public, true);
        assert.deepStrictEqual(rc.published_by, { kind: 'service', id: 'blog' });
        assert.deepStrictEqual(await t.ctx.posts.receipt(await t.ctx.posts.get(p.id)), rc);
    });

    await check('a refused publish leaves no receipt, and only the post\'s writers can read them', async () => {
        const p = await mk('Receipt refused');
        assert.strictEqual((await publish(p.id, bob)).status, 403);
        assert.deepStrictEqual((await receipts(p.id)).json().receipts, []);
        assert.strictEqual((await t.get(`/@ann/receipt-refused`)).status, 404, 'still not public');
        assert.strictEqual((await receipts(pub.id, bob)).status, 404);
        assert.strictEqual((await t.get(`/api/v1/posts/${pub.id}/receipts`)).status, 404);
    });

    await check('an unpublished article has no current receipt; its history stays', async () => {
        const u = await t.get(`/api/v1/posts/${pub.id}/unpublish`, { as: ann, json: {} });
        assert.strictEqual(u.status, 200, u.text);
        assert.strictEqual(await t.ctx.posts.receipt(await t.ctx.posts.get(pub.id)), null);
        assert.strictEqual((await receipts(pub.id)).json().receipts.length, 2);
    });

    done();
})();
