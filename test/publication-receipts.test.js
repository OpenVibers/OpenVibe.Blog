'use strict';
/**
 * Publication receipts (plan card 34, SRC-04). Each publish records what readers actually got: the URL, the audience,
 * whether the published event went out public or internal, who published it and the cover at that moment. A repeated
 * publish answers with the exact same receipt and records nothing new; an unlisted post is never called public; a
 * scheduled publish is receipted when it becomes due, naming the person who made the job (a repeat never changes it);
 * an erasure that lands while a schedule or its due publish is in flight leaves no name; a refused publish leaves no
 * receipt. No real posts are made.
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
    const cat = t.network.addUser('cat');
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

    await check('a scheduled publish is receipted when it becomes due, and not before, naming the person who scheduled it', async () => {
        const p = await mk('Receipt scheduled');
        const s = await t.get(`/api/v1/posts/${p.id}/schedule`, { as: ann, json: { at: new Date(t.clock.now() + 10 * MIN).toISOString() } });
        assert.strictEqual(s.status, 201, s.text);
        assert.deepStrictEqual((await receipts(p.id)).json().receipts, [], 'nothing while it waits');
        t.clock.advance(11 * MIN);
        assert.strictEqual((await t.ctx.worker.scheduleTick()).done.length, 1);
        const [rc] = (await receipts(p.id)).json().receipts;
        assert.strictEqual(rc.public, true);
        assert.deepStrictEqual(rc.published_by, { kind: 'person', id: ann.subject }, 'the person, not the scheduler');
        assert.deepStrictEqual(await t.ctx.posts.receipt(await t.ctx.posts.get(p.id)), rc);
    });

    const scheduleAt = (id, as, at, revision = 1) => t.get(`/api/v1/posts/${id}/schedule`, { as, json: { at: new Date(at).toISOString(), revision } });

    await check('an editor who schedules the author\'s post is its publisher; a repeat by another person keeps the first', async () => {
        assert.strictEqual((await t.get(`/api/v1/blogs/ann/members/${cat.subject}`, { method: 'PUT', as: ann, json: { role: 'editor' } })).status, 200);
        const p = await mk('Receipt scheduled by an editor');
        const at = t.clock.now() + 10 * MIN;
        const s = await scheduleAt(p.id, cat, at);
        assert.strictEqual(s.status, 201, s.text);
        const again = await scheduleAt(p.id, ann, at);
        assert.ok(again.status < 300, again.text);
        assert.strictEqual(again.json().job.id, s.json().job.id, 'the same job');
        t.clock.advance(11 * MIN);
        assert.strictEqual((await t.ctx.worker.scheduleTick()).done.length, 1);
        const [rc] = (await receipts(p.id)).json().receipts;
        assert.deepStrictEqual(rc.published_by, { kind: 'person', id: cat.subject });
    });

    await check('an editor\'s schedule is cancelled and the author sets the same time again: the receipt names the author', async () => {
        const p = await mk('Receipt rescheduled');
        const at = t.clock.now() + 10 * MIN;
        assert.strictEqual((await scheduleAt(p.id, cat, at)).status, 201);
        assert.strictEqual((await t.get(`/api/v1/posts/${p.id}/schedule`, { method: 'DELETE', as: ann })).status, 200);
        assert.strictEqual((await scheduleAt(p.id, ann, at)).status, 201);
        t.clock.advance(11 * MIN);
        assert.strictEqual((await t.ctx.worker.scheduleTick()).done.length, 1);
        const [rc] = (await receipts(p.id)).json().receipts;
        assert.deepStrictEqual(rc.published_by, { kind: 'person', id: ann.subject }, 'the person who made the job that ran');
    });

    await check('a job with no person on record (scheduled before, or the name erased) is receipted as the service', async () => {
        const { TABLES } = require('../server/domain/account-data');
        assert.ok(TABLES.some((x) => x.table === 'blog_schedule_requesters' && x.subject === 'scheduled_by' && x.erase), 'account deletion clears the name');
        const p = await mk('Receipt scheduled then erased');
        const s = await scheduleAt(p.id, ann, t.clock.now() + 10 * MIN);
        assert.strictEqual(s.status, 201, s.text);
        await t.ctx.store.db.prepare('UPDATE blog_schedule_requesters SET scheduled_by = NULL WHERE job_id = ?').run(s.json().job.id);
        t.clock.advance(11 * MIN);
        assert.strictEqual((await t.ctx.worker.scheduleTick()).done.length, 1);
        const [rc] = (await receipts(p.id)).json().receipts;
        assert.deepStrictEqual(rc.published_by, { kind: 'service', id: 'blog' });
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

    await check('publishing again after an unpublish is a new publication with its own receipt', async () => {
        t.clock.advance(MIN);
        const r = await publish(pub.id, ann, { revision: 2 });
        assert.strictEqual(r.status, 200, r.text);
        assert.strictEqual(r.json().changed, true);
        const rc = r.json().receipt;
        assert.strictEqual(rc.revision, 2);
        const list = (await receipts(pub.id)).json().receipts;
        assert.deepStrictEqual(list.map((x) => x.revision), [2, 2, 1]);
        assert.deepStrictEqual(list[0], rc);
        assert.notStrictEqual(list[0].published_at, list[1].published_at);
    });

    // Another publish of the same post commits between this one's read of the post and its write. Postgres can do that
    // to two transactions; PGlite runs them in turn, so the publish gate (called in that window) plays the other one.
    const between = async (postId, other, fn) => {
        let fired = false;
        t.ctx.posts.setPublishGate(async (post, rev) => {
            if (!fired && post.id === postId) { fired = true; await other(); }
            return await t.ctx.patchNotes.gate(post, rev);
        });
        try { return await fn(); } finally { t.ctx.posts.setPublishGate(t.ctx.patchNotes.gate); }
    };

    await check('an editor publish racing the scheduled publish of the same revision: one receipt, the winner\'s', async () => {
        const p = await mk('Receipt race editor');
        const r = await between(p.id, async () => {
            assert.strictEqual((await t.ctx.posts.applyPublish(p.id, 1, null)).changed, true, 'the scheduled publish wins');
        }, () => publish(p.id));
        assert.strictEqual(r.status, 200, r.text);
        assert.strictEqual(r.json().changed, false, 'the editor\'s publish found it already done');
        const list = (await receipts(p.id)).json().receipts;
        assert.strictEqual(list.length, 1, 'one receipt for one publication');
        assert.deepStrictEqual(list[0].published_by, { kind: 'service', id: 'blog' });
        assert.deepStrictEqual(r.json().receipt, list[0], 'the editor is answered with the receipt that stands');
        assert.strictEqual((await t.events('blog.post.published')).filter((e) => e.subject.id === p.id).length, 1);
    });

    await check('the scheduler racing an editor publish of the same revision: one receipt, and the job is done', async () => {
        const p = await mk('Receipt race scheduler');
        const s = await t.get(`/api/v1/posts/${p.id}/schedule`, { as: ann, json: { at: new Date(t.clock.now() + 10 * MIN).toISOString(), revision: 1 } });
        assert.strictEqual(s.status, 201, s.text);
        t.clock.advance(11 * MIN);
        const tick = await between(p.id, async () => {
            // The worker has claimed the job, so the editor's publish cannot cancel it.
            assert.strictEqual((await t.ctx.posts.publish({ kind: 'user', subject: ann.subject }, await t.ctx.posts.get(p.id), { revision: 1 })).changed, true);
        }, () => t.ctx.worker.scheduleTick());
        assert.strictEqual(tick.done.length, 1, JSON.stringify(tick));
        assert.deepStrictEqual(tick.failed, []);
        const list = (await receipts(p.id)).json().receipts;
        assert.strictEqual(list.length, 1, 'one receipt for one publication');
        assert.deepStrictEqual(list[0].published_by, { kind: 'person', id: ann.subject });
        assert.strictEqual((await t.events('blog.post.published')).filter((e) => e.subject.id === p.id).length, 1);
    });

    await check('two publishes sent at once: one changes it, both answer with its single receipt', async () => {
        const p = await mk('Receipt race twice');
        const [a, b] = await Promise.all([publish(p.id), publish(p.id)]);
        assert.strictEqual(a.status, 200, a.text);
        assert.strictEqual(b.status, 200, b.text);
        assert.deepStrictEqual([a.json().changed, b.json().changed].sort(), [false, true]);
        const list = (await receipts(p.id)).json().receipts;
        assert.strictEqual(list.length, 1);
        assert.deepStrictEqual(a.json().receipt, list[0]);
        assert.deepStrictEqual(b.json().receipt, list[0]);
    });

    // Something else changes the post right after this publish commits, before its answer is written.
    const after = async (other, fn) => {
        const real = t.ctx.posts.publish;
        t.ctx.posts.publish = async (...args) => { const out = await real(...args); await other(args[0], args[1]); return out; };
        try { return await fn(); } finally { t.ctx.posts.publish = real; }
    };

    await check('an unpublish right after a publish commits does not take the publish\'s receipt away', async () => {
        const p = await mk('Receipt then unpublish');
        const r = await after((viewer, post) => t.ctx.posts.unpublish(viewer, post), () => publish(p.id));
        assert.strictEqual(r.status, 200, r.text);
        assert.strictEqual(r.json().changed, true);
        const [stored] = (await receipts(p.id)).json().receipts;
        assert.ok(stored, 'the publication was receipted');
        assert.deepStrictEqual(r.json().receipt, stored, 'the answer is the receipt this publish wrote');
    });

    await check('a newer publish right after a publish commits does not swap the earlier answer\'s receipt', async () => {
        const p = await mk('Receipt then newer');
        const ed = await t.get(`/api/v1/posts/${p.id}`, { as: ann, method: 'PATCH', json: { expected_revision: 1, body: `${LONG} newer` } });
        assert.strictEqual(ed.status, 200, ed.text);
        const r = await after(async (viewer, post) => {
            t.clock.advance(MIN);
            await t.ctx.posts.applyPublish(post.id, 2, null);
        }, () => publish(p.id, ann, { revision: 1 }));
        assert.strictEqual(r.status, 200, r.text);
        const list = (await receipts(p.id)).json().receipts;
        assert.deepStrictEqual(list.map((x) => x.revision), [2, 1]);
        assert.deepStrictEqual(r.json().receipt, list[1], 'revision 1\'s receipt, not the newer one');
        assert.deepStrictEqual(r.json().receipt.published_by, { kind: 'person', id: ann.subject });
    });

    await check('first-origin: a repeat of an existing job keeps the job\'s own origin, never the repeater', async () => {
        // A job with no person on record: made by the Blog service, or scheduled before people were recorded.
        const p = await mk('Receipt first origin');
        const at = t.clock.now() + 10 * MIN;
        const { job } = await t.ctx.store.scheduler.schedule({ entityId: p.id, action: 'publish', runAt: at, revision: 1 });
        const again = await scheduleAt(p.id, ann, at);
        assert.ok(again.status < 300, again.text);
        assert.deepStrictEqual([again.json().job.id, again.json().created], [job.id, false], 'the same job, repeated');
        // A job a person made, whose name was then erased: another person's repeat does not take it over.
        const q = await mk('Receipt first origin erased');
        const s = await scheduleAt(q.id, cat, at);
        assert.strictEqual(s.status, 201, s.text);
        await t.ctx.store.db.prepare('UPDATE blog_schedule_requesters SET scheduled_by = NULL WHERE job_id = ?').run(s.json().job.id);
        assert.strictEqual((await scheduleAt(q.id, ann, at)).json().job.id, s.json().job.id);
        t.clock.advance(11 * MIN);
        assert.strictEqual((await t.ctx.worker.scheduleTick()).done.length, 2);
        for (const id of [p.id, q.id]) {
            const [rc] = (await receipts(id)).json().receipts;
            assert.deepStrictEqual(rc.published_by, { kind: 'service', id: 'blog' }, 'the job\'s origin, not the person who repeated it');
        }
    });

    await check('schedule-and-due-settlement: an erasure landing while a schedule or its due publish is in flight leaves no name', async () => {
        const { db } = t.ctx.store;
        const dan = t.network.addUser('dan');
        const eve = t.network.addUser('eve');
        for (const u of [dan, eve]) assert.strictEqual((await t.get(`/api/v1/blogs/ann/members/${u.subject}`, { method: 'PUT', as: ann, json: { role: 'editor' } })).status, 200);
        // Due: the worker has claimed dan's job and is publishing; his erasure commits before the receipt is written.
        const due = await mk('Receipt erased while due');
        assert.strictEqual((await scheduleAt(due.id, dan, t.clock.now() + 10 * MIN)).status, 201);
        t.clock.advance(11 * MIN);
        const tick = await between(due.id, () => t.ctx.accountData.erase([dan.subject]), () => t.ctx.worker.scheduleTick());
        assert.strictEqual(tick.done.length, 1, JSON.stringify(tick));
        assert.deepStrictEqual((await receipts(due.id)).json().receipts.map((r) => r.published_by), [{ kind: 'service', id: 'blog' }]);
        // Scheduling: eve's request passed its checks; her erasure commits before it records who made the job.
        const sch = await mk('Receipt erased while scheduling');
        const real = t.ctx.store.scheduler.schedule;
        t.ctx.store.scheduler.schedule = async (...args) => { await t.ctx.accountData.erase([eve.subject]); return await real(...args); };
        let s;
        try { s = await scheduleAt(sch.id, eve, t.clock.now() + 10 * MIN); } finally { t.ctx.store.scheduler.schedule = real; }
        assert.strictEqual(s.status, 201, s.text);
        t.clock.advance(11 * MIN);
        assert.strictEqual((await t.ctx.worker.scheduleTick()).done.length, 1);
        assert.deepStrictEqual((await receipts(sch.id)).json().receipts.map((r) => r.published_by), [{ kind: 'service', id: 'blog' }]);
        // Nothing names them afterwards, and the erasure record holds a hash, not their ids.
        const people = [dan.subject, eve.subject];
        assert.strictEqual(Number(await db.value('SELECT COUNT(*) FROM blog_schedule_requesters WHERE scheduled_by = ANY($1::text[])', [people])), 0);
        assert.strictEqual(Number(await db.value('SELECT COUNT(*) FROM blog_publication_receipts WHERE published_by = ANY($1::text[])', [people])), 0);
        const record = JSON.stringify(await db.many('SELECT * FROM blog_erased_subjects'));
        assert.strictEqual(JSON.parse(record).length, 2);
        for (const id of people) assert.ok(!record.includes(id), 'a hash, never the id');
    });

    await check('an edit that changes who can read a published post, or its address, is receipted; other edits are not', async () => {
        const p = await mk('Receipt audience', { visibility: 'unlisted' });
        const r = await publish(p.id);
        assert.strictEqual(r.status, 200, r.text);
        const patch = (json) => t.get(`/api/v1/posts/${p.id}`, { as: ann, method: 'PATCH', json });
        const updated = async () => (await t.events('blog.post.updated')).filter((e) => e.subject.id === p.id);
        t.clock.advance(MIN);
        assert.strictEqual((await patch({ visibility: 'public' })).status, 200);
        const [wide] = await updated();
        assert.strictEqual(wide.visibility, 'public', 'the change went out as a public event');
        let list = (await receipts(p.id)).json().receipts;
        assert.strictEqual(list.length, 2, 'made public: a receipt says so');
        assert.deepStrictEqual([list[0].visibility, list[0].public, list[0].event], ['public', true, { id: wide.event_id, visibility: 'public' }]);
        assert.deepStrictEqual(list[0].published_by, { kind: 'person', id: ann.subject });
        assert.strictEqual(list[0].published_at, new Date(t.clock.now()).toISOString(), 'when readers got it');
        assert.deepStrictEqual([list[1].visibility, list[1].public], ['unlisted', false], 'the first publication keeps its own');
        const again = await publish(p.id);
        assert.strictEqual(again.json().changed, false);
        assert.deepStrictEqual(again.json().receipt, list[0], 'a repeat answers with the post as readers get it now');
        assert.strictEqual((await patch({ visibility: 'private' })).status, 200);
        list = (await receipts(p.id)).json().receipts;
        assert.deepStrictEqual([list[0].visibility, list[0].public, list[0].event.visibility], ['private', false, 'internal'], 'never public once private');
        assert.strictEqual((await patch({ slug: 'receipt-audience-moved' })).status, 200);
        list = (await receipts(p.id)).json().receipts;
        assert.strictEqual(list[0].url, `${t.ctx.config.baseUrl}/@ann/receipt-audience-moved`, 'the new address');
        const n = list.length;
        assert.strictEqual((await patch({ allow_comments: false })).status, 200);
        assert.strictEqual((await patch({ expected_revision: 1, body: `${LONG} draft` })).status, 200, 'a new revision, not published yet');
        assert.strictEqual((await receipts(p.id)).json().receipts.length, n, 'nothing readers get changed: no receipt');
    });

    // Two edits of one post sent at once: the waiting one read the post before the other committed. PGlite runs their
    // transactions in turn, so its edit-permission check (after that read, before its transaction) plays the other one.
    const whileEditing = async (postId, other, fn) => {
        const real = t.ctx.access.canWrite;
        let fired = false;
        t.ctx.access.canWrite = async (...args) => {
            const [, , , action, post] = args;
            if (!fired && action === 'edit' && post && post.id === postId) { fired = true; await other(); }
            return await real(...args);
        };
        try { return await fn(); } finally { t.ctx.access.canWrite = real; }
    };

    await check('two audience edits sent at once: the newest receipt says what readers get, and a deleted post stays deleted', async () => {
        const p = await mk('Receipt edits at once');
        assert.strictEqual((await publish(p.id)).status, 200);
        const patch = (json) => t.get(`/api/v1/posts/${p.id}`, { as: ann, method: 'PATCH', json });
        // The waiting edit read it public; the other made it private before the waiting one wrote it public again.
        const r = await whileEditing(p.id, async () => assert.strictEqual((await patch({ visibility: 'private' })).status, 200),
            () => patch({ visibility: 'public' }));
        assert.strictEqual(r.status, 200, r.text);
        assert.strictEqual(r.json().post.visibility, 'public');
        const list = (await receipts(p.id)).json().receipts;
        assert.deepStrictEqual(list.map((x) => x.visibility), ['public', 'private', 'public'], 'made public again: a receipt says so');
        assert.strictEqual(list[0].public, true);
        const sent = (await t.events('blog.post.updated')).filter((e) => e.subject.id === p.id);
        assert.deepStrictEqual(sent.map((e) => e.visibility), ['internal', 'public'], 'each change sent its own event');
        assert.deepStrictEqual(list[0].event, { id: sent[1].event_id, visibility: 'public' }, 'with the public event it sent');
        // The waiting edit sends only a members key (no audience): the other edit's Only me stands, not the stale public.
        const q = await mk('Receipt edits at once kept');
        assert.strictEqual((await publish(q.id)).status, 200);
        const pq = (json) => t.get(`/api/v1/posts/${q.id}`, { as: ann, method: 'PATCH', json });
        const k = await whileEditing(q.id, async () => assert.strictEqual((await pq({ visibility: 'private' })).status, 200),
            () => pq({ entitlement_key: 'vip:ann' }));
        assert.strictEqual(k.status, 200, k.text);
        assert.strictEqual(k.json().post.visibility, 'private', 'the other edit\'s audience stands');
        assert.deepStrictEqual((await receipts(q.id)).json().receipts.map((x) => x.visibility), ['private', 'public']);
        // Deleted while the edit waited: 404, and nothing is receipted or revived.
        const d = await mk('Receipt edit of a deleted post');
        assert.strictEqual((await publish(d.id)).status, 200);
        const gone = await whileEditing(d.id, async () => assert.ok((await t.get(`/api/v1/posts/${d.id}`, { as: ann, method: 'DELETE' })).status < 300),
            () => t.get(`/api/v1/posts/${d.id}`, { as: ann, method: 'PATCH', json: { visibility: 'private' } }));
        assert.strictEqual(gone.status, 404, gone.text);
        const row = await t.ctx.store.db.prepare('SELECT state, visibility FROM blog_posts WHERE id = ?').get(d.id);
        assert.deepStrictEqual([row.state, row.visibility], ['deleted', 'public']);
        assert.strictEqual(Number(await t.ctx.store.db.value('SELECT COUNT(*) FROM blog_publication_receipts WHERE post_id = $1', [d.id])), 1);
    });

    await check('the Share sheet changing who can read a published post is receipted too, naming who changed it', async () => {
        const p = await mk('Receipt share sheet');
        assert.strictEqual((await publish(p.id)).status, 200);
        const share = (audience, as = ann) => t.get(`/api/v1/post/${p.id}/share`, { as, method: 'PUT', headers: { 'x-requested-with': 'ov-share' }, json: { audience } });
        const updated = async () => (await t.events('blog.post.updated')).filter((e) => e.subject.id === p.id);
        t.clock.advance(MIN);
        const r = await share('private');
        assert.strictEqual(r.status, 200, r.text);
        let list = (await receipts(p.id)).json().receipts;
        assert.strictEqual(list.length, 2, 'made Only me from the sheet: a receipt says so');
        const [narrow] = await updated();
        assert.deepStrictEqual([list[0].visibility, list[0].public, list[0].event], ['private', false, { id: narrow.event_id, visibility: 'internal' }], 'never public once private');
        assert.deepStrictEqual(list[0].published_by, { kind: 'person', id: ann.subject });
        assert.strictEqual(list[0].published_at, new Date(t.clock.now()).toISOString());
        const again = await publish(p.id);
        assert.deepStrictEqual(again.json().receipt, list[0], 'a repeat answers with the post as readers get it now');
        assert.strictEqual((await share('link')).status, 200);
        list = (await receipts(p.id)).json().receipts;
        assert.deepStrictEqual([list[0].visibility, list[0].public], ['unlisted', false], 'anyone with the link');
        // Staff may only narrow it: the receipt names the staff member who did.
        const staff = t.network.addUser('staffer', { role: 'admin' });
        const s = await share('private', staff);
        assert.strictEqual(s.status, 200, s.text);
        list = (await receipts(p.id)).json().receipts;
        assert.deepStrictEqual([list[0].visibility, list[0].published_by], ['private', { kind: 'person', id: staff.subject }]);
        // Only me to Specific people keeps the post private for everyone else: nothing readers in general get changed.
        const n = (await receipts(p.id)).json().receipts.length;
        assert.strictEqual((await share('people')).status, 200);
        assert.strictEqual((await receipts(p.id)).json().receipts.length, n, 'still private: no receipt');
    });

    done();
})();
