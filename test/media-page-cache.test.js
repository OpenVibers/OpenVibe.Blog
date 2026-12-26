'use strict';
// 30 distinct published pictures, repeatedly read via the real list read model and worker;
// the only Media requests reach the test's local fake. Detach must also remove the list art.
const assert = require('node:assert/strict');
const { boot } = require('./helpers/boot');
const MINUTE = 60_000, HOUR = 60 * MINUTE;
const id = i => `med_${String(i).padStart(26, '0')}`;
const LONG = Array.from({ length: 100 }, (_, i) => `word${i}`).join(' ');
(async () => {
    const t = await boot({ env: { BLOG_LIMITS_MINUTE: '1000', BLOG_LIMITS_HOUR: '10000' } });
    try {
        const writer = t.network.addUser('picturewriter');
        const b = await t.get('/api/v1/blogs', { as: writer, json: {} });
        assert.ok(b.status < 300, b.text);
        const ids = Array.from({ length: 30 }, (_, i) => id(i));
        const posts = [];
        for (let i = 0; i < ids.length; i++) {
            const mediaId = ids[i];
            t.media.objects.set(mediaId, { visibility: 'public', lifecycle_status: 'ready', public_url: `https://openvibe.media/o/${mediaId}` });
            const made = await t.get('/api/v1/blogs/picturewriter/posts', { as: writer, json: { title: `Picture ${i}`, body: `:::figure{src="${mediaId}" alt="Fixture picture"}\n:::\n\n${LONG}` } });
            assert.equal(made.status, 201, made.text);
            const p = made.json().post;
            const published = await t.get(`/api/v1/posts/${p.id}/publish`, { as: writer, json: {} });
            assert.ok(published.status < 300, published.text);
            posts.push(p);
        }
        const rows = (await t.ctx.posts.listPublished({ blogId: posts[0].blog_id, limit: 30 })).posts.filter(p => posts.some(x => x.id === p.id));
        assert.equal(rows.length, 30);
        for (let view = 0; view < 10; view++) {
            await t.ctx.worker.verifyMedia();
            const items = await t.ctx.reading.listItems(rows);
            assert.equal(items.length, 30);
            assert.equal(new Set(items.map(i => i.art?.mediaId)).size, 30);
            assert.ok(items.every(i => ids.includes(i.art?.mediaId)), 'all list pictures remain');
            const feed = await t.get('/api/v1/feed/public?limit=30');
            assert.equal(feed.status, 200);
            const pictures = feed.json().items.map(i => i.picture);
            assert.equal(pictures.length, 30);
            assert.equal(new Set(pictures).size, 30);
            assert.ok(ids.every(mediaId => pictures.includes(`https://openvibe.media/o/${mediaId}`)));
            t.clock.advance(MINUTE);
        }
        assert.equal(t.media.asked.length, 30, 'ten reads and verification rounds ask each object just once');
        const before = await t.ctx.store.attachments.list(posts[0].id);
        t.clock.advance(HOUR);
        t.media.objects.set(ids[0], { status: 429, retryAfter: 60 });
        const checked = await t.ctx.worker.verifyMedia();
        const decision = checked.flatMap(p => p.results).find(r => r.mediaId === ids[0]);
        assert.equal(decision?.outcome, 'check_failed');
        assert.deepEqual(await t.ctx.store.attachments.list(posts[0].id), before, 'a 429 neither breaks the picture nor renews its verified time');
        assert.ok((await t.ctx.reading.listItems(rows)).some(i => i.art?.mediaId === ids[0]));
        const detached = await t.get(`/api/v1/posts/${posts[0].id}/attachments/${before[0].id}`, { as: writer, method: 'DELETE' });
        assert.equal(detached.status, 200, detached.text);
        assert.equal((await t.ctx.reading.listItems(rows)).find(i => i.post.id === posts[0].id).art, null, 'detached figure disappears from the list at once');
        const feedAfter = (await t.get('/api/v1/feed/public?limit=30')).json().items.find(i => i.id === posts[0].id);
        assert.ok(feedAfter && !feedAfter.picture, 'detached figure is not advertised in the feed');
        const page = await t.get(`/@picturewriter/${posts[0].slug}`);
        assert.equal(page.status, 200);
        assert.doesNotMatch(page.text, new RegExp(`<img[^>]+${ids[0]}`));
        await assert.rejects(() => t.ctx.media.resolve(ids[0]), /rate.limited/i, 'detach invalidated even the stale ready answer');
        t.clock.advance(MINUTE);
        t.media.objects.set(ids[0], 'deleted');
        assert.deepEqual(await t.ctx.media.resolve(ids[0]), { exists: false, reason: 'deleted' });
        // Attach/replace operations discard both old and new cached answers immediately.
        const cover = id(500), newer = id(501);
        assert.deepEqual(await t.ctx.media.resolve(cover), { exists: false, reason: 'not_found' });
        t.media.objects.set(cover, { visibility: 'public', lifecycle_status: 'ready', public_url: `https://openvibe.media/o/${cover}` });
        const owner = { kind: 'user', subject: writer.subject };
        const p = await t.ctx.posts.get(posts[1].id);
        await t.ctx.posts.attach(owner, p, { mediaId: cover, role: 'cover' });
        assert.deepEqual(await t.ctx.media.resolve(cover), { exists: true }, 'attachment of an uploaded object invalidates the old negative');
        t.media.objects.set(cover, 'deleted');
        t.media.objects.set(newer, { visibility: 'public', lifecycle_status: 'ready', public_url: `https://openvibe.media/o/${newer}` });
        await t.ctx.posts.attach(owner, p, { mediaId: newer, role: 'cover' }, { coverMode: 'replace' });
        assert.deepEqual(await t.ctx.media.resolve(cover), { exists: false, reason: 'deleted' }, 'replacement forgets the old cover');
        const card = (await t.ctx.reading.listItems(rows)).find(i => i.post.id === p.id);
        assert.equal(card.art.mediaId, newer);
        const feedCover = (await t.get('/api/v1/feed/public?limit=30')).json().items.find(i => i.id === p.id);
        assert.equal(feedCover.picture, `https://openvibe.media/o/${newer}`);
        console.log('media page cache: 30 posts × 10 reads, 30 lookups; rate-limit and detach preserve truthful cards');
    } finally { await t.close(); }
})().catch(err => { console.error(err); process.exit(1); });
