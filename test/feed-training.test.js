'use strict';
/**
 * The one feed (/api/v1/feed/public, openvibe-shared/feed-source) and "Use my public posts for AI training":
 * a post whose person said no reaches Network marked train: false on its own item, its neighbours as before and
 * none left out, and the answer still says noai, noimageai while such a post is in it. Network's feed reader
 * reads no X-Robots-Tag, so the header alone never told it which post said no; the shared normaliser drops
 * per-item fields today, so (like feed-topics.test.js) the producer input is observed through Shared's real
 * mount, and the wire item is asserted once the pinned Shared passes train through.
 */
const assert = require('node:assert/strict');
const { boot, check, done } = require('./helpers/boot');
const feed = require('openvibe-shared/feed-source');
const ORIGIN = 'https://openvibe.blog';
const probe = feed.normaliseItem({ id: 'probe', type: 'post', kind: 'update', title: 'Probe', url: ORIGIN + '/probe',
    at: '2026-09-22T12:00:00.000Z', train: false }, { origin: ORIGIN });
const trainOnWire = !!probe && probe.train === false;

// Exercise the mounted endpoint even while the released Shared pin still discards per-item train.
// Observe its producer input; use Shared's real mount/response, never a replacement serializer.
const createFeedSource = feed.createFeedSource;
let sourceItems = [];
feed.createFeedSource = function (options) {
    return createFeedSource({ ...options, list: async (page) => (sourceItems = await options.list(page)) });
};

const BODY = 'A public note with a few words explaining the change.';

(async () => {
    const t = await boot();
    const yesWriter = t.network.addUser('feedyes', { display_name: 'Feed Yes' });
    const noWriter = t.network.addUser('feedno', { display_name: 'Feed No' });
    const asWriter = async (user, url, method, json, status) => {
        const r = await t.get(url, { as: user, method, json });
        assert.equal(r.status, status, r.text);
        return r.json();
    };
    const publishPost = async (user, handle, title, body = BODY) => {
        const { post } = await asWriter(user, `/api/v1/blogs/${handle}/posts`, 'POST', { title, body }, 201);
        await asWriter(user, `/api/v1/posts/${post.id}/publish`, 'POST', {}, 200);
        return post;
    };
    const producer = (id) => sourceItems.find((item) => item.id === id);
    const wire = (res, id) => res.json().items.find((item) => item.id === id);
    const robots = (r) => String(r.headers.get('x-robots-tag') || '');

    try {
        await asWriter(yesWriter, '/api/v1/blogs', 'POST', {}, 201);
        await asWriter(noWriter, '/api/v1/blogs', 'POST', {}, 201);
        const yesPost = await publishPost(yesWriter, 'feedyes', 'Yes post');
        const noPost = await publishPost(noWriter, 'feedno', 'No post');
        t.network.aiTraining.set(noWriter.subject, false);

        await check('a no-training post is marked train: false in the one feed, its neighbour is not, and none is left out', async () => {
            const res = await t.get(feed.FEED_PATH);
            assert.equal(res.status, 200, res.text);
            // The header is unchanged while a marked post is in the answer (no worse than before).
            assert.match(robots(res), /noai/, robots(res));
            assert.match(robots(res), /noimageai/, robots(res));
            assert.strictEqual(producer(noPost.id).train, false, 'the no-training post carries train: false');
            assert.ok(!('train' in producer(yesPost.id)), 'a yes looks as before');
            assert.ok(wire(res, noPost.id), 'the no-training post is still in the feed');
            assert.ok(wire(res, yesPost.id), 'the yes post is in the feed');
            if (trainOnWire) {
                assert.strictEqual(wire(res, noPost.id).train, false, 'the wire item says no');
                assert.ok(!('train' in wire(res, yesPost.id)), 'the wire neighbour as before');
            }
        });

        await check('an answer holding only a yes post has no train mark and no noai header', async () => {
            // Make the yes post the newest, so limit=1 holds it alone.
            await t.ctx.store.db.query('UPDATE blog_posts SET published_at = (SELECT MAX(published_at) FROM blog_posts) + 1000 WHERE id = $1', [yesPost.id]);
            const res = await t.get(`${feed.FEED_PATH}?limit=1`);
            assert.equal(res.status, 200, res.text);
            assert.deepEqual(res.json().items.map((i) => i.id), [yesPost.id]);
            assert.ok(!('train' in producer(yesPost.id)), 'the producer item as before');
            assert.doesNotMatch(robots(res), /noai/, robots(res));
        });

        await check('feed-training::guest-revision-during-mark: the card served is the revision its mark is read from', async () => {
            // A yes author's post with a section credited to the no-training writer, made the newest so limit=1 holds it.
            const db = t.ctx.store.db;
            const guestBody = `${BODY}\n\n:::section{id="guest" by="${noWriter.subject}"}\n## A guest part\nWords by the guest.\n:::`;
            const guest = await publishPost(yesWriter, 'feedyes', 'Guest post', guestBody);
            const newest = () => db.query('UPDATE blog_posts SET published_at = (SELECT MAX(published_at) FROM blog_posts) + 1000 WHERE id = $1', [guest.id]);
            await newest();
            const feedOne = async () => {
                const res = await t.get(`${feed.FEED_PATH}?limit=1`);
                assert.equal(res.status, 200, res.text);
                assert.deepEqual(res.json().items.map((i) => i.id), [guest.id]);
                return res;
            };

            // No republish: revision 1 holds the guest's section, so it is marked.
            let res = await feedOne();
            assert.strictEqual(producer(guest.id).train, false, 'the guest section said no');
            assert.match(robots(res), /noai/, robots(res));

            // The same author publishes revision 2 without the guest section after listItems read revision 1, before mark.
            const { reading } = t.ctx;
            const listItems = reading.listItems;
            reading.listItems = async (...args) => {
                reading.listItems = listItems;
                const items = await listItems(...args);
                const [{ published_revision: rev }] = await db.many('SELECT published_revision FROM blog_posts WHERE id = $1', [guest.id]);
                await asWriter(yesWriter, `/api/v1/posts/${guest.id}`, 'PATCH', { expected_revision: rev, title: 'Guest post, alone', body: BODY }, 200);
                await asWriter(yesWriter, `/api/v1/posts/${guest.id}/publish`, 'POST', {}, 200);
                return items;
            };
            try {
                res = await feedOne();
            } finally {
                reading.listItems = listItems;
            }
            assert.equal(producer(guest.id).title, 'Guest post', 'the card is revision 1');
            assert.strictEqual(producer(guest.id).train, false, 'revision 1 served, its guest byline marks it');
            assert.match(robots(res), /noai/, robots(res));
            assert.match(robots(res), /noimageai/, robots(res));

            // A fresh read serves revision 2 alone: the author said yes and the guest's words are gone, so no mark.
            await newest();
            res = await feedOne();
            assert.equal(producer(guest.id).title, 'Guest post, alone', 'the card is revision 2');
            assert.ok(!('train' in producer(guest.id)), 'revision 2 alone is a yes');
            assert.doesNotMatch(robots(res), /noai/, robots(res));
        });
    } finally {
        await t.close();
    }
    done();
})().catch((err) => { console.error(err); process.exitCode = 1; });
