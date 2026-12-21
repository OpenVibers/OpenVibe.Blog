'use strict';

const assert = require('node:assert/strict');
const { boot, check, done } = require('./helpers/boot');
const feed = require('openvibe-shared/feed-source');
const ORIGIN = 'https://openvibe.blog';
const probe = feed.normaliseItem({ id: 'probe', type: 'post', kind: 'update', title: 'Probe', url: ORIGIN + '/probe',
    at: '2026-09-22T12:00:00.000Z', topics: ['probe'] }, { origin: ORIGIN });
const topicsOnWire = Array.isArray(probe.topics);

// Exercise the mounted endpoint even while the released Shared pin still discards optional topics.
// Observe its producer input; use Shared's real mount/response, never a replacement serializer.
const createFeedSource = feed.createFeedSource;
let sourceItems = [];
feed.createFeedSource = function (options) {
    return createFeedSource({ ...options, list: async (page) => (sourceItems = await options.list(page)) });
};

const BODY = 'A public note with a few words explaining the change.';
const MIN = 60_000;

(async () => {
    const t = await boot();
    const writer = t.network.addUser('topicwriter', { display_name: 'Topic Writer' });
    const asWriter = async (url, method, json, status) => {
        const r = await t.get(url, { as: writer, method, json });
        assert.equal(r.status, status, r.text);
        return r.json();
    };
    const make = (title, fields = {}) => asWriter('/api/v1/blogs/topicwriter/posts', 'POST', { title, body: BODY, ...fields }, 201).then((r) => r.post);
    const publish = (post) => asWriter(`/api/v1/posts/${post.id}/publish`, 'POST', {}, 200);
    const get = (headers) => t.get(feed.FEED_PATH, { headers });
    const producer = (id) => sourceItems.find((item) => item.id === id);
    const wire = (res, id) => res.json().items.find((item) => item.id === id);
    function assertTopics(res, post, slugs) {
        const values = producer(post.id).topics;
        assert.deepEqual(Array.isArray(values) ? [...values].sort() : values, [...slugs].sort());
        assert.deepEqual(producer(post.id).actor, { subject: writer.subject, name: writer.display_name });
        assert.deepEqual(wire(res, post.id).actor, { subject: writer.subject, name: writer.display_name });
        const wireValues = wire(res, post.id).topics;
        if (topicsOnWire) assert.deepEqual([...wireValues].sort(), [...slugs].sort());
        else assert.equal(wireValues, undefined);
    }

    try {
        await asWriter('/api/v1/blogs', 'POST', {}, 201);
        const manual = await make('Manual topic', { tags: ['Live Tools', 'Camera Notes'], categories: ['Editorial'] });
        const scheduled = await make('Scheduled topic', { tags: ['Device History'] });
        const draft = await make('Draft only taxonomy', { tags: ['Draft marker'] });
        const unlisted = await make('Unlisted taxonomy', { visibility: 'unlisted', tags: ['Unlisted marker'] });
        const privatePost = await make('Private taxonomy', { visibility: 'private', tags: ['Private marker'] });
        const members = await make('Member taxonomy', { visibility: 'members', tags: ['Member marker'] });
        const manyTags = await make('Twenty saved tags', { tags: Array.from({ length: 20 }, (_, i) => 'Topic ' + (10 + i)) });
        const noTags = await make('No tags', { categories: ['Announcements'] });
        await publish(manual);
        await publish(unlisted);
        await publish(privatePost);
        await publish(members);
        await publish(manyTags);
        await publish(noTags);
        await asWriter(`/api/v1/posts/${scheduled.id}/schedule`, 'POST', { at: new Date(t.clock.now() + 2 * MIN).toISOString() }, 201);

        let before;
        await check('mounted public feed maps saved tag slugs, not labels or categories; nonpublic taxonomy stays absent', async () => {
            before = await get();
            assert.equal(before.status, 200);
            assert.equal(before.headers.get('access-control-allow-origin'), '*');
            assert.match(before.headers.get('cache-control'), /max-age=60/);
            assertTopics(before, manual, ['camera-notes', 'live-tools']);
            assert.equal(producer(noTags.id).topics, undefined);
            assert.equal(wire(before, noTags.id).topics, undefined);
            for (const post of [scheduled, draft, unlisted, privatePost, members]) {
                assert.equal(producer(post.id), undefined);
                assert.equal(wire(before, post.id), undefined);
            }
        });

        await check('the released producer keeps saved slug order and the new Shared wire takes the first sixteen', async () => {
            const res = await get();
            const saved = producer(manyTags.id).topics;
            assert.equal(saved.length, 20);
            assert.equal(new Set(saved).size, 20);
            if (topicsOnWire) assert.deepEqual(wire(res, manyTags.id).topics, saved.slice(0, 16));
            else assert.equal(wire(res, manyTags.id).topics, undefined);
        });

        await check('scheduled publication uses saved author in feed without changing the service event actor', async () => {
            t.clock.advance(3 * MIN);
            const result = await t.ctx.worker.scheduleTick();
            assert.equal(result.done.length, 1);
            const res = await get({ 'If-None-Match': before.headers.get('etag') });
            assert.equal(res.status, 200);
            assertTopics(res, scheduled, ['device-history']);
            const event = (await t.events('blog.post.published')).find((e) => e.subject.id === scheduled.id);
            assert.deepEqual(event.actor, { type: 'service', id: 'blog' });
            assert.equal(wire(res, scheduled.id).url, ORIGIN + '/@topicwriter/scheduled-topic');
            const tag = res.headers.get('etag');
            assert.equal((await get({ 'If-None-Match': tag })).status, 304);
        });

        await check('topic-only edit preserves position and invalidates only serializers that can emit it', async () => {
            const prior = await get();
            const previous = wire(prior, manual.id);
            const order = prior.json().items.map((item) => item.id);
            const updated = await asWriter(`/api/v1/posts/${manual.id}`, 'PATCH', { tags: ['Updated Topic'] }, 200);
            assert.equal(updated.post.state, 'published');
            assert.equal((await get({ 'If-None-Match': prior.headers.get('etag') })).status, topicsOnWire ? 200 : 304);
            const res = await get();
            assertTopics(res, manual, ['updated-topic']);
            assert.equal(wire(res, manual.id).at, previous.at);
            assert.equal(wire(res, manual.id).title, previous.title);
            assert.deepEqual(res.json().items.map((item) => item.id), order);
            assert.equal((await get({ 'If-None-Match': res.headers.get('etag') })).status, 304);

            await asWriter(`/api/v1/posts/${manual.id}/unpublish`, 'POST', {}, 200);
            const withdrawn = await get({ 'If-None-Match': res.headers.get('etag') });
            assert.equal(withdrawn.status, 200);
            assert.equal(producer(manual.id), undefined);
            assert.equal(wire(withdrawn, manual.id), undefined);
        });
    } finally {
        await t.close();
    }
    done();
})().catch((err) => { console.error(err); process.exitCode = 1; });
