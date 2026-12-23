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

    // Two ticks: the first runs the job once; then the retries run out (or it is done).
    const dueAndRunOut = async () => { t.clock.advance(11 * MIN); await runOut(); };
    const editor = async (name) => {
        const u = t.network.addUser(name);
        assert.strictEqual((await t.get(`/api/v1/blogs/ann/members/${u.subject}`, { method: 'PUT', as: ann, json: { role: 'editor' } })).status, 200);
        return u;
    };

    await check('an editor removed and then their account erased: the post still never goes public', async () => {
        const eve = await editor('eve');
        const p = await mk('Removed then erased');
        assert.strictEqual((await scheduleAt(p.id, eve, t.clock.now() + 10 * MIN)).status, 201);
        assert.strictEqual((await t.get(`/api/v1/blogs/ann/members/${eve.subject}`, { method: 'DELETE', as: ann })).status, 200);
        await t.ctx.accountData.erase([eve.subject]);
        await dueAndRunOut();
        assert.strictEqual((await failedFor(p.id)).length, 1, 'blog.schedule.failed');
        assert.strictEqual((await t.ctx.posts.get(p.id)).state, 'draft');
        await nonPublic(p.id, '/@ann/removed-then-erased');
    });

    await check('an editor whose account is erased while their schedule is being made: that job never publishes either', async () => {
        const fred = await editor('fred');
        const p = await mk('Erased while scheduling');
        const real = t.ctx.store.scheduler.schedule;
        t.ctx.store.scheduler.schedule = async (...args) => { await t.ctx.accountData.erase([fred.subject]); return await real(...args); };
        let s;
        try { s = await scheduleAt(p.id, fred, t.clock.now() + 10 * MIN); } finally { t.ctx.store.scheduler.schedule = real; }
        assert.strictEqual(s.status, 201, s.text);
        await dueAndRunOut();
        assert.strictEqual((await failedFor(p.id)).length, 1);
        await nonPublic(p.id, '/@ann/erased-while-scheduling');
    });

    await check('the owner sets the same time again after removing the editor who set it: the post publishes, named after the owner', async () => {
        const gus = await editor('gus');
        const p = await mk('Owner sets it again');
        const at = t.clock.now() + 10 * MIN;
        const first = await scheduleAt(p.id, gus, at);
        assert.strictEqual(first.status, 201);
        assert.strictEqual((await t.get(`/api/v1/blogs/ann/members/${gus.subject}`, { method: 'DELETE', as: ann })).status, 200);
        const again = await scheduleAt(p.id, ann, at);
        assert.ok(again.status < 300, again.text);
        assert.strictEqual(again.json().post.state, 'scheduled');
        // A double click by the owner is still one job.
        const twice = await scheduleAt(p.id, ann, at);
        assert.deepStrictEqual([twice.json().job.id, twice.json().created], [again.json().job.id, false]);
        await dueAndRunOut();
        assert.strictEqual((await t.ctx.posts.get(p.id)).state, 'published');
        assert.deepStrictEqual(await failedFor(p.id), []);
        const receipts = (await t.get(`/api/v1/posts/${p.id}/receipts`, { as: ann })).json().receipts;
        assert.deepStrictEqual(receipts.map((r) => r.published_by), [{ kind: 'person', id: ann.subject }]);
    });

    await check('a repeat by someone who may not publish now never takes over a job that still runs', async () => {
        const hal = await editor('hal');
        const p = await mk('Repeat keeps the maker');
        const at = t.clock.now() + 10 * MIN;
        const first = await scheduleAt(p.id, ann, at);
        assert.strictEqual(first.status, 201);
        const again = await scheduleAt(p.id, hal, at);
        assert.deepStrictEqual([again.json().job.id, again.json().created], [first.json().job.id, false]);
        await dueAndRunOut();
        const receipts = (await t.get(`/api/v1/posts/${p.id}/receipts`, { as: ann })).json().receipts;
        assert.deepStrictEqual(receipts.map((r) => r.published_by), [{ kind: 'person', id: ann.subject }]);
    });

    await check('a Network admin with no membership cannot schedule a publish on the official blog that would fail when due', async () => {
        const admin = t.network.addUser('admin', { role: 'admin' });
        const r = await t.get('/api/v1/blogs/openvibe/posts', { as: t.official, json: { title: 'Official schedule', body: LONG } });
        assert.strictEqual(r.status, 201, r.text);
        const p = r.json().post;
        const s = await scheduleAt(p.id, admin, t.clock.now() + 10 * MIN);
        assert.strictEqual(s.status, 403, s.text);
        assert.strictEqual(s.json().code, 'schedule.publisher_forbidden');
        assert.strictEqual((await t.ctx.posts.get(p.id)).state, 'draft', 'nothing scheduled');
        assert.deepStrictEqual(await t.ctx.posts.pendingJobs(p), []);
        // They can still publish it now, and a member of the official blog can still schedule it.
        assert.strictEqual((await scheduleAt(p.id, t.official, t.clock.now() + 10 * MIN)).status, 201);
        await dueAndRunOut();
        assert.strictEqual((await t.ctx.posts.get(p.id)).state, 'published');
    });

    await check('a schedule a service made for a person (X-OV-Origin ai) is checked against that person when due', async () => {
        const ivy = await editor('ivy');
        const svc = t.network.serviceToken('helper', ['blog.post.schedule', 'blog.post.read']);
        const p = await mk('Made by a service for a person');
        const s = await t.get(`/api/v1/posts/${p.id}/schedule`, { as: svc, headers: { 'X-OV-Origin': 'ai', 'X-OV-Subject': ivy.subject }, json: { at: new Date(t.clock.now() + 10 * MIN).toISOString(), revision: 1 } });
        assert.strictEqual(s.status, 201, s.text);
        assert.strictEqual((await t.get(`/api/v1/blogs/ann/members/${ivy.subject}`, { method: 'DELETE', as: ann })).status, 200);
        await dueAndRunOut();
        assert.strictEqual((await failedFor(p.id)).length, 1);
        await nonPublic(p.id, '/@ann/made-by-a-service-for-a-person');
    });

    await check('a row made before acting_subject existed is checked against scheduled_by', async () => {
        const jo = await editor('jo');
        const kept = await mk('Old row kept');
        const gone = await mk('Old row removed');
        const at = t.clock.now() + 10 * MIN;
        const a = await scheduleAt(kept.id, ann, at);
        const b = await scheduleAt(gone.id, jo, at);
        const { db } = t.ctx.store;
        for (const s of [a, b]) await db.prepare('UPDATE blog_schedule_requesters SET acting_subject = NULL WHERE job_id = ?').run(s.json().job.id);
        assert.strictEqual((await t.get(`/api/v1/blogs/ann/members/${jo.subject}`, { method: 'DELETE', as: ann })).status, 200);
        await dueAndRunOut();
        assert.strictEqual((await t.ctx.posts.get(kept.id)).state, 'published');
        assert.strictEqual((await failedFor(gone.id)).length, 1);
        await nonPublic(gone.id, '/@ann/old-row-removed');
    });

    await check('a failed lookup of who scheduled it is never read as "allowed": the job retries and nothing goes public', async () => {
        const p = await mk('Lookup fails');
        assert.strictEqual((await scheduleAt(p.id, ann, t.clock.now() + 10 * MIN)).status, 201);
        t.clock.advance(11 * MIN);
        const { db } = t.ctx.store;
        const real = db.prepare;
        db.prepare = function (sql) {
            if (/FROM blog_schedule_requesters/.test(sql) && /acting_subject/.test(sql)) throw new Error('database unavailable');
            return real.call(this, sql);
        };
        let tick;
        try { tick = await t.ctx.worker.scheduleTick(); } finally { db.prepare = real; }
        assert.strictEqual(tick.done.length, 0, JSON.stringify(tick));
        assert.strictEqual((await t.ctx.posts.get(p.id)).state, 'scheduled');
        await nonPublic(p.id, '/@ann/lookup-fails');
        // The database answers again: the next attempt publishes.
        t.clock.advance(MIN);
        assert.strictEqual((await t.ctx.worker.scheduleTick()).done.length, 1);
        assert.strictEqual((await t.ctx.posts.get(p.id)).state, 'published');
    });

    await t.close();
    done();
})();
