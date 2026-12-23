'use strict';
/**
 * A due scheduled publish checks the person who scheduled it (plan card 34, SRC-04): they must still be able to publish
 * that post on that blog when it is due, by their membership then. Removed, made a lesser role or the blog suspended:
 * the post never goes public, and after the job's retries it is a draft again with blog.schedule.failed. No published
 * event, no receipt, no Search document. A person who still may publish, and a job with no person on record, run as
 * before. No real posts are made.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

const LONG = Array.from({ length: 100 }, (_, i) => `w${i}`).join(' ');
const MIN = 60 * 1000;

(async () => {
    const t = await boot();
    const ann = t.network.addUser('ann');
    const cat = t.network.addUser('cat');
    const dan = t.network.addUser('dan');
    await t.get('/api/v1/blogs', { as: ann, json: {} });
    for (const u of [cat, dan]) assert.strictEqual((await t.get(`/api/v1/blogs/ann/members/${u.subject}`, { method: 'PUT', as: ann, json: { role: 'editor' } })).status, 200);
    const mk = async (title) => (await t.get('/api/v1/blogs/ann/posts', { as: ann, json: { title, body: LONG } })).json().post;
    const scheduleAt = (id, as, at) => t.get(`/api/v1/posts/${id}/schedule`, { as, json: { at: new Date(at).toISOString(), revision: 1 } });
    const failedFor = async (id) => (await t.events('blog.schedule.failed')).filter((e) => e.subject.id === id);
    const publishedFor = async (id) => (await t.events('blog.post.published')).filter((e) => e.subject.id === id);
    const nonPublic = async (id, path) => {
        assert.notStrictEqual((await t.ctx.posts.get(id)).state, 'published');
        assert.strictEqual((await t.get(path)).status, 404, 'not public');
        assert.deepStrictEqual(await publishedFor(id), [], 'no published event');
        assert.deepStrictEqual((await t.get(`/api/v1/posts/${id}/receipts`, { as: ann })).json().receipts, [], 'no receipt');
    };
    // Run the worker until the job has used its retries (3 attempts, 30 s and 2 min apart).
    const runOut = async () => { for (let i = 0; i < 4; i++) { await t.ctx.worker.scheduleTick(); t.clock.advance(5 * MIN); } };

    await check('an editor removed from the blog before the time: the post stays non-public, then blog.schedule.failed and a draft', async () => {
        const p = await mk('Removed editor');
        const s = await scheduleAt(p.id, cat, t.clock.now() + 10 * MIN);
        assert.strictEqual(s.status, 201, s.text);
        assert.strictEqual((await t.get(`/api/v1/blogs/ann/members/${cat.subject}`, { method: 'DELETE', as: ann })).status, 200);
        t.clock.advance(11 * MIN);
        const first = await t.ctx.worker.scheduleTick();
        assert.strictEqual(first.done.length, 0, JSON.stringify(first));
        assert.strictEqual(first.retried.length, 1);
        assert.strictEqual((await t.ctx.posts.get(p.id)).state, 'scheduled', 'still waiting, not public');
        await nonPublic(p.id, '/@ann/removed-editor');
        t.clock.advance(MIN);
        await runOut();
        const [failed] = await failedFor(p.id);
        assert.ok(failed, 'blog.schedule.failed');
        assert.strictEqual(failed.visibility, 'internal');
        assert.deepStrictEqual([failed.payload.job_id, failed.payload.action, failed.payload.attempts], [s.json().job.id, 'publish', 3]);
        assert.match(failed.payload.error, /can no longer publish/);
        assert.ok(!JSON.stringify(failed).includes(cat.subject), 'the event does not name the person');
        assert.strictEqual((await t.ctx.posts.get(p.id)).state, 'draft');
        await nonPublic(p.id, '/@ann/removed-editor');
        assert.doesNotMatch((await t.get('/@ann/feed.xml')).text, /Removed editor/);
        assert.strictEqual((await t.events('blog.index_document.upserted')).filter((e) => e.subject && e.subject.id === p.id).length, 0, 'no Search document');
    });

    await check('an editor made an author: another person\'s post no longer publishes on their schedule', async () => {
        const p = await mk('Demoted editor');
        assert.strictEqual((await scheduleAt(p.id, dan, t.clock.now() + 10 * MIN)).status, 201);
        assert.strictEqual((await t.get(`/api/v1/blogs/ann/members/${dan.subject}`, { method: 'PUT', as: ann, json: { role: 'author' } })).status, 200);
        t.clock.advance(11 * MIN);
        await runOut();
        assert.strictEqual((await failedFor(p.id)).length, 1);
        assert.strictEqual((await t.ctx.posts.get(p.id)).state, 'draft');
        await nonPublic(p.id, '/@ann/demoted-editor');
    });

    await check('the blog suspended before the time: even the owner\'s schedule stays non-public', async () => {
        const p = await mk('Suspended blog');
        assert.strictEqual((await scheduleAt(p.id, ann, t.clock.now() + 10 * MIN)).status, 201);
        const { db } = t.ctx.store;
        const blog = await t.ctx.blogs.byHandle('ann');
        await db.prepare("UPDATE blogs SET status = 'suspended' WHERE id = ?").run(blog.id);
        try {
            t.clock.advance(11 * MIN);
            await runOut();
            assert.strictEqual((await failedFor(p.id)).length, 1);
            assert.strictEqual((await t.ctx.posts.get(p.id)).state, 'draft');
            assert.deepStrictEqual(await publishedFor(p.id), []);
        } finally {
            await db.prepare("UPDATE blogs SET status = 'active' WHERE id = ?").run(blog.id);
        }
    });

    await check('a person who may still publish, and a job with no person on record, publish when due', async () => {
        const kept = await mk('Kept owner');
        assert.strictEqual((await scheduleAt(kept.id, ann, t.clock.now() + 10 * MIN)).status, 201);
        const none = await mk('No person on record');
        await t.ctx.store.scheduler.schedule({ entityId: none.id, action: 'publish', runAt: t.clock.now() + 10 * MIN, revision: 1 });
        t.clock.advance(11 * MIN);
        const s = await t.ctx.worker.scheduleTick();
        assert.strictEqual(s.done.length, 2, JSON.stringify(s));
        for (const [p, path] of [[kept, '/@ann/kept-owner'], [none, '/@ann/no-person-on-record']]) {
            assert.strictEqual((await t.ctx.posts.get(p.id)).state, 'published');
            assert.strictEqual((await t.get(path)).status, 200);
            assert.deepStrictEqual(await failedFor(p.id), []);
        }
    });

    await t.close();
    done();
})();
