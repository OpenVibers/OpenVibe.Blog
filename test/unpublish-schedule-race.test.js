'use strict';
/**
 * Taking a post back while its scheduled publish is running. The worker has claimed the due job (so nothing can cancel
 * it any more) and holds the post's row; an unpublish, a second worker's scheduled unpublish or a cancel of the schedule
 * arrives in that window, on a connection of its own. Each must wait for the publish and then act on what it wrote, so a
 * post never ends up a draft while Search and the feeds still have it published.
 *
 * Two transactions at once need two connections: this runs on PostgreSQL (npm run test:pg). PGlite has one connection
 * and runs transactions in turn, so there the race cannot happen and the file says it skipped.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

const LONG = Array.from({ length: 100 }, (_, i) => `w${i}`).join(' ');
const MIN = 60 * 1000;

(async () => {
    const t = await boot();
    const ann = t.network.addUser('ann');
    await t.get('/api/v1/blogs', { as: ann, json: {} });
    const mk = async (title) => (await t.get('/api/v1/blogs/ann/posts', { as: ann, json: { title, body: LONG } })).json().post;
    const db = t.ctx.store.db;
    const postEvents = async (id) => (await t.events(/^blog\.post\.(published|updated|unpublished|deleted)$/)).filter((e) => e.subject.id === id).map((e) => e.event_type);
    const lastIndex = async (id) => ((await t.events(/^blog\.index_document\./)).filter((e) => e.subject.id === id).pop() || {}).event_type;
    const jobStatuses = async (id) => (await t.ctx.store.scheduler.jobs(id)).map((j) => j.status);

    /**
     * A post scheduled and due, its job claimed by worker A (running: cancelPending no longer reaches it), and A's
     * handler, the very call runScheduled makes, for A to go on with later or never (a worker that dies).
     */
    async function claimedByWorker(title, { publishFirst = false } = {}) {
        const p = await mk(title);
        if (publishFirst) assert.strictEqual((await t.get(`/api/v1/posts/${p.id}/publish`, { as: ann, json: {} })).status, 200);
        let rev = null;
        if (publishFirst) {
            const e = await t.get(`/api/v1/posts/${p.id}`, { as: ann, method: 'PATCH', json: { title: `${title} two`, body: LONG, expected_revision: 1 } });
            assert.strictEqual(e.status, 200, e.text);
            rev = 2;
        }
        const s = await t.get(`/api/v1/posts/${p.id}/schedule`, { as: ann, json: { at: new Date(t.clock.now() + 10 * MIN).toISOString(), ...(rev ? { revision: rev } : {}) } });
        assert.strictEqual(s.status, 201, s.text);
        t.clock.advance(11 * MIN);
        const job = await claimFor(p);
        const goOn = () => (job.action === 'publish'
            ? t.ctx.posts.applyPublish(job.entityId, job.revision, null, { jobId: job.id })
            : t.ctx.posts.applyUnpublish(job.entityId, null, { jobId: job.id }));
        return { p, job, goOn };
    }
    /** Worker A claims what is due and this post's job is among it. */
    async function claimFor(p) {
        const job = (await t.ctx.store.scheduler.claim({ worker: 'worker-A' })).find((j) => j.entityId === p.id);
        assert.ok(job, 'worker A claimed the due job');
        return job;
    }
    /** Worker A's lease runs out and the next tick takes the job over: what it did with this post's jobs. */
    const afterLease = async (p) => {
        t.clock.advance(2 * MIN);
        const s = await t.ctx.worker.scheduleTick();
        const mine = (list) => list.filter((j) => j.entityId === p.id);
        return { done: mine(s.done), retried: mine(s.retried), failed: mine(s.failed) };
    };

    await check('an unpublish after the worker claimed the due publish, before it ran: the post stays down, when the worker goes on and when the job re-runs', async () => {
        const { p, goOn } = await claimedByWorker('Claimed then unpublished');
        const r = await t.get(`/api/v1/posts/${p.id}/unpublish`, { as: ann, json: {} });
        assert.strictEqual(r.status, 200, r.text);
        assert.strictEqual(r.json().post.state, 'draft');
        assert.strictEqual((await goOn()).changed, false, 'worker A does not publish what the person took back');
        const s = await afterLease(p);
        assert.strictEqual(s.done.length + s.retried.length + s.failed.length, 0, JSON.stringify(s));
        assert.strictEqual((await t.ctx.posts.get(p.id)).state, 'draft');
        assert.deepStrictEqual(await postEvents(p.id), []);
        assert.strictEqual((await t.get('/@ann/claimed-then-unpublished')).status, 404);
        assert.doesNotMatch((await t.get('/@ann/feed.xml')).text, /Claimed then unpublished/);
        assert.deepStrictEqual(await jobStatuses(p.id), ['cancelled']);
    });

    await check('a worker publishes and dies before completing; the person unpublishes; the job re-running after its lease does not publish it again', async () => {
        const { p, goOn } = await claimedByWorker('Published then crashed');
        assert.strictEqual((await goOn()).changed, true);
        const r = await t.get(`/api/v1/posts/${p.id}/unpublish`, { as: ann, json: {} });
        assert.strictEqual(r.status, 200, r.text);
        assert.strictEqual(r.json().post.state, 'unpublished');
        const s = await afterLease(p);
        assert.strictEqual(s.done.length, 0, JSON.stringify(s));
        assert.strictEqual((await t.ctx.posts.get(p.id)).state, 'unpublished');
        assert.deepStrictEqual(await postEvents(p.id), ['blog.post.published', 'blog.post.unpublished']);
        assert.strictEqual(await lastIndex(p.id), 'blog.index_document.deleted');
        assert.doesNotMatch((await t.get('/@ann/feed.xml')).text, /Published then crashed/);
    });

    await check('cancelling the schedule after the claim, before the publish ran: it is cancelled and stays a draft', async () => {
        const { p, goOn } = await claimedByWorker('Claimed then cancelled');
        const r = await t.get(`/api/v1/posts/${p.id}/schedule`, { as: ann, method: 'DELETE' });
        assert.strictEqual(r.status, 200, r.text);
        assert.strictEqual(r.json().cancelled, 1, 'the job had not run: it is cancelled');
        assert.strictEqual(r.json().post.state, 'draft');
        assert.strictEqual((await goOn()).changed, false);
        assert.strictEqual((await afterLease(p)).done.length, 0);
        assert.strictEqual((await t.ctx.posts.get(p.id)).state, 'draft');
        assert.deepStrictEqual(await postEvents(p.id), []);
    });

    await check('cancelling a scheduled new revision of a published post after the claim keeps the revision readers have', async () => {
        const { p, goOn } = await claimedByWorker('Claimed revision', { publishFirst: true });
        const r = await t.get(`/api/v1/posts/${p.id}/schedule`, { as: ann, method: 'DELETE' });
        assert.strictEqual(r.json().cancelled, 1, r.text);
        assert.strictEqual((await goOn()).changed, false);
        await afterLease(p);
        const post = await t.ctx.posts.get(p.id);
        assert.deepStrictEqual([post.state, post.published_revision], ['published', 1]);
        assert.deepStrictEqual(await postEvents(p.id), ['blog.post.published']);
    });

    await check('a cancel after the claimed publish ran leaves it published and the job done', async () => {
        const { p, goOn } = await claimedByWorker('Ran then cancelled');
        assert.strictEqual((await goOn()).changed, true);
        const r = await t.get(`/api/v1/posts/${p.id}/schedule`, { as: ann, method: 'DELETE' });
        assert.deepStrictEqual([r.json().cancelled, r.json().post.state], [0, 'published'], r.text);
        const s = await afterLease(p);
        assert.deepStrictEqual(s.done.map((j) => j.result), [false], 'the re-run changes nothing');
        assert.strictEqual((await t.ctx.posts.get(p.id)).state, 'published');
    });

    await check('deleting a post after its due publish was claimed: the job stops, no blog.schedule.failed for a post the person deleted', async () => {
        const { p, goOn } = await claimedByWorker('Claimed then deleted');
        assert.strictEqual((await t.get(`/api/v1/posts/${p.id}`, { as: ann, method: 'DELETE' })).status, 200);
        assert.strictEqual((await goOn()).changed, false, 'worker A does not throw on the deleted post and so is not retried');
        for (let i = 0; i < 4; i++) {
            const s = await afterLease(p);
            assert.strictEqual(s.done.length + s.retried.length + s.failed.length, 0, JSON.stringify(s));
            t.clock.advance(5 * MIN);
        }
        assert.deepStrictEqual(await jobStatuses(p.id), ['cancelled']);
        assert.strictEqual((await t.events('blog.schedule.failed')).filter((e) => e.subject.id === p.id).length, 0);
    });

    await check('a claimed scheduled unpublish stops when the person cancels the schedule first: the post stays published', async () => {
        const p = await mk('Claimed unpublish');
        assert.strictEqual((await t.get(`/api/v1/posts/${p.id}/publish`, { as: ann, json: {} })).status, 200);
        const s = await t.get(`/api/v1/posts/${p.id}/schedule`, { as: ann, json: { at: new Date(t.clock.now() + 10 * MIN).toISOString(), action: 'unpublish' } });
        assert.strictEqual(s.status, 201, s.text);
        t.clock.advance(11 * MIN);
        const job = await claimFor(p);
        assert.strictEqual(job.action, 'unpublish');
        assert.strictEqual((await t.get(`/api/v1/posts/${p.id}/schedule`, { as: ann, method: 'DELETE' })).json().cancelled, 1);
        assert.strictEqual((await t.ctx.posts.applyUnpublish(job.entityId, null, { jobId: job.id })).changed, false);
        assert.strictEqual((await afterLease(p)).done.length, 0);
        assert.strictEqual((await t.ctx.posts.get(p.id)).state, 'published');
    });

    if (process.env.BLOG_TEST_STORE !== 'pg') {
        console.log('  - the two-connection races skipped on PGlite (one connection, no race): npm run test:pg runs them');
        await t.close();
        return done();
    }

    // The publish gate runs inside the publish's transaction, after its row lock: holding it there holds the row.
    let hold = null;
    t.ctx.posts.setPublishGate(async (post, rev) => {
        if (hold && !hold.fired && post.id === hold.postId) { hold.fired = true; hold.enter(); await hold.released; }
        return await t.ctx.patchNotes.gate(post, rev);
    });

    // Some connection of this run is waiting for a row lock.
    const waitsOnLock = async () => {
        for (let i = 0; i < 150; i++) {
            const row = await db.prepare("SELECT count(*)::int AS n FROM pg_stat_activity WHERE usename = current_user AND wait_event_type = 'Lock'").get();
            if (row.n > 0) return 'waited';
            await new Promise((r) => setTimeout(r, 20));
        }
        return 'timeout';
    };

    /** A post scheduled and due; its job runs and, holding the post's row, lets other() run beside it. */
    async function racedByDuePublish(title, other) {
        const p = await mk(title);
        const s = await t.get(`/api/v1/posts/${p.id}/schedule`, { as: ann, json: { at: new Date(t.clock.now() + 10 * MIN).toISOString() } });
        assert.strictEqual(s.status, 201, s.text);
        t.clock.advance(11 * MIN);
        let enter;
        let release;
        const entered = new Promise((r) => { enter = r; });
        hold = { postId: p.id, fired: false, enter, released: new Promise((r) => { release = r; }) };
        try {
            const tick = t.ctx.worker.scheduleTick();
            await Promise.race([entered, tick.then((s) => { throw new Error(`the due publish never held the post: ${JSON.stringify(s)}`); })]);
            // From here, not from inside the tick: its own transaction on its own connection.
            const second = Promise.resolve().then(() => other(p));
            const seen = await Promise.race([second.then(() => 'finished', () => 'finished'), waitsOnLock()]);
            release();
            const [summary, result] = await Promise.all([tick, second]);
            return { p, result, seen, summary, post: await t.ctx.posts.get(p.id) };
        } finally { release(); hold = null; }
    }

    await check('an unpublish sent while the due publish holds the post waits, then takes the post down everywhere', async () => {
        const { p, result, seen, summary, post } = await racedByDuePublish('Race unpublish', (x) => t.get(`/api/v1/posts/${x.id}/unpublish`, { as: ann, json: {} }));
        assert.strictEqual(result.status, 200, result.text);
        // The publish ran; its job is then done (the worker completed it first) or stopped by the unpublish, never left
        // running for a re-run after a lost lease to put the post back.
        assert.strictEqual(summary.done.length + summary.lost.length, 1, JSON.stringify(summary));
        assert.ok(['done', 'cancelled'].includes((await jobStatuses(p.id))[0]), JSON.stringify(await jobStatuses(p.id)));
        assert.strictEqual(seen, 'waited', 'the unpublish waited for the publish');
        assert.strictEqual(result.json().changed, true);
        assert.strictEqual(post.state, 'unpublished', 'not a draft that Search and the feeds still show');
        assert.deepStrictEqual(await postEvents(p.id), ['blog.post.published', 'blog.post.unpublished']);
        assert.strictEqual(await lastIndex(p.id), 'blog.index_document.deleted', 'Search gets the tombstone');
        assert.notStrictEqual((await t.get('/@ann/race-unpublish')).status, 200);
        assert.doesNotMatch((await t.get('/@ann/feed.xml')).text, /Race unpublish/);
        assert.doesNotMatch((await t.get('/@ann/feed.json')).text, /Race unpublish/);
    });

    await check('a scheduled unpublish another worker runs while the due publish holds the post waits, then unpublishes it', async () => {
        const { p, result, summary, post } = await racedByDuePublish('Race scheduled unpublish', (x) => t.ctx.posts.applyUnpublish(x.id, null));
        assert.ok(summary.done.length === 1 && summary.done[0].result === true, `the due publish ran: ${JSON.stringify(summary)}`);
        assert.strictEqual(result.changed, true, 'it acted on the published post, not on the scheduled one it would have read');
        assert.strictEqual(post.state, 'unpublished');
        assert.deepStrictEqual(await postEvents(p.id), ['blog.post.published', 'blog.post.unpublished']);
        assert.strictEqual(await lastIndex(p.id), 'blog.index_document.deleted');
        assert.doesNotMatch((await t.get('/@ann/feed.xml')).text, /Race scheduled unpublish/);
    });

    await check('cancelling the schedule once its publish is running leaves the post published, not a published draft', async () => {
        const { p, result, seen, summary, post } = await racedByDuePublish('Race cancel', (x) => t.get(`/api/v1/posts/${x.id}/schedule`, { as: ann, method: 'DELETE' }));
        assert.ok(summary.done.length === 1 && summary.done[0].result === true, `the due publish ran and its job is done: ${JSON.stringify(summary)}`);
        assert.strictEqual(result.status, 200, result.text);
        assert.strictEqual(seen, 'waited', 'the cancel waited for the publish');
        assert.strictEqual(result.json().cancelled, 0, 'a running job cannot be cancelled');
        assert.strictEqual(result.json().post.state, 'published', 'the answer says what readers see');
        assert.strictEqual(post.state, 'published');
        assert.deepStrictEqual(await postEvents(p.id), ['blog.post.published']);
        assert.strictEqual(await lastIndex(p.id), 'blog.index_document.upserted');
        assert.strictEqual((await t.get('/@ann/race-cancel')).status, 200);
        assert.match((await t.get('/@ann/feed.xml')).text, /Race cancel/);
    });

    await t.close();
    done();
})().catch((e) => { console.error(e); process.exit(1); });
